import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ConsoleError } from '../../../src/console/executor';
import { DEFAULT_SETTINGS } from '../../../src/project/settings';
import { loadConsoleRoutes, parseDebugRouterJson } from '../../../src/sources/routing/consoleRoutes';
import { fixtureRoot, serverRoot } from '../../helpers';

const frozen = readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8');
const fakeConsole = fileURLToPath(new URL('../../console/fake-console.cjs', import.meta.url));

describe('parseDebugRouterJson', () => {
  it('convertit la sortie de debug:router --format=json', () => {
    const routes = parseDebugRouterJson(frozen);
    expect(routes).toHaveLength(12);
    const page = routes.find((r) => r.name === 'blog_page');
    expect(page).toEqual({
      name: 'blog_page',
      path: '/blog/page/{page}',
      methods: ['GET'],
      controller: 'App\\Controller\\BlogController::page',
      defaults: { page: 1 },
      requirements: { page: '\\d+' },
      source: 'console',
    });
    expect(routes.find((r) => r.name === 'blog_legacy_redirect')?.methods).toEqual([]); // ANY
    expect(routes.find((r) => r.name === 'feed_rss')?.methods).toEqual(['GET', 'HEAD']);
    expect(routes.find((r) => r.name === 'app_home')?.requirements).toEqual({}); // "NO CUSTOM"
  });

  it('tolère du bruit avant le JSON (avertissements PHP sur stdout)', () => {
    const routes = parseDebugRouterJson(`PHP Deprecated:  something in /app/x.php on line 3\n${frozen}`);
    expect(routes).toHaveLength(12);
  });

  it('lève une erreur explicite si la sortie n’est pas du JSON', () => {
    expect(() => parseDebugRouterJson('Command "debug:router" is not defined.')).toThrow(/debug:router/);
  });
});

describe('loadConsoleRoutes', () => {
  it('exécute debug:router via l’exécuteur configuré', async () => {
    const settings = { ...DEFAULT_SETTINGS, phpPath: process.execPath, consolePath: fakeConsole };
    const routes = await loadConsoleRoutes(settings, fixtureRoot);
    expect(routes.map((r) => r.name)).toContain('app_contact');
  });

  it('propage les erreurs de la console (ConsoleError)', async () => {
    const settings = { ...DEFAULT_SETTINGS, phpPath: 'php-qui-n-existe-pas-42' };
    await expect(loadConsoleRoutes(settings, fixtureRoot)).rejects.toBeInstanceOf(ConsoleError);
  });
});
