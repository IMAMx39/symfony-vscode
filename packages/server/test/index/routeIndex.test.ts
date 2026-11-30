import { describe, expect, it } from 'vitest';
import { type RouteInfo, RouteIndex } from '../../src/index/routeIndex';

const route = (name: string, extra: Partial<RouteInfo> = {}): RouteInfo => ({
  name,
  path: `/${name}`,
  methods: [],
  defaults: {},
  requirements: {},
  source: 'attribute',
  ...extra,
});

const decl = { path: '/p/src/C.php', line: 3, character: 4 };
const method = { path: '/p/src/C.php', line: 4, character: 20 };

describe('RouteIndex.merge', () => {
  it('statique seul : complet selon le parsing statique', () => {
    const idx = RouteIndex.merge({ staticRoutes: [route('b'), route('a')], staticComplete: false });
    expect(idx.names()).toEqual(['a', 'b']);
    expect(idx.complete).toBe(false);
    expect(idx.hasConsoleData).toBe(false);
  });

  it('console + statique : données console, localisation statique, routes nouvelles ajoutées', () => {
    const idx = RouteIndex.merge({
      staticRoutes: [
        route('home', { path: '/stale', declaration: decl, controllerLocation: method }),
        route('brand_new'),
      ],
      staticComplete: false,
      console: [route('home', { path: '/', source: 'console', methods: ['GET'] }), route('_wdt', { source: 'console' })],
    });
    expect(idx.complete).toBe(true);
    expect(idx.names()).toEqual(['_wdt', 'brand_new', 'home']);
    expect(idx.get('home')).toMatchObject({ path: '/', methods: ['GET'], source: 'console', declaration: decl, controllerLocation: method });
  });

  it('un fichier modifié après le passage de la console fait foi', () => {
    const idx = RouteIndex.merge({
      staticRoutes: [route('home', { path: '/nouveau', declaration: decl })],
      staticComplete: true,
      console: [route('home', { path: '/ancien', source: 'console' })],
      preferStatic: new Set(['home']),
    });
    expect(idx.get('home')?.path).toBe('/nouveau');
  });

  it('index vide', () => {
    expect(RouteIndex.empty().names()).toEqual([]);
    expect(RouteIndex.empty().complete).toBe(false);
  });
});
