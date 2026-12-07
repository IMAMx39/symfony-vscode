import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CodeLens, Location, Position } from 'vscode-languageserver';
import { SHOW_REFERENCES_COMMAND, symfonyCodeLenses } from '../../src/features/codeLens';
import { type ReferenceContext, symfonyReferences } from '../../src/features/symfonyReferences';
import { loadUsageIndex } from '../../src/features/usages';
import { RouteIndex } from '../../src/index/routeIndex';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { TemplateIndex } from '../../src/index/templateIndex';
import { TranslationIndex } from '../../src/index/translationIndex';
import type { ParsedDocument } from '../../src/parsing/documents';
import { uriToPath } from '../../src/project/uri';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { loadStaticRoutes } from '../../src/sources/routing/staticRoutes';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { discoverTemplateRoots } from '../../src/sources/templateRoots';
import { readTranslationConfig } from '../../src/sources/translations/translationConfig';
import { discoverTranslationDirs, loadCatalogueFiles } from '../../src/sources/translations/translationFiles';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: ReferenceContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const staticRoutes = await loadStaticRoutes(fixtureRoot, parsers);
  const config = await readTranslationConfig(fixtureRoot, (n) => (n === 'app.default_locale' ? 'fr' : undefined));
  const locales = { defaultLocale: config.defaultLocale ?? 'en', fallbacks: config.fallbacks };
  ctx = {
    parsers,
    usages: (await loadUsageIndex(parsers, fixtureRoot)).index,
    templates: await TemplateIndex.build((await discoverTemplateRoots(fixtureRoot)).roots),
    routes: RouteIndex.merge({
      staticRoutes: [...staticRoutes.byFile.values()].flat(),
      staticComplete: staticRoutes.complete,
      console: parseDebugRouterJson(readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8')),
    }),
    translations: TranslationIndex.build(await loadCatalogueFiles(await discoverTranslationDirs(fixtureRoot, config), locales), locales),
    services: ServiceIndex.merge({
      container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
      staticData: await loadStaticServices(fixtureRoot),
    }),
  };
});

/** `chemin/relatif:ligne` (0-based) de chaque emplacement. */
function where(locations: Location[] | null): string[] | null {
  return locations && locations.map((l) => `${path.relative(fixtureRoot, uriToPath(l.uri)).split(path.sep).join('/')}:${l.range.start.line}`);
}

/** Références depuis un document fictif (le marqueur | donne le curseur). */
async function refsIn(fileName: string, code: string, includeDeclaration = true) {
  const { text, position } = withCursor(code);
  const d = await doc(fileName, text);
  return where(symfonyReferences(ctx, { path: d.path!, doc: d }, position, includeDeclaration));
}

/** Références depuis un fichier réel de la fixture. */
async function refsInFile(rel: string, position: Position, includeDeclaration = true) {
  const file = path.join(fixtureRoot, rel);
  const parsed = /\.(php|twig|ya?ml)$/.test(rel) ? await doc(rel, readFileSync(file, 'utf8')) : undefined;
  return where(symfonyReferences(ctx, { path: file, ...(parsed ? { doc: parsed } : {}) }, position, includeDeclaration));
}

describe('références inverses : routes', () => {
  const appHomeUsages = ['src/Controller/BlogController.php:41', 'templates/base.html.twig:9', 'templates/home/index.html.twig:16'];

  it('depuis un usage path() : déclaration puis usages', async () => {
    expect(await refsIn('templates/x.html.twig', "{{ path('app_h|ome') }}")).toEqual(['src/Controller/HomeController.php:11', ...appHomeUsages]);
    expect(await refsIn('templates/x.html.twig', "{{ path('app_h|ome') }}", false)).toEqual(appHomeUsages);
  });

  it('depuis la ligne de l’attribut #[Route]', async () => {
    expect(await refsInFile('src/Controller/HomeController.php', { line: 11, character: 30 }, false)).toEqual(appHomeUsages);
  });

  it('route avec préfixe de classe : nom complet (blog_show)', async () => {
    expect(await refsInFile('src/Controller/BlogController.php', { line: 25, character: 20 }, false)).toEqual([
      'src/Controller/BlogController.php:16',
      'src/Controller/BlogController.php:35',
    ]);
  });

  it('route déclarée en YAML ou en XML (ligne de la déclaration)', async () => {
    expect(await refsInFile('config/routes/legacy.yaml', { line: 0, character: 3 })).toEqual(['config/routes/legacy.yaml:0']);
    expect(await refsInFile('config/routes/feeds.xml', { line: 6, character: 20 })).toEqual([
      'config/routes/feeds.xml:6',
      'templates/base.html.twig:5',
    ]);
  });
});

describe('références inverses : templates', () => {
  it('depuis un nom de template : le fichier puis ses usages (PHP et Twig)', async () => {
    expect(await refsIn('src/X.php', "<?php $this->render('home/_he|ro.html.twig');")).toEqual([
      'templates/home/_hero.html.twig:0',
      'src/Controller/HomeController.php:29',
      'templates/home/index.html.twig:8',
      'templates/home/index.html.twig:14',
    ]);
  });

  it('depuis le template lui-même (hors chaîne) : ses usages', async () => {
    expect(await refsInFile('templates/base.html.twig', { line: 3, character: 2 }, false)).toEqual([
      'templates/admin/layout.html.twig:0',
      'templates/home/about.html.twig:0',
      'templates/home/assets.html.twig:0',
      'templates/home/components.html.twig:0',
      'templates/home/index.html.twig:0',
      'templates/shop/show.html.twig:0',
    ]);
  });

  it('un template de namespace est trouvé sous ses deux noms (@Admin/…, admin/…)', async () => {
    expect(await refsInFile('templates/admin/layout.html.twig', { line: 2, character: 0 }, false)).toEqual([
      'templates/admin/dashboard.html.twig:0',
    ]);
    expect(await refsInFile('templates/admin/dashboard.html.twig', { line: 3, character: 0 }, false)).toEqual([
      'src/Controller/Admin/DashboardController.php:12',
    ]);
  });
});

describe('références inverses : traductions', () => {
  const homeTitle = ['src/Service/WelcomeMessage.php:17', 'templates/admin/dashboard.html.twig:6'];

  it('depuis un usage : déclarations des catalogues puis usages du même domaine', async () => {
    expect(await refsIn('templates/x.html.twig', "{{ 'home.ti|tle'|trans }}")).toEqual([
      'translations/messages.fr.yaml:1',
      'translations/messages.en.xlf:4',
      ...homeTitle,
    ]);
  });

  it('depuis une clé de catalogue YAML (ligne exacte) ou XLIFF (unité qui contient la ligne)', async () => {
    expect(await refsInFile('translations/messages.fr.yaml', { line: 1, character: 6 }, false)).toEqual(homeTitle);
    expect(await refsInFile('translations/messages.fr.yaml', { line: 0, character: 1 }, false)).toBeNull();
    expect(await refsInFile('translations/messages.en.xlf', { line: 6, character: 20 }, false)).toEqual(homeTitle);
  });

  it('le domaine compte : dashboard.title (admin) n’est pas confondu avec messages', async () => {
    expect(await refsInFile('translations/admin.en.yaml', { line: 1, character: 6 }, false)).toEqual([
      'templates/admin/dashboard.html.twig:5',
    ]);
    expect(await refsIn('templates/x.html.twig', "{{ 'dashboard.ti|tle'|trans }}", false)).toEqual([]);
  });
});

describe('références inverses : services et paramètres', () => {
  const mailerUsages = ['config/services.yaml:22', 'src/Service/Newsletter.php:9', 'src/Service/Newsletter.php:15'];

  it('depuis un usage @id : déclaration puis usages', async () => {
    expect(await refsIn('config/packages/x.yaml', "a:\n    b: '@app.ma|iler'")).toEqual(['config/services.yaml:16', ...mailerUsages]);
  });

  it('depuis la clé de déclaration YAML ; un prototype (App\\:) est ignoré', async () => {
    expect(await refsInFile('config/services.yaml', { line: 16, character: 6 }, false)).toEqual(mailerUsages);
    expect(await refsInFile('config/services.yaml', { line: 9, character: 4 }, false)).toBeNull();
  });

  it('paramètre : depuis sa déclaration ou un usage %…%', async () => {
    const usages = ['config/packages/translation.yaml:1', 'config/services.yaml:23'];
    expect(await refsInFile('config/services.yaml', { line: 1, character: 8 }, false)).toEqual(usages);
    expect(await refsIn('config/packages/x.yaml', "a: '%app.default_lo|cale%'")).toEqual(['config/services.yaml:1', ...usages]);
  });

  it('depuis le nom d’une classe PHP : usages de ses services (ID de classe et alias)', async () => {
    expect(await refsInFile('src/Service/Mailer.php', { line: 4, character: 15 })).toEqual([
      'config/services.yaml:17',
      ...mailerUsages,
    ]);
    expect(await refsInFile('src/Service/Mailer.php', { line: 11, character: 20 })).toBeNull();
  });
});

describe('CodeLens', () => {
  async function lenses(rel: string): Promise<CodeLens[]> {
    const d: ParsedDocument = await doc(rel, readFileSync(path.join(fixtureRoot, rel), 'utf8'));
    return symfonyCodeLenses(ctx, d);
  }
  const titles = (ls: CodeLens[]) => ls.map((l) => [l.range.start.line, l.command?.title]);

  it('actions de contrôleur : méthodes, chemin, nom et nombre d’usages de chaque route', async () => {
    expect(titles(await lenses('src/Controller/BlogController.php'))).toEqual([
      [13, 'GET /blog/ · blog_index · 1 usage'],
      [19, 'GET /blog/page/{page} · blog_page · 1 usage'],
      [25, 'GET|HEAD /blog/{slug} · blog_show · 2 usages'],
      [32, 'GET|POST /blog/{id}/edit · blog_app_blog_edit · aucun usage'],
      [38, 'ANY /blog/legacy · blog_legacy_redirect · aucun usage'],
    ]);
  });

  it('contrôleur invocable : route de la classe au-dessus de __invoke', async () => {
    expect(titles(await lenses('src/Controller/ContactController.php'))).toEqual([[12, 'GET|POST /contact · app_contact · 1 usage']]);
  });

  it('clic : commande symfony.showReferences (URI, position, emplacements) ; sans usage, pas de commande', async () => {
    const [index, , , edit] = await lenses('src/Controller/BlogController.php');
    expect(index!.command!.command).toBe(SHOW_REFERENCES_COMMAND);
    const [uri, position, locations] = index!.command!.arguments as [string, Position, Location[]];
    expect(uriToPath(uri)).toBe(path.join(fixtureRoot, 'src/Controller/BlogController.php'));
    expect(position).toEqual({ line: 13, character: 4 });
    expect(where(locations)).toEqual(['templates/base.html.twig:10']);
    expect(edit!.command!.command).toBe('');
  });

  it('template : nombre d’usages en tête de fichier', async () => {
    expect(titles(await lenses('templates/base.html.twig'))).toEqual([[0, '6 usages']]);
    expect(titles(await lenses('templates/components/card.html.twig'))).toEqual([[0, '1 usage']]);
  });

  it('template : « rendu par » l’action qui le rend (render, #[Template]), avec sa route', async () => {
    expect(titles(await lenses('templates/home/about.html.twig'))).toEqual([
      [0, '1 usage'],
      [0, 'rendu par HomeController::about · GET /about'],
    ]);
    const hero = await lenses('templates/home/_hero.html.twig');
    expect(titles(hero).at(-1)).toEqual([0, 'rendu par HomeController::hero · GET /hero']);
    // Sans route : l'action seule ; clic → l'appel qui rend le template.
    const show = (await lenses('templates/shop/show.html.twig')).at(-1)!;
    expect(show.command?.title).toBe('rendu par ShopController::show');
    expect(show.command?.command).toBe(SHOW_REFERENCES_COMMAND);
    expect(where((show.command!.arguments as [string, Position, Location[]])[2])).toEqual(['src/Controller/ShopController.php:24']);
    // Template seulement étendu ou inclus : pas de « rendu par ».
    expect(titles(await lenses('templates/base.html.twig'))).toEqual([[0, '6 usages']]);
  });

  it('pas de CodeLens hors contrôleur ni pour un Twig hors des racines de templates', async () => {
    expect(await lenses('src/Service/Mailer.php')).toEqual([]);
    const d = await doc('assets/x.html.twig', '{{ x }}');
    expect(symfonyCodeLenses(ctx, d)).toEqual([]);
  });
});
