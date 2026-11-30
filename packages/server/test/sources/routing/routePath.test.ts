import { describe, expect, it } from 'vitest';
import { routeParameters } from '../../../src/index/routeIndex';
import { applyPrefix, defaultRouteName, normalizeRoutePath } from '../../../src/sources/routing/routePath';

describe('normalizeRoutePath (Route::extractInlineDefaultsAndRequirements)', () => {
  it('extrait exigences et valeurs par défaut inline', () => {
    expect(normalizeRoutePath('/blog/page/{page<\\d+>?1}')).toEqual({
      path: '/blog/page/{page}',
      requirements: { page: '\\d+' },
      defaults: { page: '1' },
    });
  });

  it('`?` sans valeur = défaut null ; `!` est conservé', () => {
    expect(normalizeRoutePath('/{slug?}/{!id}')).toEqual({
      path: '/{slug}/{!id}',
      requirements: {},
      defaults: { slug: null },
    });
  });

  it('laisse un chemin simple intact', () => {
    expect(normalizeRoutePath('/blog/{slug}')).toEqual({ path: '/blog/{slug}', requirements: {}, defaults: {} });
  });
});

describe('applyPrefix (RouteCollection::addPrefix)', () => {
  it.each([
    ['/blog', '/', true, '/blog/'],
    ['/blog', '/', false, '/blog'],
    ['/blog', '/{slug}', true, '/blog/{slug}'],
    ['/api/', '/x', true, '/api/x'],
    ['api', '/x', true, '/api/x'],
    ['', '/x', true, '/x'],
  ])('%s + %s (trailing_slash_on_root=%s) → %s', (prefix, path, trailing, expected) => {
    expect(applyPrefix(prefix, path, trailing)).toBe(expected);
  });
});

describe('defaultRouteName (AttributeRouteControllerLoader)', () => {
  it.each([
    ['App\\Controller\\BlogController', 'edit', 0, 'app_blog_edit'],
    ['App\\Controller\\BlogController', 'edit', 1, 'app_blog_edit_1'],
    ['App\\Controller\\FooController', 'barAction', 0, 'app_foo_bar'],
    ['App\\Controller\\FooController', 'barAction', 2, 'app_foo_bar_2'],
    ['Acme\\BlogBundle\\Controller\\PostController', 'list', 0, 'acme_blog_post_list'],
    ['App\\Controller\\Admin\\ÉtéController', 'index', 0, 'app_admin_été_index'],
  ])('%s::%s (#%i) → %s', (cls, method, index, expected) => {
    expect(defaultRouteName(cls, method, index)).toBe(expected);
  });
});

describe('routeParameters', () => {
  it('distingue paramètres requis et facultatifs', () => {
    expect(
      routeParameters({
        path: '/blog/{year}/page/{page}.{_format}',
        defaults: { page: 1, _format: 'html' },
        requirements: { year: '\\d{4}' },
      }),
    ).toEqual([
      { name: 'year', required: true, requirement: '\\d{4}' },
      { name: 'page', required: false, default: 1 },
      { name: '_format', required: false, default: 'html' },
    ]);
  });
});
