import { existsSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MarkupContent } from 'vscode-languageserver';
import { serviceCompletion } from '../../src/features/serviceCompletion';
import { serviceDefinition } from '../../src/features/serviceDefinition';
import { serviceHover } from '../../src/features/serviceHover';
import { type ServiceContext, symbolReferenceAt } from '../../src/features/serviceReferences';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { pathToUri } from '../../src/project/uri';
import { readComposerInfo } from '../../src/sources/composer';
import { ControllerLocator } from '../../src/sources/routing/controllerLocator';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: ServiceContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const locator = new ControllerLocator(parsers, (await readComposerInfo(fixtureRoot)).psr4);
  ctx = {
    parsers,
    services: ServiceIndex.merge({
      container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
      staticData: await loadStaticServices(fixtureRoot),
    }),
    projectRoot: fixtureRoot,
    locateClass: (c) => locator.locateClass(c),
  };
});

const YAML = 'config/services.yaml';
const PHP = 'src/X.php';

async function at(fileName: string, code: string) {
  const { text, position } = withCursor(code);
  return { d: await doc(fileName, text), position };
}

async function refAt(fileName: string, code: string) {
  const { d, position } = await at(fileName, code);
  const ref = symbolReferenceAt(ctx.parsers, d, position);
  return ref ? [ref.kind, ref.name] : null;
}

describe('contextes YAML', () => {
  it.each([
    ["services:\n  x:\n    arguments: ['@|']", ['service', '']],
    ["services:\n  x:\n    arguments:\n      - '@app.ma|iler'", ['service', 'app.mailer']],
    ["services:\n  x:\n    arguments:\n      $m: '@?app.|'", ['service', 'app.']],
    ['services:\n  x: "@ro|uter"', ['service', 'router']],
    ['services:\n  x:\n    alias: app.ma|iler', ['service', 'app.mailer']],
    ["services:\n  x:\n    decorates: 'rou|ter'", ['service', 'router']],
    ["parameters:\n  x: '%app.def|ault_locale%'", ['parameter', 'app.default_locale']],
    ["parameters:\n  x: '%kernel.project_dir%/a/%app.lo|%'", ['parameter', 'app.lo']],
    ["parameters:\n  x: '%unclos|'", ['parameter', 'unclos']],
    ["framework:\n  secret: ['%kernel.se|cret%']", ['parameter', 'kernel.secret']],
  ])('%j', async (code, expected) => {
    expect(await refAt(YAML, code)).toEqual(expected);
  });

  it.each([["x: '%%not|'"], ["x: 'pla|in'"], ["x: '@@esc|aped'"], ["x: '%a% b|'"], ['ali|as: x']])('hors contexte %j', async (code) => {
    expect(await refAt(YAML, code)).toBeNull();
  });
});

describe('contextes PHP', () => {
  it.each([
    ["#[Autowire(service: 'app.ma|iler')]", ['service', 'app.mailer']],
    ["#[Autowire('@app.ma|iler')]", ['service', 'app.mailer']],
    ["#[Autowire('%app.contact|_email%')]", ['parameter', 'app.contact_email']],
    ["#[Autowire(value: '%a|%')]", ['parameter', 'a']],
    ["#[Autowire(param: 'kernel.pro|ject_dir')]", ['parameter', 'kernel.project_dir']],
    ["#[\\Symfony\\Component\\DependencyInjection\\Attribute\\Autowire(service: 'a|')]", ['service', 'a']],
  ])('%s', async (code, expected) => {
    expect(await refAt(PHP, `<?php\nclass A { public function __construct(${code} private $x) {} }`)).toEqual(expected);
  });

  it("$this->getParameter('…')", async () => {
    expect(await refAt(PHP, "<?php $this->getParameter('app.|');")).toEqual(['parameter', 'app.']);
  });

  it.each([["#[Autowire(env: 'APP|')]"], ["#[Route('/a|')]"], ["#[Autowire('plain|')]"]])('hors contexte %s', async (code) => {
    expect(await refAt(PHP, `<?php\nclass A { public function __construct(${code} private $x) {} }`)).toBeNull();
  });
});

describe('complétion', () => {
  it('services après « @ » : IDs sans services cachés, détail = classe ou alias', async () => {
    const { d, position } = await at(YAML, "services:\n  x:\n    arguments: ['@|']");
    const items = serviceCompletion(ctx, d, position) ?? [];
    const labels = items.map((i) => i.label);
    expect(labels).toEqual(expect.arrayContaining(['app.mailer', 'App\\Service\\Greeter', 'router']));
    expect(labels.some((l) => l.startsWith('.'))).toBe(false);
    expect(items.find((i) => i.label === 'app.mailer')?.detail).toBe('alias → App\\Service\\Mailer');
    expect(items.find((i) => i.label === 'App\\Service\\Greeter')?.detail).toBe('App\\Service\\Greeter');
    expect(items[0]?.textEdit).toMatchObject({ range: { start: { line: 2, character: 18 }, end: { line: 2, character: 18 } } });
  });

  it('paramètres entre % : valeur en détail', async () => {
    const { d, position } = await at(YAML, "parameters:\n  x: '%app.|%'");
    const items = serviceCompletion(ctx, d, position) ?? [];
    expect(items.find((i) => i.label === 'app.default_locale')).toMatchObject({
      detail: 'fr',
      textEdit: { newText: 'app.default_locale', range: { start: { line: 1, character: 7 }, end: { line: 1, character: 11 } } },
    });
    expect(items.map((i) => i.label)).toContain('kernel.project_dir');
  });

  it('% non fermé : le % final est ajouté', async () => {
    const { d, position } = await at(YAML, "parameters:\n  x: '%app.|'");
    const item = serviceCompletion(ctx, d, position)?.find((i) => i.label === 'app.default_locale');
    expect(item?.textEdit).toMatchObject({ newText: 'app.default_locale%' });
  });

  it.each([
    [YAML, "services:\n  x:\n    arguments: ['@app|"],
    [YAML, "services:\n  x:\n    arguments:\n      - '%kernel.|"],
    [PHP, "<?php\nclass A { public function __construct(#[Autowire(service: 'app|"],
    [PHP, "<?php\nclass A { public function __construct(#[Autowire('%app|"],
    [PHP, "<?php\n$this->getParameter('|"],
  ])('chaîne non fermée %j', async (file, code) => {
    const { d, position } = await at(file, code);
    expect(serviceCompletion(ctx, d, position)?.length).toBeGreaterThan(10);
  });

  it('hors contexte : null', async () => {
    const { d, position } = await at(YAML, "x: 'pla|in'");
    expect(serviceCompletion(ctx, d, position)).toBeNull();
  });
});

describe('survol', () => {
  async function hover(file: string, code: string) {
    const { d, position } = await at(file, code);
    return (serviceHover(ctx, d, position)?.contents as MarkupContent | undefined)?.value;
  }

  it('service (alias) et paramètre', async () => {
    const svc = await hover(YAML, "services:\n  x:\n    arguments: ['@app.ma|iler']");
    expect(svc).toContain('**app.mailer**');
    expect(svc).toContain('Alias de `App\\Service\\Mailer`');
    expect(svc).toContain('public');
    const param = await hover(PHP, "<?php\nclass A { public function __construct(#[Autowire('%app.default|_locale%')] $x) {} }");
    expect(param).toContain('**%app.default_locale%**');
    expect(param).toContain('`fr`');
  });

  it('service avec tags', async () => {
    const md = await hover(YAML, "services:\n  x:\n    arguments: ['@App\\Controller\\BlogCon|troller']");
    expect(md).toContain('Classe : `App\\Controller\\BlogController`');
    expect(md).toContain('`controller.service_arguments`');
  });
});

describe('aller à la définition', () => {
  async function define(file: string, code: string) {
    const { d, position } = await at(file, code);
    return serviceDefinition(ctx, d, position);
  }

  it('ID de service → classe PHP (alias suivi)', async () => {
    const [link] = (await define(YAML, "services:\n  x:\n    arguments: ['@app.ma|iler']")) ?? [];
    expect(link?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'src/Service/Mailer.php')));
    expect(link?.targetSelectionRange.start).toEqual({ line: 4, character: 12 });
    expect(link?.originSelectionRange).toEqual({ start: { line: 2, character: 18 }, end: { line: 2, character: 28 } });
  });

  it('#[Autowire(service: …)] → classe', async () => {
    const [link] =
      (await define(PHP, "<?php\nclass A { public function __construct(#[Autowire(service: 'App\\Service\\Gree|ter')] $x) {} }")) ?? [];
    expect(link?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'src/Service/Greeter.php')));
  });

  it.skipIf(!existsSync(path.join(fixtureRoot, 'vendor')))('service du framework → classe dans vendor/', async () => {
    const [link] = (await define(YAML, "x: ['@rou|ter']")) ?? [];
    expect(link?.targetUri).toMatch(/vendor\/symfony\/framework-bundle\/Routing\/Router\.php$/);
  });

  it('paramètre → sa déclaration YAML', async () => {
    const [link] = (await define(PHP, "<?php $this->getParameter('app.default_lo|cale');")) ?? [];
    expect(link?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'config/services.yaml')));
    expect(link?.targetSelectionRange.start).toEqual({ line: 1, character: 4 });
  });

  it('inconnu : null', async () => {
    expect(await define(YAML, "x: ['@nope|']")).toBeNull();
  });
});
