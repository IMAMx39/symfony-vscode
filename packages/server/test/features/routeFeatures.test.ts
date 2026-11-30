import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DiagnosticSeverity, type MarkupContent } from 'vscode-languageserver';
import { routeCompletion } from '../../src/features/routeCompletion';
import { routeDefinition } from '../../src/features/routeDefinition';
import { routeDiagnostics } from '../../src/features/routeDiagnostics';
import { routeHover } from '../../src/features/routeHover';
import { type RouteContext, findRouteReferences, routeReferenceAt } from '../../src/features/routeReferences';
import { RouteIndex } from '../../src/index/routeIndex';
import { pathToUri } from '../../src/project/uri';
import { readComposerInfo } from '../../src/sources/composer';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { ControllerLocator } from '../../src/sources/routing/controllerLocator';
import { loadStaticRoutes } from '../../src/sources/routing/staticRoutes';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: RouteContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const staticRoutes = await loadStaticRoutes(fixtureRoot, parsers);
  const locator = new ControllerLocator(parsers, (await readComposerInfo(fixtureRoot)).psr4);
  ctx = {
    parsers,
    routes: RouteIndex.merge({
      staticRoutes: [...staticRoutes.byFile.values()].flat(),
      staticComplete: staticRoutes.complete,
      console: parseDebugRouterJson(readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8')),
    }),
    projectRoot: fixtureRoot,
    locateController: (c) => locator.locate(c),
  };
});

async function at(fileName: string, textWithCursor: string) {
  const { text, position } = withCursor(textWithCursor);
  return { d: await doc(fileName, text), position };
}

describe('contextes de routes', () => {
  async function refAt(fileName: string, code: string): Promise<string | null> {
    const { d, position } = await at(fileName, code);
    return routeReferenceAt(ctx.parsers, d, position)?.name ?? null;
  }

  it.each([
    ["$this->redirectToRoute('app_|home');", 'app_home'],
    ["$this->redirectToRoute('|');", ''],
    ["$this->generateUrl('blog_|show', ['slug' => 'x']);", 'blog_show'],
    ["$router->generate('blog_|index');", 'blog_index'],
    ["$this->urlGenerator->generate('a|');", 'a'],
    ["$this?->generateUrl('a|');", 'a'],
    ["$this->redirectToRoute(route: 'a|');", 'a'],
    ["$this->generateUrl(route: 'a|');", 'a'],
    ["$router->generate(name: 'a|');", 'a'],
  ])('PHP %s', async (code, expected) => {
    expect(await refAt('src/X.php', `<?php\n${code}`)).toBe(expected);
  });

  it.each([
    ["$this->generateUrl('a', ['x' => 'b|']);"],
    ["$this->render('a|.html.twig');"],
    ["$this->redirect('/a|');"],
  ])('PHP hors contexte %s', async (code) => {
    expect(await refAt('src/X.php', `<?php\n${code}`)).toBeNull();
  });

  it.each([
    ["{{ path('app_|home') }}", 'app_home'],
    ["{{ url('|') }}", ''],
    ['<a href="{{ path("blog_|show", {slug: s}) }}">', 'blog_show'],
    ["{% set u = url('a|') %}", 'a'],
  ])('Twig %s', async (code, expected) => {
    expect(await refAt('templates/x.html.twig', code)).toBe(expected);
  });

  it.each([["{{ path('a', {x: 'b|'}) }}"], ["{{ asset('a|') }}"], ["{% include 'a|' %}"]])('Twig hors contexte %s', async (code) => {
    expect(await refAt('templates/x.html.twig', code)).toBeNull();
  });

  it('trouve toutes les références des fichiers de la fixture', async () => {
    const names = async (rel: string) =>
      findRouteReferences(ctx.parsers, await doc(rel, readFileSync(path.join(fixtureRoot, rel), 'utf8'))).map((r) => r.name);
    expect(await names('templates/base.html.twig')).toEqual(['feed_rss', 'app_home', 'blog_index', 'blog_page', 'app_contact']);
    expect(await names('src/Controller/BlogController.php')).toEqual(['blog_show', 'blog_show', 'app_home']);
  });
});

describe('complétion des routes', () => {
  it('propose toutes les routes avec méthode et chemin', async () => {
    const { d, position } = await at('templates/x.html.twig', "{{ path('|') }}");
    const items = routeCompletion(ctx, d, position);
    expect(items?.map((i) => i.label)).toEqual(ctx.routes.names());
    expect(items?.find((i) => i.label === 'blog_show')).toMatchObject({
      detail: 'GET|HEAD /blog/{slug}',
      textEdit: { newText: 'blog_show', range: { start: { line: 0, character: 9 }, end: { line: 0, character: 9 } } },
    });
    expect(items?.find((i) => i.label === 'blog_legacy_redirect')?.detail).toBe('ANY /blog/legacy');
  });

  it.each([
    ['templates/x.html.twig', "{{ path('blo|"],
    ['templates/x.html.twig', "<a href=\"{{ url('|"],
    ['src/X.php', "<?php\nreturn $this->redirectToRoute('|"],
    ['src/X.php', "<?php\n$this->generateUrl('app|"],
  ])('chaîne non fermée : %s', async (file, code) => {
    const { d, position } = await at(file, code);
    expect(routeCompletion(ctx, d, position)?.length).toBe(ctx.routes.names().length);
  });

  it('hors contexte : null', async () => {
    const { d, position } = await at('templates/x.html.twig', "{{ asset('|') }}");
    expect(routeCompletion(ctx, d, position)).toBeNull();
  });
});

describe('survol', () => {
  async function hover(fileName: string, code: string): Promise<string | undefined> {
    const { d, position } = await at(fileName, code);
    return (routeHover(ctx, d, position)?.contents as MarkupContent | undefined)?.value;
  }

  it('chemin, méthodes, contrôleur et paramètres', async () => {
    const md = await hover('templates/x.html.twig', "{{ path('blog_pa|ge') }}");
    expect(md).toContain('**blog_page**');
    expect(md).toContain('`GET` `/blog/page/{page}`');
    expect(md).toContain('`App\\Controller\\BlogController::page`');
    expect(md).toContain('`page` : facultatif (défaut `1`), exigence `\\d+`');
  });

  it('paramètre requis', async () => {
    const md = await hover('src/X.php', "<?php $this->generateUrl('blog_sh|ow');");
    expect(md).toContain('`slug` : requis');
  });

  it('plage = le nom de la route ; rien pour une route inconnue', async () => {
    const { d, position } = await at('templates/x.html.twig', "{{ path('app_ho|me') }}");
    expect(routeHover(ctx, d, position)?.range).toEqual({ start: { line: 0, character: 9 }, end: { line: 0, character: 17 } });
    expect(await hover('templates/x.html.twig', "{{ path('nope|') }}")).toBeUndefined();
  });
});

describe('aller à la définition (méthode du contrôleur)', () => {
  async function define(fileName: string, code: string) {
    const { d, position } = await at(fileName, code);
    return routeDefinition(ctx, d, position);
  }
  const controller = (rel: string) => pathToUri(path.join(fixtureRoot, 'src/Controller', rel));

  it('route en attribut → méthode (localisation statique)', async () => {
    const [link] = (await define('templates/x.html.twig', "{{ path('blog_sh|ow') }}")) ?? [];
    expect(link?.targetUri).toBe(controller('BlogController.php'));
    expect(link?.targetSelectionRange.start).toEqual({ line: 26, character: 20 });
    expect(link?.originSelectionRange).toEqual({ start: { line: 0, character: 9 }, end: { line: 0, character: 18 } });
  });

  it('route YAML / XML → méthode résolue via PSR-4', async () => {
    const [yaml] = (await define('src/X.php', "<?php $this->redirectToRoute('legacy_pa|ge');")) ?? [];
    expect(yaml?.targetUri).toBe(controller('LegacyController.php'));
    expect(yaml?.targetSelectionRange.start).toEqual({ line: 9, character: 20 });
    const [xml] = (await define('templates/x.html.twig', "{{ url('feed_r|ss') }}")) ?? [];
    expect(xml?.targetSelectionRange.start).toEqual({ line: 14, character: 20 });
  });

  it('contrôleur invocable → __invoke', async () => {
    const [link] = (await define('templates/x.html.twig', "{{ path('app_con|tact') }}")) ?? [];
    expect(link?.targetUri).toBe(controller('ContactController.php'));
    expect(link?.targetSelectionRange.start.line).toBe(12);
  });

  it('route inconnue : null', async () => {
    expect(await define('templates/x.html.twig', "{{ path('nope|') }}")).toBeNull();
  });
});

describe('diagnostics', () => {
  async function diagnose(fileName: string, text: string, override: Partial<RouteContext> = {}) {
    return routeDiagnostics({ ...ctx, ...override }, await doc(fileName, text));
  }

  it('signale une route inconnue', async () => {
    expect(await diagnose('templates/x.html.twig', "{{ path('app_home') }}\n{{ url('nope') }}")).toEqual([
      {
        severity: DiagnosticSeverity.Warning,
        range: { start: { line: 1, character: 8 }, end: { line: 1, character: 12 } },
        message: 'Route inconnue : « nope »',
        source: 'symfony',
        code: 'route-not-found',
      },
    ]);
  });

  it('aucun faux positif sur la fixture', async () => {
    for (const rel of [
      'templates/base.html.twig',
      'src/Controller/BlogController.php',
      'src/Controller/HomeController.php',
    ]) {
      expect(await diagnose(rel, readFileSync(path.join(fixtureRoot, rel), 'utf8')), rel).toEqual([]);
    }
  });

  it('index incomplet (ni console ni config entièrement lue) : aucun diagnostic', async () => {
    const routes = RouteIndex.merge({ staticRoutes: [], staticComplete: false });
    expect(await diagnose('templates/x.html.twig', "{{ path('nope') }}", { routes })).toEqual([]);
  });

  it('ignore les alias Classe::méthode et les noms dynamiques', async () => {
    expect(await diagnose('templates/x.html.twig', "{{ path('App\\\\Controller\\\\X::y') }}{{ path(\"a#{b}\") }}")).toEqual([]);
  });

  it('->generate() : seulement sur un objet qui ressemble à un routeur', async () => {
    expect(await diagnose('src/X.php', "<?php $uuidFactory->generate('nope');")).toEqual([]);
    for (const call of ["$router->generate('nope');", "$this->urlGenerator->generate('nope');", "$this->generateUrl('nope');"]) {
      expect(await diagnose('src/X.php', `<?php ${call}`), call).toHaveLength(1);
    }
  });
});
