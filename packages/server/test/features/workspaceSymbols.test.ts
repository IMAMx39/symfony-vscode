import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { type WorkspaceSymbolContext, workspaceSymbols } from '../../src/features/workspaceSymbols';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { uriToPath } from '../../src/project/uri';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { fixtureRoot, serverRoot, testParsers } from '../helpers';

let ctx: WorkspaceSymbolContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
  project.services = ServiceIndex.merge({
    container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
    staticData: await loadStaticServices(fixtureRoot),
  });
  await project.rebuildTemplates();
  await project.rebuildStaticRoutes(parsers);
  await project.rebuildTranslations();
  await project.rebuildTwig(parsers);
  await project.rebuildContexts(parsers);
  ctx = {
    projectRoot: fixtureRoot,
    routes: project.routes,
    templates: project.templates,
    services: project.services,
    translations: project.translations,
    components: project.components,
    events: project.events,
  };
});

const KIND: Record<number, string> = { 1: 'File', 5: 'Class', 12: 'Function', 14: 'Constant', 15: 'String', 23: 'Struct', 24: 'Event' };

const found = (query: string) =>
  workspaceSymbols([ctx], query).map((s) => {
    const file = path.relative(fixtureRoot, uriToPath(s.location.uri)).split(path.sep).join('/');
    return `${KIND[s.kind]} ${s.name} (${s.containerName}) ${file}:${s.location.range.start.line}`;
  });

describe('symboles du workspace (Ctrl+T)', () => {
  it('routes : nom, chemin, déclaration', () => {
    expect(found('blog_show')).toContain('Function blog_show (route · /blog/{slug}) src/Controller/BlogController.php:25');
  });

  it('recherche approximative (lettres dans l’ordre, casse ignorée)', () => {
    expect(found('blgshw')).toContain('Function blog_show (route · /blog/{slug}) src/Controller/BlogController.php:25');
    expect(found('BLOGSHOW')).toEqual(found('blogshow'));
  });

  it('templates, services, paramètres, clés de traduction, composants, événements', () => {
    expect(found('_hero.html')).toContain('File home/_hero.html.twig (template) templates/home/_hero.html.twig:0');
    expect(found('app.mailer')).toContain('Class app.mailer (service · App\\Service\\Mailer) config/services.yaml:16');
    expect(found('app.default_locale')).toContain('Constant app.default_locale (paramètre) config/services.yaml:1');
    expect(found('home.title')).toEqual(expect.arrayContaining([expect.stringMatching(/^String home\.title \(traduction · messages\) translations\/messages\.(fr\.yaml:1|en\.xlf:4)$/)]));
    expect(found('Alert')).toContain('Struct Alert (composant) src/Twig/Components/Alert.php:7');
    expect(found('shop.order_placed')).toEqual([expect.stringMatching(/^Event shop\.order_placed \(événement · ShopEvents::ORDER_PLACED\) src\/Event\/ShopEvents\.php:\d+$/)]);
  });

  it('hors projet exclu (services du conteneur seulement, vendor/)', () => {
    expect(found('twig').filter((s) => s.startsWith('Class twig '))).toEqual([]);
  });

  it('nombre de résultats limité', () => {
    expect(workspaceSymbols([ctx], '', 5)).toHaveLength(5);
  });
});
