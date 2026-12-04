import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileRoutePath, matchUrl, parseUrlInput } from '../../src/features/urlMatch';
import type { RouteInfo } from '../../src/index/routeIndex';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { serverRoot } from '../helpers';

// Routes de la fixture, dans l'ordre de debug:router (celui du matcher de Symfony).
const routes = parseDebugRouterJson(readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8'));

function route(p: string, extra: Partial<RouteInfo> = {}): RouteInfo {
  return { name: p, path: p, methods: [], defaults: {}, requirements: {}, source: 'attribute', ...extra };
}

function names(input: string): Array<[string, Record<string, string>, boolean, boolean]> {
  const url = parseUrlInput(input);
  if (!url) throw new Error(`URL refusée : ${input}`);
  return matchUrl(routes, url).map((m) => [m.route.name, m.params, m.methodAllowed, m.redirect]);
}

describe('saisie de l’URL', () => {
  it.each([
    ['https://localhost:8000/blog/hello?x=1#top', { path: '/blog/hello' }],
    ['localhost:8000/contact', { path: '/contact' }],
    ['127.0.0.1/contact', { path: '/contact' }],
    ['/blog/caf%C3%A9', { path: '/blog/café' }],
    ['/blog/%E0%A4%A', { path: '/blog/%E0%A4%A' }],
    ['/index.php/contact', { path: '/contact' }],
    ['http://x.test/index.php', { path: '/' }],
    ['POST /contact', { path: '/contact', method: 'POST' }],
    ['  get   https://x.test/about  ', { path: '/about', method: 'GET' }],
    ['blog/hello', { path: '/blog/hello' }],
  ])('%j', (input, expected) => {
    expect(parseUrlInput(input)).toEqual(expected);
  });

  it.each([[''], ['   '], ['mailto:a@b.c']])('refusée %j', (input) => {
    expect(parseUrlInput(input)).toBeUndefined();
  });
});

describe('compilation des chemins (comme RouteCompiler)', () => {
  it.each([
    ['/blog/{slug}', {}, {}, ['/blog/hello'], ['/blog', '/blog/a/b', '/blog/']],
    ['/blog/page/{page}', { page: '\\d+' }, { page: 1 }, ['/blog/page', '/blog/page/3'], ['/blog/page/', '/blog/page/x']],
    ['/{page}', {}, { page: 1 }, ['/', '/2'], ['']],
    ['/{a}/{b}', {}, { b: 'x' }, ['/1', '/1/2'], ['/']],
    ['/{a}/{b}', {}, { a: 'x' }, ['/1/2'], ['/1']],
    ['/{!a}', {}, { a: 'x' }, ['/1'], ['/']],
    ['/feed.{_format}', { _format: 'xml|json' }, {}, ['/feed.xml', '/feed.json'], ['/feed.html', '/feed.']],
    ['/{name}.{_format}', {}, {}, ['/a.b', '/a.b.c'], ['/ab', '/.b']],
    ['/lang/{_locale}', { _locale: '^(fr|en)$' }, {}, ['/lang/fr'], ['/lang/de', '/lang/fren']],
    ['/u/{name}', { name: '\\p{Lu}\\p{Ll}+' }, {}, ['/u/Élodie'], ['/u/élodie']],
    // `\-` hors classe : refusé par le drapeau `u` de JavaScript, accepté sans.
    ['/r/{x}', { x: 'a\\-z' }, {}, ['/r/a-z'], ['/r/b']],
  ])('%s %j %j', (p, requirements, defaults, accepted, refused) => {
    const regex = compileRoutePath(route(p, { requirements, defaults }));
    expect(regex).toBeDefined();
    for (const url of accepted) expect(regex!.test(url), url).toBe(true);
    for (const url of refused) expect(regex!.test(url), url).toBe(false);
  });

  it('exigence invalide : route ignorée', () => {
    expect(compileRoutePath(route('/{x}', { requirements: { x: '(?<=a' } }))).toBeUndefined();
  });
});

describe('correspondance sur les routes de la fixture', () => {
  it('chemin simple', () => {
    expect(names('/contact')).toEqual([['app_contact', {}, true, false]]);
  });

  it('paramètres extraits, exigence respectée', () => {
    expect(names('/legacy/42')).toEqual([['legacy_page', { page: '42' }, true, false]]);
    expect(names('/legacy/abc')).toEqual([]);
    expect(names('/legacy/feed.xml')).toEqual([['feed_rss', {}, true, false]]);
  });

  it('paramètre facultatif (valeur par défaut)', () => {
    // blog_show (/blog/{slug}) correspond aussi, mais après blog_page : Symfony choisit blog_page.
    expect(names('/blog/page')).toEqual([
      ['blog_page', {}, true, false],
      ['blog_show', { slug: 'page' }, true, false],
    ]);
    expect(names('/blog/page/3')).toEqual([['blog_page', { page: '3' }, true, false]]);
  });

  it('ordre de Symfony : la première route qui correspond gagne', () => {
    // blog_show (/blog/{slug}) est déclarée avant blog_legacy_redirect (/blog/legacy).
    expect(names('/blog/legacy').map(([n]) => n)).toEqual(['blog_show', 'blog_legacy_redirect']);
  });

  it('méthode HTTP : HEAD accepté avec GET, POST refusé par blog_show', () => {
    expect(names('HEAD /about')).toEqual([['app_about', {}, true, false]]);
    expect(names('POST /blog/legacy')).toEqual([
      ['blog_show', { slug: 'legacy' }, false, false],
      ['blog_legacy_redirect', {}, true, false],
    ]);
  });

  it('barre oblique finale : redirection de Symfony', () => {
    expect(names('/blog')).toEqual([['blog_index', {}, true, true]]);
    expect(names('/contact/')).toEqual([['app_contact', {}, true, true]]);
    expect(names('/')).toEqual([['app_home', {}, true, false]]);
  });

  it('URL complète avec requête', () => {
    // blog_show (/blog/{slug}) ne correspond pas : un paramètre ne contient pas de « / ».
    expect(names('https://shop.test/blog/42/edit?draft=1')).toEqual([['blog_app_blog_edit', { id: '42' }, true, false]]);
  });
});
