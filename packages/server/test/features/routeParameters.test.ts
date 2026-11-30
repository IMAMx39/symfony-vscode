import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { routeParameterCompletion, routeParameterDiagnostics } from '../../src/features/routeParameters';
import type { RouteContext } from '../../src/features/routeReferences';
import { RouteIndex } from '../../src/index/routeIndex';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { loadStaticRoutes } from '../../src/sources/routing/staticRoutes';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: RouteContext;
let staticCtx: RouteContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const staticRoutes = [...(await loadStaticRoutes(fixtureRoot, parsers)).byFile.values()].flat();
  const base = { parsers, projectRoot: fixtureRoot, locateController: async () => undefined };
  ctx = {
    ...base,
    routes: RouteIndex.merge({
      staticRoutes,
      staticComplete: true,
      console: parseDebugRouterJson(readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8')),
    }),
  };
  // Analyse statique seule : les valeurs par défaut viennent des arguments PHP (`int $page = 1`).
  staticCtx = { ...base, routes: RouteIndex.merge({ staticRoutes, staticComplete: true }) };
});

async function diagnose(fileName: string, text: string, c = ctx) {
  return routeParameterDiagnostics(c, await doc(fileName, text)).map((d) => [d.range.start.line, d.range.start.character, d.message]);
}

async function complete(fileName: string, code: string) {
  const { text, position } = withCursor(code);
  const items = routeParameterCompletion(ctx, await doc(fileName, text), position);
  return items && items.map((i) => [i.label, i.detail, i.textEdit && 'newText' in i.textEdit ? i.textEdit.newText : undefined]);
}

describe('paramètres de route : diagnostic « paramètre requis manquant »', () => {
  it('Twig : path() sans paramètres, avec un littéral incomplet ; complet : rien', async () => {
    expect(
      await diagnose(
        'templates/x.html.twig',
        "{{ path('blog_show') }}\n{{ url('blog_show', {page: 2}) }}\n{{ path('blog_show', {slug: 'a'}) }}\n{{ path('blog_show', {'slug': 'a'}) }}\n{{ path('blog_show', {slug}) }}",
      ),
    ).toEqual([
      [0, 9, 'Paramètre requis manquant pour la route « blog_show » : slug'],
      [1, 8, 'Paramètre requis manquant pour la route « blog_show » : slug'],
    ]);
  });

  it('PHP : generateUrl, redirectToRoute (paramètre nommé), $router->generate', async () => {
    expect(
      await diagnose(
        'src/X.php',
        `<?php
$this->generateUrl('blog_show');
$this->redirectToRoute('blog_show', ['slug' => 'a']);
$this->redirectToRoute('blog_show', parameters: ['page' => 1]);
$this->router->generate('blog_show', ['slug' => $s]);
$uuid->generate('blog_show');`,
      ),
    ).toEqual([
      [1, 20, 'Paramètre requis manquant pour la route « blog_show » : slug'],
      [3, 24, 'Paramètre requis manquant pour la route « blog_show » : slug'],
    ]);
  });

  it('paramètres dynamiques (variable, clé calculée, décomposition) ou route inconnue : rien', async () => {
    expect(
      await diagnose(
        'src/X.php',
        "<?php\n$this->generateUrl('blog_show', $params);\n$this->generateUrl('blog_show', [$key => 1]);\n$this->generateUrl('blog_show', [...$p]);\n$this->generateUrl('nope');",
      ),
    ).toEqual([]);
    expect(await diagnose('templates/x.html.twig', "{{ path('blog_show', params) }}\n{{ path('blog_show', {(key): 1}) }}")).toEqual([]);
  });

  it('paramètre facultatif (valeur par défaut, y compris d’un argument PHP) et _locale : rien', async () => {
    expect(await diagnose('templates/x.html.twig', "{{ path('blog_page') }}")).toEqual([]);
    expect(await diagnose('templates/x.html.twig', "{{ path('blog_page') }}", staticCtx)).toEqual([]);
  });
});

describe('paramètres de route : complétion des clés', () => {
  it('Twig : clés du hash, sans celles déjà présentes', async () => {
    expect(await complete('templates/x.html.twig', "{{ path('blog_show', {|}) }}")).toEqual([['slug', 'requis', 'slug: ']]);
    expect(await complete('templates/x.html.twig', "{{ path('blog_page', {pa|}) }}")).toEqual([['page', 'facultatif (défaut 1), exigence \\d+', 'page: ']]);
    expect(await complete('templates/x.html.twig', "{{ path('blog_show', {slug: 1, |}) }}")).toEqual([]);
    expect(await complete('templates/x.html.twig', "{{ path('blog_show', {'sl|': 1}) }}")).toEqual([['slug', 'requis', 'slug']]);
  });

  it('PHP : clés du tableau (dans une chaîne ou hors chaîne)', async () => {
    expect(await complete('src/X.php', "<?php $this->generateUrl('blog_show', ['|']);")).toEqual([['slug', 'requis', 'slug']]);
    expect(await complete('src/X.php', "<?php $this->generateUrl('blog_show', [|]);")).toEqual([['slug', 'requis', "'slug' => "]]);
    expect(await complete('src/X.php', "<?php $this->redirectToRoute('blog_page', parameters: ['p|' => 2]);")).toEqual([
      ['page', 'facultatif (défaut 1), exigence \\d+', 'page'],
    ]);
  });

  it('hors des paramètres (nom de la route, valeur, autre appel) : null', async () => {
    expect(await complete('templates/x.html.twig', "{{ path('blog_sh|ow', {}) }}")).toBeNull();
    expect(await complete('src/X.php', "<?php $this->generateUrl('blog_show', ['slug' => '|']);")).toBeNull();
    expect(await complete('src/X.php', "<?php $this->other('blog_show', ['|']);")).toBeNull();
  });
});
