import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RouteInfo } from '../../../src/index/routeIndex';
import { parseAttributeRoutes } from '../../../src/sources/routing/attributeRoutes';
import { parseDebugRouterJson } from '../../../src/sources/routing/consoleRoutes';
import { loadStaticRoutes } from '../../../src/sources/routing/staticRoutes';
import { fixtureRoot, serverRoot, testParsers } from '../../helpers';

const frozenRoutes = () =>
  parseDebugRouterJson(readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8'));

/** Ce que debug:router permet de comparer. */
function comparable(routes: RouteInfo[]) {
  return routes
    .map(({ name, path, methods, controller, defaults, requirements }) => ({
      name,
      path,
      methods,
      controller,
      defaults,
      requirements,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function write(root: string, rel: string, content: string): string {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

describe('routes statiques de la fixture', () => {
  it('reproduisent exactement debug:router (oracle figé)', async () => {
    const result = await loadStaticRoutes(fixtureRoot, await testParsers());
    expect(result.complete).toBe(true);
    expect(result.unresolved).toEqual([]);
    expect(comparable([...result.byFile.values()].flat())).toEqual(comparable(frozenRoutes()));
  });

  it('localisent déclarations et méthodes de contrôleur', async () => {
    const routes = [...(await loadStaticRoutes(fixtureRoot, await testParsers())).byFile.values()].flat();
    const byName = new Map(routes.map((r) => [r.name, r]));
    const blog = path.join(fixtureRoot, 'src/Controller/BlogController.php');

    expect(byName.get('blog_show')).toMatchObject({
      source: 'attribute',
      declaration: { path: blog, line: 25, character: 4 },
      controllerLocation: { path: blog, line: 26, character: 20 },
    });
    expect(byName.get('app_contact')?.controllerLocation).toMatchObject({
      path: path.join(fixtureRoot, 'src/Controller/ContactController.php'),
      line: 12,
    });
    expect(byName.get('legacy_page')).toMatchObject({
      source: 'yaml',
      declaration: { path: path.join(fixtureRoot, 'config/routes/legacy.yaml'), line: 0, character: 0 },
    });
    expect(byName.get('feed_rss')).toMatchObject({
      source: 'xml',
      declaration: { path: path.join(fixtureRoot, 'config/routes/feeds.xml'), line: 6, character: 4 },
    });
  });
});

describe('attributs #[Route]', () => {
  const file = path.join(fixtureRoot, 'src/Controller/X.php');
  const noImport = { prefix: '', namePrefix: '', trailingSlashOnRoot: true };
  async function parse(code: string, imp = noImport): Promise<RouteInfo[]> {
    return parseAttributeRoutes(await testParsers(), file, `<?php\nnamespace App\\Controller;\n${code}`, imp, 'dev');
  }

  it('plusieurs routes sans nom sur une méthode : suffixes _1, _2', async () => {
    const routes = await parse(`class FooController {
      #[Route('/a')] #[Route('/b')] public function list() {}
    }`);
    expect(routes.map((r) => [r.name, r.path])).toEqual([
      ['app_foo_list', '/a'],
      ['app_foo_list_1', '/b'],
    ]);
  });

  it('globals de classe : préfixes de chemin et de nom, méthodes, exigences, valeurs par défaut', async () => {
    const routes = await parse(`#[Route(path: '/shop', name: 'shop_', methods: ['GET'], requirements: ['id' => '\\d+'])]
    class ShopController {
      #[Route('/{id}', name: 'item', methods: ['POST'], defaults: ['id' => 3])] public function item() {}
    }`);
    expect(routes[0]).toMatchObject({
      name: 'shop_item',
      path: '/shop/{id}',
      methods: ['GET', 'POST'],
      controller: 'App\\Controller\\ShopController::item',
      requirements: { id: '\\d+' },
      defaults: { id: 3 },
    });
  });

  it('préfixe et name_prefix de l’import', async () => {
    const routes = await parse(`class A { #[Route('/', name: 'home')] public function i() {} }`, {
      prefix: '/api',
      namePrefix: 'api_',
      trailingSlashOnRoot: false,
    });
    expect(routes.map((r) => [r.name, r.path])).toEqual([['api_home', '/api']]);
  });

  it('env : seules les routes de l’environnement dev sont gardées', async () => {
    const routes = await parse(`class A {
      #[Route('/a', name: 'a', env: 'prod')] public function a() {}
      #[Route('/b', name: 'b', env: ['dev', 'test'])] public function b() {}
    }`);
    expect(routes.map((r) => r.name)).toEqual(['b']);
    expect(await parse(`#[Route(env: 'prod')] class B { #[Route('/c', name: 'c')] public function c() {} }`)).toEqual([]);
  });

  it('chemins localisés : une route par locale (nom.locale)', async () => {
    const routes = await parse(`class A { #[Route(['fr' => '/a-propos', 'en' => '/about'], name: 'about')] public function a() {} }`);
    expect(routes.map((r) => [r.name, r.path])).toEqual([
      ['about.fr', '/a-propos'],
      ['about.en', '/about'],
    ]);
  });

  it('ignore les classes abstraites et les chaînes non littérales', async () => {
    expect(await parse(`abstract class A { #[Route('/a', name: 'a')] public function a() {} }`)).toEqual([]);
    const routes = await parse(`class A { #[Route(self::PATH, name: 'a')] public function a() {} }`);
    expect(routes).toEqual([]);
  });

  it('constantes de classe usuelles : Request::METHOD_*, Requirement::*', async () => {
    const routes = await parse(`class A {
      #[Route('/{id}', name: 'a', methods: [Request::METHOD_GET], requirements: ['id' => Requirement::DIGITS])]
      public function a() {}
    }`);
    expect(routes[0]).toMatchObject({ methods: ['GET'], requirements: { id: '[0-9]+' } });
  });
});

describe('configuration YAML / XML', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'sf-routes-'));
    write(tmp, 'composer.json', JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    write(
      tmp,
      'src/Controller/Api/PingController.php',
      `<?php\nnamespace App\\Controller\\Api;\nclass PingController { #[Route('/ping', name: 'ping')] public function __invoke() {} }`,
    );
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  async function routes() {
    const r = await loadStaticRoutes(tmp, await testParsers());
    return { ...r, all: [...r.byFile.values()].flat() };
  }

  it('imports d’attributs par namespace PSR-4, préfixes, when@dev ; when@prod ignoré', async () => {
    write(
      tmp,
      'config/routes.yaml',
      `api:
    resource: App\\Controller\\Api\\
    type: attribute
    prefix: /api
    name_prefix: api_
home:
    path: /
    controller: App\\Controller\\HomeController
    methods: GET|HEAD
    defaults: { _format: html }
when@dev:
    dev_tools:
        path: /_dev
        controller: App\\Controller\\DevController::index
when@prod:
    prod_only:
        path: /prod
`,
    );
    const r = await routes();
    expect(r.complete).toBe(true);
    expect(comparable(r.all)).toEqual([
      {
        name: 'api_ping',
        path: '/api/ping',
        methods: [],
        controller: 'App\\Controller\\Api\\PingController',
        defaults: {},
        requirements: {},
      },
      { name: 'dev_tools', path: '/_dev', methods: [], controller: 'App\\Controller\\DevController::index', defaults: {}, requirements: {} },
      { name: 'home', path: '/', methods: ['GET', 'HEAD'], controller: 'App\\Controller\\HomeController', defaults: { _format: 'html' }, requirements: {} },
    ]);
  });

  it('ressource de bundle ou config PHP : index marqué incomplet', async () => {
    write(tmp, 'config/routes.yaml', "wdt:\n    resource: '@WebProfilerBundle/Resources/config/routing/wdt.xml'\n");
    write(tmp, 'config/routes/extra.php', '<?php return static function () {};');
    const r = await routes();
    expect(r.complete).toBe(false);
    // Ordre d'import de MicroKernelTrait : config/routes/*.{php,yaml} avant config/routes.yaml.
    expect(r.unresolved).toEqual([
      path.join(tmp, 'config/routes/extra.php'),
      '@WebProfilerBundle/Resources/config/routing/wdt.xml',
    ]);
  });

  it('XML : routes, valeurs par défaut, exigences et import avec préfixe', async () => {
    write(tmp, 'config/routes.yaml', "xml:\n    resource: routes/main.xml\n    prefix: /x\n");
    write(
      tmp,
      'config/routes/main.xml',
      `<?xml version="1.0"?>
<routes>
    <route id="a" path="/a/{id}" methods="GET">
        <default key="_controller">App\\Controller\\A::a</default>
        <default key="id">1</default>
        <requirement key="id">\\d+</requirement>
    </route>
    <import resource="other.xml" prefix="/o" name-prefix="o_"/>
</routes>`,
    );
    write(tmp, 'config/routes/other.xml', '<routes><route id="b" path="/b" controller="App\\Controller\\B"/></routes>');
    const r = await routes();
    expect(r.complete).toBe(true);
    expect(comparable(r.all)).toEqual([
      { name: 'a', path: '/x/a/{id}', methods: ['GET'], controller: 'App\\Controller\\A::a', defaults: { id: '1' }, requirements: { id: '\\d+' } },
      { name: 'o_b', path: '/x/o/b', methods: [], controller: 'App\\Controller\\B', defaults: {}, requirements: {} },
    ]);
  });

  it('YAML invalide : ignoré sans lever, index incomplet', async () => {
    write(tmp, 'config/routes.yaml', 'a: [ : :');
    const r = await routes();
    expect(r.all).toEqual([]);
    expect(r.complete).toBe(false);
  });

  it('Symfony 7.4 : resource routing.controllers = contrôleurs à #[Route] du prototype src/', async () => {
    write(tmp, 'config/routes.yaml', 'controllers:\n    resource: routing.controllers\n');
    write(
      tmp,
      'src/Admin/Panel.php',
      `<?php\nnamespace App\\Admin;\nuse Symfony\\Component\\Routing\\Attribute\\Route;\nclass Panel { #[Route('/admin', name: 'admin')] public function index() {} }`,
    );
    write(tmp, 'src/Service/NoRoutes.php', '<?php\nnamespace App\\Service;\nclass NoRoutes {}');
    const r = await routes();
    expect(r.complete).toBe(true);
    expect(r.unresolved).toEqual([]);
    expect(r.all.map((x) => [x.name, x.path])).toEqual([
      ['admin', '/admin'],
      ['ping', '/ping'],
    ]);
  });

  it('sans aucune config de routes : src/Controller est scanné', async () => {
    const r = await routes();
    expect(r.all.map((x) => x.name)).toEqual(['ping']);
  });
});
