// Jalon 17 : survols des filtres/fonctions/tests Twig, variables d'environnement, événements et composants.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hover, MarkupContent } from 'vscode-languageserver';
import { envHover } from '../../src/features/envVariables';
import { eventHover } from '../../src/features/events';
import type { SymfonyContext } from '../../src/features/symfonyContext';
import { twigCallableHover } from '../../src/features/twigCallableHover';
import { componentHover } from '../../src/features/twigComponents';
import type { TwigContext } from '../../src/features/twigContext';
import { UsageIndex } from '../../src/index/usageIndex';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

let symfony: SymfonyContext;
let twig: TwigContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
  project.services = ServiceIndex.merge({
    container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
    staticData: await loadStaticServices(fixtureRoot),
  });
  await project.rebuildTemplates();
  await project.rebuildTwig(parsers);
  await project.rebuildContexts(parsers);
  symfony = project.symfonyContext(parsers);
  twig = {
    parsers,
    projectRoot: fixtureRoot,
    templates: project.templates,
    usages: UsageIndex.empty(),
    callables: project.callables,
    components: project.components,
    globals: project.twigGlobals,
    readText: (file) => readFile(file, 'utf8'),
  };
});

/** Contenu et plage (texte couvert) du survol au marqueur `‸`. */
async function hoverAt<C>(provide: (ctx: C, d: Awaited<ReturnType<typeof doc>>, p: { line: number; character: number }) => Promise<Hover | null>, ctx: C, fileName: string, code: string) {
  const { position } = withCursor(code.replaceAll('|', '¦').replace('‸', '|'));
  const text = code.replace('‸', '');
  const hover = await provide(ctx, await doc(fileName, text), position);
  if (!hover) return null;
  const range = hover.range!;
  return { value: (hover.contents as MarkupContent).value, covered: text.split('\n')[range.start.line]!.slice(range.start.character, range.end.character) };
}

describe('survols', () => {
  it('filtre, fonction et test Twig : signature et extension', async () => {
    const filter = await hoverAt(twigCallableHover, twig, 'templates/x.html.twig', '{{ 1999|pr‸ice }}');
    expect(filter?.covered).toBe('price');
    expect(filter?.value).toContain("price(currency = 'EUR')");
    expect(filter?.value).toContain('filtre');
    expect(filter?.value).toContain('App\\Twig\\AppExtension');
    const fn = await hoverAt(twigCallableHover, twig, 'templates/x.html.twig', "{{ gree‸ting('a') }}");
    expect(fn?.value).toContain('fonction');
    expect(await hoverAt(twigCallableHover, twig, 'templates/x.html.twig', '{{ unkn‸own }}')).toBeNull();
  });

  it('variable d’environnement : valeur par fichier', async () => {
    const env = await hoverAt(envHover, symfony, 'config/packages/x.yaml', "a: '%env(SHOP_N‸AME)%'");
    expect(env?.covered).toBe('SHOP_NAME');
    expect(env?.value).toContain('**SHOP_NAME**');
    expect(env?.value).toContain('`.env` : `Boutique de démo`');
  });

  it('événement : constante, classe et écouteurs', async () => {
    const e = await hoverAt(eventHover, symfony, 'src/X.php', "<?php\n#[AsEventListener(event: 'shop.order_pl‸aced')]\nclass X {}");
    expect(e?.covered).toBe('shop.order_placed');
    expect(e?.value).toContain('**shop.order_placed**');
    expect(e?.value).toContain('ShopEvents::ORDER_PLACED');
  });

  it('composant : classe, template, props', async () => {
    const c = await hoverAt(componentHover, twig, 'templates/x.html.twig', '<twig:Al‸ert type="info" />');
    expect(c?.covered).toBe('Alert');
    expect(c?.value).toContain('App\\Twig\\Components\\Alert');
    expect(c?.value).toContain('components/Alert.html.twig');
    expect(c?.value).toContain('`type`, `message`');
    const anonymous = await hoverAt(componentHover, twig, 'templates/x.html.twig', "{{ component('ca‸rd') }}");
    expect(anonymous?.value).toContain('anonyme');
  });
});
