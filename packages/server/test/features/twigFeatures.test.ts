import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CompletionItem, LocationLink } from 'vscode-languageserver';
import { twigCompletion } from '../../src/features/twigCompletion';
import type { TwigContext } from '../../src/features/twigContext';
import { twigDefinition } from '../../src/features/twigDefinition';
import { extractUsages, loadUsageIndex } from '../../src/features/usages';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { uriToPath } from '../../src/project/uri';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, fixtureVendor, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: TwigContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
  project.services = ServiceIndex.merge({
    container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
    staticData: await loadStaticServices(fixtureRoot),
  });
  await project.rebuildTemplates();
  await project.rebuildTwig(parsers);
  ctx = {
    parsers,
    projectRoot: fixtureRoot,
    templates: project.templates,
    usages: (await loadUsageIndex(parsers, fixtureRoot)).index,
    callables: project.callables,
    components: project.components,
    globals: project.twigGlobals,
    readText: (file) => readFile(file, 'utf8'),
  };
});

/** Texte d'un fichier de la fixture, avec `insert` (contenant le marqueur |) à la place de `marker`. */
function fixtureWith(rel: string, marker: string, insert: string): string {
  const text = readFileSync(path.join(fixtureRoot, rel), 'utf8');
  if (!text.includes(marker)) throw new Error(`${marker} absent de ${rel}`);
  return text.replace(marker, insert);
}

/** Marqueur de curseur `|`, ou `‸` quand le texte contient un vrai `|` (filtres). */
function cursor(textWithCursor: string) {
  if (!textWithCursor.includes('‸')) return withCursor(textWithCursor);
  const { position } = withCursor(textWithCursor.replaceAll('|', '¦').replace('‸', '|'));
  return { text: textWithCursor.replace('‸', ''), position };
}

async function complete(fileName: string, textWithCursor: string): Promise<CompletionItem[] | null> {
  const { text, position } = cursor(textWithCursor);
  return twigCompletion(ctx, await doc(fileName, text), position);
}

async function labels(fileName: string, textWithCursor: string): Promise<string[] | undefined> {
  return (await complete(fileName, textWithCursor))?.map((i) => i.label);
}

function where(links: LocationLink[] | null): string[] | null {
  return (
    links?.map((l) => {
      const rel = path.relative(fixtureRoot, uriToPath(l.targetUri)).split(path.sep).join('/');
      return `${rel}:${l.targetSelectionRange.start.line}:${l.targetSelectionRange.start.character}`;
    }) ?? null
  );
}

async function define(fileName: string, textWithCursor: string): Promise<string[] | null> {
  const { text, position } = cursor(textWithCursor);
  return where(await twigDefinition(ctx, await doc(fileName, text), position));
}

describe('blocs', () => {
  it('{% block | %} : blocs des parents, du plus proche au plus lointain, sans ceux déjà surchargés', async () => {
    const items = await complete('templates/x/new.html.twig', "{% extends 'base.html.twig' %}\n{% block | %}");
    expect(items?.map((i) => [i.label, i.detail])).toEqual([
      ['title', 'base.html.twig'],
      ['body', 'base.html.twig'],
    ]);
    expect(await labels('templates/x/new.html.twig', "{% extends '@Admin/layout.html.twig' %}\n{% block body %}{% endblock %}\n{% block | %}")).toEqual([
      'admin_body',
      'title',
    ]);
    expect(await labels('templates/x/new.html.twig', '{% block | %}')).toEqual([]);
  });

  it('dans {% embed %} : blocs du template embarqué ; {% use %} : blocs du « trait »', async () => {
    expect(
      await labels('templates/x/new.html.twig', "{% extends 'base.html.twig' %}\n{% block body %}{% embed 'components/card.html.twig' %}{% block | %}"),
    ).toEqual(['content']);
    expect(await labels('templates/x/new.html.twig', "{% use 'components/card.html.twig' %}\n{% extends 'base.html.twig' %}\n{% block | %}")).toEqual([
      'content',
      'title',
      'body',
    ]);
  });

  it("block('…') : blocs du template et de ses parents", async () => {
    expect(await labels('templates/x/new.html.twig', "{% extends 'base.html.twig' %}{% block side %}{% endblock %}{{ block('|') }}")).toEqual([
      'side',
      'title',
      'body',
    ]);
    expect(await labels('templates/x/new.html.twig', "{% extends 'base.html.twig' %}{{ block('ti|")).toEqual(['title', 'body']);
  });

  it('définition : bloc surchargé du parent ; block() vers le bloc du template ou du parent', async () => {
    const index = fixtureWith('templates/home/index.html.twig', '{% block title %}', '{% block ti|tle %}');
    expect(await define('templates/home/index.html.twig', index)).toEqual(['templates/base.html.twig:4:24']);
    expect(await define('templates/admin/dashboard.html.twig', "{% extends '@Admin/layout.html.twig' %}{% block admin_bo|dy %}")).toEqual([
      'templates/admin/layout.html.twig:4:13',
    ]);
    expect(await define('templates/x/new.html.twig', "{% extends 'base.html.twig' %}{{ block('bo|dy') }}")).toEqual(['templates/base.html.twig:14:17']);
    expect(await define('templates/x/new.html.twig', "{% extends 'base.html.twig' %}{% block nou|veau %}")).toBeNull();
  });
});

describe('variables', () => {
  it('passées par render() et include … with, déclarées (import, from), globale app', async () => {
    const index = fixtureWith('templates/home/index.html.twig', '{{ title }}', '{{ | }}');
    const items = await complete('templates/home/index.html.twig', index);
    const variables = items?.filter((i) => i.sortText?.startsWith('0')).map((i) => [i.label, i.detail]);
    expect(variables).toEqual([
      ['forms', 'macros importées'],
      ['input', 'macro importée'],
      ['title', 'transmise par src/Controller/HomeController.php'],
      ['app', 'Symfony\\Bridge\\Twig\\AppVariable'],
    ]);
    // Puis les fonctions Twig (celles des bundles exigent leur fichier dans vendor/).
    const functions = ['include', 'greeting', ...(fixtureVendor ? ['path', 'component'] : [])];
    expect(items?.map((i) => i.label)).toEqual(expect.arrayContaining(functions));
  });

  it('plusieurs sources (render, include with, include()) ; documentation listant les fichiers', async () => {
    const items = await complete('templates/home/_hero.html.twig', '<h1>{{ t| }}</h1>');
    const title = items?.find((i) => i.label === 'title');
    expect(title?.detail).toBe('transmise par src/Controller/HomeController.php (+1)');
    expect(title?.documentation).toEqual({ kind: 'markdown', value: '- src/Controller/HomeController.php\n- templates/home/index.html.twig' });
  });

  it('portée : set avant le curseur, variables de boucle dans la boucle, macro isolée', async () => {
    const vars = async (text: string) =>
      (await complete('templates/x/new.html.twig', text))?.filter((i) => i.sortText?.startsWith('0')).map((i) => i.label);
    expect(await vars('{% set a = 1 %}{% for k, v in items %}{{ | }}{% endfor %}{% set b = 2 %}')).toEqual(['a', 'k', 'v', 'loop', 'app']);
    expect(await vars('{% for v in items %}{% endfor %}{{ | }}')).toEqual(['app']);
    expect(await vars("{% import 'm.twig' as m %}{% set a = 1 %}{% macro row(label, value = 1) %}{{ | }}{% endmacro %}")).toEqual([
      'm',
      'label',
      'value',
      'app',
    ]);
  });

  it('template de composant : props (classe ou {% props %}), this, attributes', async () => {
    expect(await labels('templates/components/Alert.html.twig', '{{ | }}').then((l) => l?.slice(0, 5))).toEqual([
      'type',
      'message',
      'this',
      'attributes',
      'app',
    ]);
    const primary = fixtureWith('templates/components/Button/Primary.html.twig', '{{ label }}', '{{ | }}');
    expect(await labels('templates/components/Button/Primary.html.twig', primary).then((l) => l?.slice(0, 3))).toEqual([
      'label',
      'size',
      'attributes',
    ]);
  });

  it('définition : clés des tableaux et hashes qui transmettent la variable, set local, prop', async () => {
    expect(await define('templates/home/_hero.html.twig', '<h1>{{ ti|tle }}</h1>')).toEqual([
      'src/Controller/HomeController.php:29:72',
      'templates/home/index.html.twig:8:44',
      'templates/home/index.html.twig:14:40',
    ]);
    expect(await define('templates/x/new.html.twig', '{% set total = 1 %}\n{{ to|tal + 1 }}')).toEqual(['templates/x/new.html.twig:0:7']);
    expect(await define('templates/components/Alert.html.twig', '{{ mess|age }}')).toEqual(['src/Twig/Components/Alert.php:10:18']);
    expect(await define('templates/home/_hero.html.twig', '{{ user.ti|tle }}')).toBeNull();
  });
});

describe('filtres, fonctions et tests', () => {
  it('filtres après | : cœur de Twig et extensions du projet, avec signature', async () => {
    const items = await complete('templates/x/new.html.twig', '{{ 1999|‸ }}');
    const names = items?.map((i) => i.label);
    expect(names).toEqual(expect.arrayContaining(['upper', 'date', 'price', 'excerpt']));
    const price = items?.find((i) => i.label === 'price');
    expect(price).toMatchObject({ labelDetails: { detail: "(currency = 'EUR')", description: 'AppExtension' }, detail: 'App\\Twig\\AppExtension' });
    if (fixtureVendor) expect(names).toEqual(expect.arrayContaining(['trans', 'yaml_encode']));
  });

  it('tests après is, fonctions en début d’opérande', async () => {
    expect(await labels('templates/x/new.html.twig', '{% if x is | %}')).toEqual(expect.arrayContaining(['defined', 'same as', 'on_sale']));
    expect(await labels('templates/x/new.html.twig', '{{ gre| }}')).toEqual(expect.arrayContaining(['greeting', 'reading_time', 'range']));
    expect(await complete('templates/x/new.html.twig', '{{ user.| }}')).toBeNull();
  });

  it('définition : déclaration dans l’extension PHP', async () => {
    expect(await define('templates/x/new.html.twig', '{{ 1999|pri‸ce }}')).toEqual(['src/Twig/AppExtension.php:14:28']);
    expect(await define('templates/x/new.html.twig', "{{ reading_t|ime('a') }}")).toEqual(['src/Twig/TextFilters.php:15:28']);
    expect(await define('templates/x/new.html.twig', '{% if 3 is on_s|ale %}{% endif %}')).toEqual(['src/Twig/AppExtension.php:28:26']);
    const upper = await define('templates/x/new.html.twig', '{{ x|upp‸er }}');
    if (fixtureVendor) expect(upper?.[0]).toMatch(/^vendor\/twig\/twig\/src\/Extension\/CoreExtension\.php:/);
    else expect(upper).toBeNull(); // table embarquée : pas de position
  });
});

describe('composants Symfony UX', () => {
  it('<twig: : noms des composants (classe et anonymes)', async () => {
    const items = await complete('templates/x/new.html.twig', '<div><twig:| </div>');
    expect(items?.map((i) => [i.label, i.detail])).toEqual([
      ['Alert', 'App\\Twig\\Components\\Alert'],
      ['Button:Primary', 'anonyme — components/Button/Primary.html.twig'],
      ['ProductSearch', 'App\\Twig\\Components\\ProductSearch'],
      ['card', 'anonyme — components/card.html.twig'],
    ]);
    const edit = (await complete('templates/x/new.html.twig', '<twig:Al|ert />'))?.[0]?.textEdit;
    expect(edit && 'range' in edit ? edit.range : undefined).toEqual({ start: { line: 0, character: 6 }, end: { line: 0, character: 11 } });
    expect(await labels('templates/x/new.html.twig', '</twig:|')).toHaveLength(4);
  });

  it("component('…') et {% component '…' %}", async () => {
    expect(await labels('templates/x/new.html.twig', "{{ component('|') }}")).toEqual(['Alert', 'Button:Primary', 'ProductSearch', 'card']);
    expect(await labels('templates/x/new.html.twig', "{% component 'B|")).toHaveLength(4);
  });

  it('props dans <twig:X …> : sauf celles déjà écrites, jamais dans une valeur', async () => {
    expect(await labels('templates/x/new.html.twig', '<twig:Alert |')).toEqual(['type', 'message']);
    expect(await labels('templates/x/new.html.twig', '<twig:Alert message="Salut"\n    t|')).toEqual(['type']);
    expect(await labels('templates/x/new.html.twig', '<twig:Alert :message="m" |')).toEqual(['type']);
    expect(await labels('templates/x/new.html.twig', '<twig:Button:Primary |')).toEqual(['label', 'size']);
    expect(await complete('templates/x/new.html.twig', '<twig:Alert message="Sa|')).toBeNull();
    expect(await complete('templates/x/new.html.twig', '<twig:Alert /> |')).toBeNull();
  });

  it('définition : classe et template du composant, prop', async () => {
    expect(await define('templates/x/new.html.twig', '<twig:Al|ert message="x" />')).toEqual([
      'src/Twig/Components/Alert.php:7:12',
      'templates/components/Alert.html.twig:0:0',
    ]);
    expect(await define('templates/x/new.html.twig', "{{ component('Button:Pri|mary') }}")).toEqual(['templates/components/Button/Primary.html.twig:0:0']);
    expect(await define('templates/x/new.html.twig', '<twig:Alert mess|age="x" />')).toEqual(['src/Twig/Components/Alert.php:10:18']);
    expect(await define('templates/x/new.html.twig', '<twig:Button:Primary la|bel="Ok" />')).toEqual(['templates/components/Button/Primary.html.twig:0:9']);
    expect(await define('templates/x/new.html.twig', '<twig:Nope|x />')).toBeNull();
  });
});

describe('variables transmises : extraction pour l’index des usages', () => {
  async function variables(fileName: string, text: string): Promise<Array<[string, string[] | undefined]>> {
    const usages = extractUsages(await testParsers(), await doc(fileName, text));
    return usages.filter((u) => u.kind === 'template').map((u) => [u.name, u.variables?.map((v) => v.name)]);
  }

  it('PHP : render, renderView (nommé), renderBlock (3e argument), $twig->render, TemplatedEmail::context', async () => {
    expect(
      await variables(
        'src/X.php',
        `<?php
$this->render('a.html.twig', ['x' => 1, 'y' => 2]);
$this->renderView(parameters: ['z' => 1], view: 'b.html.twig');
$this->renderBlock('c.html.twig', 'blk', ['w' => 1]);
$twig->render('d.html.twig', $vars);
$twig->render('e.html.twig');
(new TemplatedEmail())->htmlTemplate('f.html.twig')->context(['user' => $u]);
$email->context(['order' => $o])->textTemplate('g.html.twig');`,
      ),
    ).toEqual([
      ['a.html.twig', ['x', 'y']],
      ['b.html.twig', ['z']],
      ['c.html.twig', ['w']],
      ['d.html.twig', undefined],
      ['e.html.twig', undefined],
      ['f.html.twig', ['user']],
      ['g.html.twig', ['order']],
    ]);
  });

  it('#[Template] : tableaux retournés par la méthode (hors fonctions imbriquées)', async () => {
    expect(
      await variables(
        'src/X.php',
        `<?php
class C {
    #[Template('h.html.twig')]
    public function a(): array {
        $f = fn () => ['no' => 1];
        if ($x) { return ['form' => $form]; }
        return ['form' => $form, 'items' => []];
    }
}`,
      ),
    ).toEqual([['h.html.twig', ['form', 'form', 'items']]]);
  });

  it('Twig : include/embed with, include(), extends sans variables', async () => {
    expect(
      await variables(
        'templates/x.html.twig',
        "{% extends 'base.html.twig' %}{% include 'a.html.twig' with {t: 1, 'q': 2, s} only %}{% embed 'b.html.twig' %}{% endembed %}{{ include('c.html.twig', {u: 1}) }}",
      ),
    ).toEqual([
      ['base.html.twig', undefined],
      ['a.html.twig', ['t', 'q', 's']],
      ['b.html.twig', []],
      ['c.html.twig', ['u']],
    ]);
  });
});
