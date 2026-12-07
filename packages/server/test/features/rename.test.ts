import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Position, WorkspaceEdit } from 'vscode-languageserver';
import { type RenameContext, prepareSymfonyRename, symfonyRename } from '../../src/features/rename';
import { loadUsageIndex } from '../../src/features/usages';
import { RouteIndex } from '../../src/index/routeIndex';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { TemplateIndex } from '../../src/index/templateIndex';
import { TranslationIndex } from '../../src/index/translationIndex';
import { offsetAt } from '../../src/parsing/twigScan';
import { uriToPath } from '../../src/project/uri';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { loadStaticRoutes } from '../../src/sources/routing/staticRoutes';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { discoverTemplateRoots } from '../../src/sources/templateRoots';
import { readTranslationConfig } from '../../src/sources/translations/translationConfig';
import { discoverTranslationDirs, loadCatalogueFiles } from '../../src/sources/translations/translationFiles';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: RenameContext;
/** Textes des documents fictifs (non enregistrés), par chemin. */
const openTexts = new Map<string, string>();

beforeAll(async () => {
  const parsers = await testParsers();
  const staticRoutes = await loadStaticRoutes(fixtureRoot, parsers);
  const config = await readTranslationConfig(fixtureRoot, (n) => (n === 'app.default_locale' ? 'fr' : undefined));
  const locales = { defaultLocale: config.defaultLocale ?? 'en', fallbacks: config.fallbacks };
  ctx = {
    parsers,
    projectRoot: fixtureRoot,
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
    readText: async (file) => openTexts.get(file) ?? readFile(file, 'utf8'),
  };
});

const rel = (file: string) => path.relative(fixtureRoot, file).split(path.sep).join('/');

/** `fichier:ligne ancien→nouveau`, triés : le texte remplacé est lu dans le fichier. */
function describeEdit(edit: WorkspaceEdit): string[] {
  const out: string[] = [];
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) {
    const file = uriToPath(uri);
    const text = openTexts.get(file) ?? readFileSync(file, 'utf8');
    for (const e of edits) {
      const old = text.slice(offsetAt(text, e.range.start), offsetAt(text, e.range.end));
      out.push(`${rel(file)}:${e.range.start.line} ${old}→${e.newText}`);
    }
  }
  return out.sort();
}

interface Target {
  file: string;
  position: Position;
  document?: Awaited<ReturnType<typeof doc>>;
}

/** Document fictif (marqueur |), ou fichier réel de la fixture à une position. */
async function virtual(fileName: string, code: string): Promise<Target> {
  const { text, position } = withCursor(code);
  const document = await doc(fileName, text);
  openTexts.set(document.path!, text);
  return { file: document.path!, position, document };
}

async function real(file: string, line: number, marker: string, delta = 1): Promise<Target> {
  const full = path.join(fixtureRoot, file);
  const text = readFileSync(full, 'utf8');
  const lineText = text.split('\n')[line]!;
  const character = lineText.indexOf(marker);
  if (character < 0) throw new Error(`${marker} absent de ${file}:${line}`);
  const parsed = /\.(php|twig|ya?ml)$/.test(file) ? await doc(file, text) : undefined;
  return { file: full, position: { line, character: character + delta }, ...(parsed ? { document: parsed } : {}) };
}

const asTarget = (t: Target) => ({ path: t.file, ...(t.document ? { doc: t.document } : {}) });

async function prepare(t: Target) {
  const result = await prepareSymfonyRename(ctx, asTarget(t), t.position);
  if (!result || 'error' in result) return result;
  return { placeholder: result.placeholder, text: (openTexts.get(t.file) ?? readFileSync(t.file, 'utf8')).split('\n')[result.range.start.line]!.slice(result.range.start.character, result.range.end.character) };
}

async function rename(t: Target, newName: string) {
  const result = await symfonyRename(ctx, asTarget(t), t.position, newName);
  if (!result || 'error' in result) return result;
  return { edits: describeEdit(result.edit), skipped: result.skipped };
}

describe('renommer une route', () => {
  it('depuis un usage : déclaration (#[Route]) et tous les usages, document ouvert compris', async () => {
    const t = await virtual('templates/x.html.twig', "{{ path('app_h|ome') }}");
    expect(await prepare(t)).toEqual({ placeholder: 'app_home', text: 'app_home' });
    expect(await rename(t, 'app_index')).toEqual({
      edits: [
        'src/Controller/BlogController.php:41 app_home→app_index',
        'src/Controller/HomeController.php:11 app_home→app_index',
        'templates/base.html.twig:9 app_home→app_index',
        'templates/home/index.html.twig:16 app_home→app_index',
        'templates/x.html.twig:0 app_home→app_index',
      ],
      skipped: 0,
    });
  });

  it('préfixe de classe (blog_) : seul le nom écrit change, le préfixe doit rester', async () => {
    const t = await real('src/Controller/BlogController.php', 25, "'show'");
    expect(await prepare(t)).toEqual({ placeholder: 'blog_show', text: 'show' });
    expect((await rename(t, 'blog_detail'))).toMatchObject({
      edits: [
        'src/Controller/BlogController.php:16 blog_show→blog_detail',
        'src/Controller/BlogController.php:25 show→detail',
        'src/Controller/BlogController.php:35 blog_show→blog_detail',
      ],
    });
    expect(await rename(t, 'post_detail')).toEqual({ error: 'Le nom doit garder le préfixe « blog_ » de la classe ou de l’import.' });
  });

  it('YAML et XML', async () => {
    const yaml = await real('config/routes/legacy.yaml', 0, 'legacy_page');
    expect(await rename(yaml, 'old_page')).toMatchObject({ edits: ['config/routes/legacy.yaml:0 legacy_page→old_page'] });
    const xml = await real('config/routes/feeds.xml', 6, 'feed_rss');
    expect(await rename(xml, 'feed_atom')).toMatchObject({
      edits: ['config/routes/feeds.xml:6 feed_rss→feed_atom', 'templates/base.html.twig:5 feed_rss→feed_atom'],
    });
  });

  it('refus : nom déjà pris, nom invalide, route sans déclaration dans le projet', async () => {
    const t = await virtual('templates/x.html.twig', "{{ path('app_h|ome') }}");
    expect(await rename(t, 'blog_show')).toEqual({ error: 'La route « blog_show » existe déjà.' });
    expect(await rename(t, 'app home')).toEqual({ error: 'Nom invalide : « app home ».' });
    const unknown = await virtual('templates/x.html.twig', "{{ path('no_su|ch_route') }}");
    expect(await prepare(unknown)).toEqual({ error: 'Déclaration de « no_such_route » introuvable dans le projet.' });
  });

  it('hors d’un nom (ligne de l’attribut, mais pas sur le nom) : rien', async () => {
    expect(await prepare(await real('src/Controller/HomeController.php', 11, 'methods'))).toBeNull();
  });
});

describe('renommer une clé de traduction', () => {
  it('catalogue YAML imbriqué (dernier segment), XLIFF (id, resname, source) et usages du domaine', async () => {
    const t = await virtual('templates/x.html.twig', "{{ 'home.ti|tle'|trans }}");
    expect(await prepare(t)).toEqual({ placeholder: 'home.title', text: 'home.title' });
    expect(await rename(t, 'home.heading')).toEqual({
      edits: [
        'src/Service/WelcomeMessage.php:17 home.title→home.heading',
        'templates/admin/dashboard.html.twig:6 home.title→home.heading',
        'templates/x.html.twig:0 home.title→home.heading',
        'translations/messages.en.xlf:4 home.title→home.heading',
        'translations/messages.en.xlf:4 home.title→home.heading',
        'translations/messages.en.xlf:5 home.title→home.heading',
        'translations/messages.fr.yaml:1 title→heading',
      ],
      skipped: 0,
    });
  });

  it('depuis la clé du catalogue ; clé à plat (nav.blog)', async () => {
    const t = await real('translations/messages.fr.yaml', 3, 'nav.blog');
    expect(await prepare(t)).toEqual({ placeholder: 'nav.blog', text: 'nav.blog' });
    const result = await rename(t, 'menu.blog');
    expect(result && 'edits' in result ? result.edits.filter((e) => e.startsWith('translations/')) : result).toEqual([
      'translations/messages.en.xlf:12 nav.blog→menu.blog',
      'translations/messages.en.xlf:12 nav.blog→menu.blog',
      'translations/messages.en.xlf:13 nav.blog→menu.blog',
      'translations/messages.fr.yaml:3 nav.blog→menu.blog',
    ]);
  });

  it('refus : clé imbriquée déplacée sous un autre parent, clé existante', async () => {
    const t = await virtual('templates/x.html.twig', "{{ 'home.ti|tle'|trans }}");
    expect(await rename(t, 'welcome.title')).toEqual({
      error: 'Clé imbriquée dans translations/messages.fr.yaml : seul ce qui suit « home. » peut changer.',
    });
    expect(await rename(t, 'home.subtitle')).toEqual({ error: 'La clé « home.subtitle » existe déjà dans le domaine « messages ».' });
  });
});

describe('renommer un service ou un paramètre', () => {
  it('service : clé YAML et usages (@id, Autowire, service())', async () => {
    const t = await virtual('config/packages/x.yaml', "a:\n    b: '@app.ma|iler'");
    expect(await prepare(t)).toEqual({ placeholder: 'app.mailer', text: 'app.mailer' });
    expect(await rename(t, 'app.smtp_mailer')).toMatchObject({
      edits: [
        'config/packages/x.yaml:1 app.mailer→app.smtp_mailer',
        'config/services.yaml:16 app.mailer→app.smtp_mailer',
        'config/services.yaml:22 app.mailer→app.smtp_mailer',
        'src/Service/Newsletter.php:15 app.mailer→app.smtp_mailer',
        'src/Service/Newsletter.php:9 app.mailer→app.smtp_mailer',
      ],
    });
  });

  it('refus : ID de classe, service du conteneur seulement, ID déjà pris', async () => {
    const cls = await real('config/services.yaml', 20, 'App\\Service\\Greeter');
    expect(await prepare(cls)).toEqual({ error: 'L’ID « App\\Service\\Greeter » est un nom de classe : renommez la classe.' });
    const container = await virtual('config/packages/x.yaml', "a: '@twi|g'");
    expect(await prepare(container)).toEqual({ error: 'Déclaration de « twig » introuvable dans le projet.' });
    const t = await real('config/services.yaml', 16, 'app.mailer');
    expect(await rename(t, 'twig')).toEqual({ error: 'Le service « twig » existe déjà.' });
  });

  it('paramètre : clé YAML et usages %…%', async () => {
    const t = await real('config/services.yaml', 1, 'app.default_locale');
    expect(await prepare(t)).toEqual({ placeholder: 'app.default_locale', text: 'app.default_locale' });
    expect(await rename(t, 'app.locale')).toMatchObject({
      edits: [
        'config/packages/translation.yaml:1 app.default_locale→app.locale',
        'config/services.yaml:1 app.default_locale→app.locale',
        'config/services.yaml:23 app.default_locale→app.locale',
      ],
    });
  });

  it('template : non pris en charge (rien)', async () => {
    expect(await prepare(await virtual('src/X.php', "<?php $this->render('home/_he|ro.html.twig');"))).toBeNull();
  });
});
