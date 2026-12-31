import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ComponentIndex } from '../../src/index/componentIndex';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { TemplateIndex } from '../../src/index/templateIndex';
import { TwigCallableIndex } from '../../src/index/twigCallableIndex';
import { readComposerInfo } from '../../src/sources/composer';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { discoverTemplateRoots } from '../../src/sources/templateRoots';
import {
  type ComponentConfig,
  parseComponentClasses,
  parseTemplateProps,
  readComponentConfig,
} from '../../src/sources/twig/components';
import { parseTwigCallables } from '../../src/sources/twig/twigExtensions';
import { CORE_EXTENSIONS, builtinCallables, containerExtensionClasses, readClassCallables } from '../../src/sources/twig/twigSources';
import { fixtureRoot, fixtureVendor, serverRoot, testParsers } from '../helpers';

const debugTwig = JSON.parse(readFileSync(path.join(serverRoot, 'test/data/debug-twig.json'), 'utf8')) as {
  functions: Record<string, string[] | null>;
  filters: Record<string, string[] | null>;
  tests: string[];
  globals: string[];
};

function fixtureFile(rel: string): { file: string; text: string } {
  const file = path.join(fixtureRoot, rel);
  return { file, text: readFileSync(file, 'utf8') };
}

describe('extensions Twig : new TwigFilter(…) et #[AsTwigFilter]', () => {
  it('extension classique du projet : noms, positions, signatures (sans la valeur filtrée)', async () => {
    const { file, text } = fixtureFile('src/Twig/AppExtension.php');
    const callables = parseTwigCallables(await testParsers(), file, text);
    expect(callables.map((c) => [c.kind, c.name, c.location?.line, c.location?.character, c.signature])).toEqual([
      ['filter', 'price', 14, 28, "currency = 'EUR'"],
      ['function', 'greeting', 21, 30, 'name'],
      ['test', 'on_sale', 28, 26, ''],
    ]);
    expect(callables[0]?.extension).toBe('App\\Twig\\AppExtension');
  });

  it('attributs AsTwigFilter / AsTwigFunction (argument positionnel ou name:)', async () => {
    const { file, text } = fixtureFile('src/Twig/TextFilters.php');
    expect(parseTwigCallables(await testParsers(), file, text).map((c) => [c.kind, c.name, c.location?.line, c.signature])).toEqual([
      ['filter', 'excerpt', 9, 'length = 80'],
      ['function', 'reading_time', 15, 'text'],
    ]);
  });

  it('callables : $this->m(...), self::m(...), [self::class, …] ; arguments injectés retirés', async () => {
    const text = `<?php
namespace App\\Twig;
use Twig\\Environment;
final class X extends \\Twig\\Extension\\AbstractExtension {
    public function getFilters(): array {
        return [
            new \\Twig\\TwigFilter('a', $this->a(...), ['needs_environment' => true]),
            new TwigFilter(name: 'b', callable: [self::class, 'b']),
            new TwigFilter('c', 'strtoupper'),
            new TwigFunction('d', self::d(...), ['needs_context' => true]),
            new TwigFilter($dynamic, [$this, 'a']),
        ];
    }
    public function a(Environment $env, string $v, int $n = 2, string ...$more): string {}
    public static function b(string $charset, $v): string {}
    public static function d(array $context, string $x): string {}
}`;
    expect(parseTwigCallables(await testParsers(), '/x.php', text).map((c) => [c.name, c.signature])).toEqual([
      ['a', 'n = 2, ...more'],
      ['b', ''],
      ['c', undefined],
      ['d', 'x'],
    ]);
    expect(parseTwigCallables(await testParsers(), '/y.php', '<?php class Y {}')).toEqual([]);
  });

  it('table embarquée du cœur : comme debug:twig (oracle), signatures comprises', () => {
    const builtin = builtinCallables();
    const filters = builtin.filter((c) => c.kind === 'filter');
    expect(filters.map((c) => c.name)).toEqual(expect.arrayContaining(['upper', 'date', 'escape', 'e', 'raw', 'default', 'json_encode']));
    for (const c of builtin) {
      const oracle = c.kind === 'test' ? debugTwig.tests.includes(c.name) : (c.kind === 'filter' ? debugTwig.filters : debugTwig.functions)[c.name] !== undefined;
      expect(oracle, `${c.kind} ${c.name}`).toBe(true);
    }
    expect(filters.find((c) => c.name === 'date')?.signature).toBe('format = null, timezone = null');
    expect(builtin.find((c) => c.kind === 'test' && c.name === 'same as')).toBeDefined();
  });

  it('extensions du conteneur : tag twig.extension et twig.attribute_extension (classe réelle)', async () => {
    const services = ServiceIndex.merge({
      container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
      staticData: await loadStaticServices(fixtureRoot),
    });
    const classes = containerExtensionClasses(services);
    expect(classes).toEqual(
      expect.arrayContaining([
        'App\\Twig\\AppExtension',
        'App\\Twig\\TextFilters',
        'Symfony\\Bridge\\Twig\\Extension\\RoutingExtension',
        'Symfony\\UX\\TwigComponent\\Twig\\ComponentExtension',
      ]),
    );
    expect(classes).not.toContain('Twig\\Extension\\AttributeExtension');
  });

  it.skipIf(!fixtureVendor)('avec vendor/ : toutes les fonctions, filtres et tests de debug:twig sont trouvés', async () => {
    const parsers = await testParsers();
    const { psr4 } = await readComposerInfo(fixtureRoot);
    const services = ServiceIndex.merge({
      container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
      staticData: await loadStaticServices(fixtureRoot),
    });
    const groups = [];
    for (const cls of [...CORE_EXTENSIONS, ...containerExtensionClasses(services)]) {
      const found = await readClassCallables(parsers, psr4, cls);
      if (found) groups.push(found.callables);
    }
    const index = TwigCallableIndex.build(groups);
    const missing = [
      ...Object.keys(debugTwig.functions).filter((n) => !index.get('function', n)),
      ...Object.keys(debugTwig.filters).filter((n) => !index.get('filter', n)),
      ...debugTwig.tests.filter((n) => !index.get('test', n)),
    ];
    expect(missing).toEqual([]);
    expect(index.get('function', 'path')?.location?.path).toContain('RoutingExtension.php');
  });
});

describe('composants Symfony UX', () => {
  it('config de la fixture : bundle installé ou requis, defaults et dossier anonyme', async () => {
    const config = await readComponentConfig(fixtureRoot, new Set());
    expect(config).toEqual({
      enabled: true,
      anonymousDirectory: 'components',
      defaults: [{ namespace: 'App\\Twig\\Components\\', templateDirectory: 'components/', namePrefix: '' }],
    });
  });

  describe('sans configuration', () => {
    let tmp: string;
    beforeAll(() => {
      tmp = mkdtempSync(path.join(tmpdir(), 'sf-ux-'));
      writeFileSync(path.join(tmp, 'composer.json'), '{"require": {"symfony/framework-bundle": "^7.0"}}');
    });
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));

    it('désactivé sans le paquet ; activé par installed.json ou par la config', async () => {
      expect((await readComponentConfig(tmp, new Set())).enabled).toBe(false);
      expect((await readComponentConfig(tmp, new Set(['symfony/ux-twig-component']))).enabled).toBe(true);
      mkdirSync(path.join(tmp, 'config/packages'), { recursive: true });
      writeFileSync(
        path.join(tmp, 'config/packages/twig_component.yaml'),
        "twig_component:\n    anonymous_template_directory: 'ui/'\n    defaults:\n        App\\Ui\\: { template_directory: 'ui', name_prefix: 'Ui' }\n",
      );
      expect(await readComponentConfig(tmp, new Set())).toEqual({
        enabled: true,
        anonymousDirectory: 'ui',
        defaults: [{ namespace: 'App\\Ui\\', templateDirectory: 'ui', namePrefix: 'Ui' }],
      });
    });
  });

  it('classes #[AsTwigComponent] / #[AsLiveComponent] : nom, template, props publiques', async () => {
    const parsers = await testParsers();
    const { file, text } = fixtureFile('src/Twig/Components/Alert.php');
    expect(parseComponentClasses(parsers, file, text)).toEqual([
      {
        fqcn: 'App\\Twig\\Components\\Alert',
        location: { path: file, line: 7, character: 12 },
        props: [
          { name: 'type', location: { path: file, line: 9, character: 18 } },
          { name: 'message', location: { path: file, line: 10, character: 18 } },
        ],
      },
    ]);
    const live = `<?php
namespace App\\Live;
use Symfony\\UX\\LiveComponent\\Attribute\\AsLiveComponent;
#[AsLiveComponent('search', template: 'live/search.html.twig')]
class Search { public function __construct(public string $query = '', private int $page = 1) {} public static $x; protected $y; }`;
    const [search] = parseComponentClasses(parsers, '/s.php', live);
    expect(search).toMatchObject({ fqcn: 'App\\Live\\Search', name: 'search', template: 'live/search.html.twig' });
    expect(search!.props.map((p) => p.name)).toEqual(['query']);
  });

  it('{% props %} : noms en tête de chaque élément, avec position', () => {
    const text = "<div>\n{% props label, size = 'md', items = [1, 2], options = {a: 'x, y'} %}\n";
    expect(parseTemplateProps('/t.twig', text).map((p) => [p.name, p.location?.line, p.location?.character])).toEqual([
      ['label', 1, 9],
      ['size', 1, 16],
      ['items', 1, 29],
      ['options', 1, 45],
    ]);
    expect(parseTemplateProps('/t.twig', '<p>sans props</p>')).toEqual([]);
  });

  it('index de la fixture : composant à classe, anonymes (dossier, index), comme debug:twig-component', async () => {
    const parsers = await testParsers();
    const config = await readComponentConfig(fixtureRoot, new Set());
    const { file, text } = fixtureFile('src/Twig/Components/Alert.php');
    const templates = await TemplateIndex.build((await discoverTemplateRoots(fixtureRoot)).roots);
    const index = ComponentIndex.build(config, parseComponentClasses(parsers, file, text), templates);
    expect(index.all().map((c) => [c.name, c.class?.fqcn ?? null, c.template])).toEqual([
      ['Alert', 'App\\Twig\\Components\\Alert', 'components/Alert.html.twig'],
      ['Button:Primary', null, 'components/Button/Primary.html.twig'],
      // Seule la classe d'Alert est donnée : sans la sienne, ProductSearch passe pour anonyme.
      ['ProductSearch', null, 'components/ProductSearch.html.twig'],
      ['card', null, 'components/card.html.twig'],
    ]);
    expect(index.forTemplate('components/Alert.html.twig')?.name).toBe('Alert');
    expect(ComponentIndex.build({ ...config, enabled: false }, [], templates).size).toBe(0);
  });

  it('nommage : préfixe, sous-namespace, nom explicite, sans defaults (nom court), Card/index.html.twig', () => {
    const config: ComponentConfig = {
      enabled: true,
      anonymousDirectory: 'components',
      defaults: [{ namespace: 'App\\Ui\\', templateDirectory: 'ui/', namePrefix: 'Ui' }],
    };
    const loc = { path: '/x.php', line: 0, character: 0 };
    const templates = {
      names: () => ['components/Card/index.html.twig', 'components/Card/Body.html.twig', 'ui/Form/Input.html.twig', 'base.html.twig'],
    } as unknown as TemplateIndex;
    const index = ComponentIndex.build(
      config,
      [
        { fqcn: 'App\\Ui\\Form\\Input', location: loc, props: [] },
        { fqcn: 'App\\Other\\Badge', location: loc, props: [] },
        { fqcn: 'App\\Ui\\Named', name: 'Ui:Fancy', location: loc, props: [] },
      ],
      templates,
    );
    expect(index.all().map((c) => [c.name, c.template])).toEqual([
      ['Badge', 'components/Badge.html.twig'],
      ['Card', 'components/Card/index.html.twig'],
      ['Card:Body', 'components/Card/Body.html.twig'],
      ['Ui:Fancy', 'ui/Fancy.html.twig'],
      ['Ui:Form:Input', 'ui/Form/Input.html.twig'],
    ]);
  });
});
