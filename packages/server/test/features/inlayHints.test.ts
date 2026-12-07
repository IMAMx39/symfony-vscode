import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { InlayHint, Range } from 'vscode-languageserver';
import { type InlayHintContext, hintLabel, symfonyInlayHints } from '../../src/features/inlayHints';
import { RouteIndex } from '../../src/index/routeIndex';
import { TranslationIndex } from '../../src/index/translationIndex';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { loadStaticRoutes } from '../../src/sources/routing/staticRoutes';
import { readTranslationConfig } from '../../src/sources/translations/translationConfig';
import { discoverTranslationDirs, loadCatalogueFiles } from '../../src/sources/translations/translationFiles';
import { doc, fixtureRoot, serverRoot, testParsers } from '../helpers';

let ctx: InlayHintContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const staticRoutes = await loadStaticRoutes(fixtureRoot, parsers);
  const config = await readTranslationConfig(fixtureRoot, (n) => (n === 'app.default_locale' ? 'fr' : undefined));
  const locales = { defaultLocale: config.defaultLocale ?? 'en', fallbacks: config.fallbacks };
  ctx = {
    parsers,
    routes: RouteIndex.merge({
      staticRoutes: [...staticRoutes.byFile.values()].flat(),
      staticComplete: staticRoutes.complete,
      console: parseDebugRouterJson(readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8')),
    }),
    translations: TranslationIndex.build(await loadCatalogueFiles(await discoverTranslationDirs(fixtureRoot, config), locales), locales),
  };
});

const ALL: Range = { start: { line: 0, character: 0 }, end: { line: 1000, character: 0 } };
const both = { translations: true, routes: true };

async function hints(fileName: string, text: string, settings = both, range = ALL): Promise<string[]> {
  const result: InlayHint[] = symfonyInlayHints(ctx, await doc(fileName, text), range, settings);
  // Texte avant l'indice, pour vérifier sa position.
  return result.map((h) => {
    const line = text.split('\n')[h.position.line]!;
    return `${line.slice(0, h.position.character)}⟨${h.label as string}⟩`;
  });
}

describe('inlay hints', () => {
  it('Twig : traduction après la clé, chemin après le nom de route', async () => {
    expect(await hints('templates/x.html.twig', "{{ 'home.title'|trans }} <a href=\"{{ path('blog_show', {slug: 'a'}) }}\">")).toEqual([
      "{{ 'home.title'⟨Bienvenue⟩",
      "{{ 'home.title'|trans }} <a href=\"{{ path('blog_show'⟨/blog/{slug}⟩",
    ]);
  });

  it('PHP : ->trans(), redirectToRoute()', async () => {
    const code = "<?php\nclass X { function a() { $this->translator->trans('home.subtitle'); return $this->redirectToRoute('app_home'); } }";
    expect(await hints('src/X.php', code)).toEqual([
      "class X { function a() { $this->translator->trans('home.subtitle'⟨Le site de démonstration⟩",
      "class X { function a() { $this->translator->trans('home.subtitle'); return $this->redirectToRoute('app_home'⟨/⟩",
    ]);
  });

  it('{% trans %}…{% endtrans %} : juste après la clé ; clé ou route inconnue : rien', async () => {
    expect(await hints('templates/x.html.twig', "{% trans %}home.title{% endtrans %} {{ 'nope'|trans }} {{ path('nope') }}")).toEqual([
      '{% trans %}home.title⟨Bienvenue⟩',
    ]);
  });

  it('réglages et plage demandée', async () => {
    const text = "{{ 'home.title'|trans }}\n{{ path('app_home') }}";
    expect(await hints('templates/x.html.twig', text, { translations: false, routes: true })).toEqual(["{{ path('app_home'⟨/⟩"]);
    expect(await hints('templates/x.html.twig', text, { translations: true, routes: false })).toEqual(["{{ 'home.title'⟨Bienvenue⟩"]);
    const firstLine: Range = { start: { line: 0, character: 0 }, end: { line: 0, character: 30 } };
    expect(await hints('templates/x.html.twig', text, both, firstLine)).toEqual(["{{ 'home.title'⟨Bienvenue⟩"]);
  });

  it('valeur longue tronquée, sur une ligne ; info-bulle : domaine et locale', async () => {
    const d = await doc('templates/x.html.twig', "{{ 'home.title'|trans }}");
    const [hint] = symfonyInlayHints(ctx, d, ALL, both);
    expect(hint).toMatchObject({ paddingLeft: true, tooltip: 'messages · fr' });
    expect(hintLabel(`Bonjour
  ${'x'.repeat(60)}`)).toBe(`Bonjour ${'x'.repeat(32)}…`);
  });
});
