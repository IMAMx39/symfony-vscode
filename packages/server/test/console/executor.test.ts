import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { ConsoleError, buildConsoleCommand, runConsole } from '../../src/console/executor';
import { DEFAULT_SETTINGS, type SymfonySettings } from '../../src/project/settings';
import { fixtureRoot } from '../helpers';

const fakeConsole = fileURLToPath(new URL('./fake-console.cjs', import.meta.url));

/** Réglages « local » où `php bin/console` est remplacé par `node fake-console.cjs`. */
const fakeLocal: SymfonySettings = { ...DEFAULT_SETTINGS, phpPath: process.execPath, consolePath: fakeConsole };

async function expectConsoleError(p: Promise<unknown>): Promise<ConsoleError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ConsoleError);
  return err as ConsoleError;
}

describe('buildConsoleCommand', () => {
  it('local : php bin/console <args> dans la racine du projet', () => {
    expect(buildConsoleCommand(DEFAULT_SETTINGS, fixtureRoot, ['debug:router', '--format=json'])).toEqual({
      command: 'php',
      args: ['bin/console', 'debug:router', '--format=json'],
      cwd: fixtureRoot,
    });
  });

  it('docker : docker compose exec -T <service> php bin/console <args>', () => {
    const settings: SymfonySettings = { ...DEFAULT_SETTINGS, executor: 'docker', dockerService: 'app' };
    expect(buildConsoleCommand(settings, fixtureRoot, ['about'])).toEqual({
      command: 'docker',
      args: ['compose', 'exec', '-T', 'app', 'php', 'bin/console', 'about'],
      cwd: fixtureRoot,
    });
  });

  it('docker : ajoute -w quand dockerWorkdir est renseigné, et ignore phpPath (chemin hôte)', () => {
    const settings: SymfonySettings = {
      ...DEFAULT_SETTINGS,
      executor: 'docker',
      dockerService: 'php',
      dockerWorkdir: '/var/www/html',
      phpPath: 'C:\\php\\php.exe',
    };
    expect(buildConsoleCommand(settings, fixtureRoot, ['about']).args).toEqual([
      'compose', 'exec', '-T', '-w', '/var/www/html', 'php', 'php', 'bin/console', 'about',
    ]);
  });

  it('docker : erreur de configuration si dockerService est vide', () => {
    const settings: SymfonySettings = { ...DEFAULT_SETTINGS, executor: 'docker', dockerService: '' };
    expect(() => buildConsoleCommand(settings, fixtureRoot, ['about'])).toThrow(ConsoleError);
  });
});

describe('runConsole (exécution réelle)', () => {
  it('renvoie stdout, stderr et le code de sortie', async () => {
    const res = await runConsole(fakeLocal, fixtureRoot, ['echo', 'bonjour', 'Symfony']);
    expect(res.stdout).toBe('bonjour Symfony');
    expect(res.exitCode).toBe(0);
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('exécute la commande dans la racine du projet', async () => {
    const res = await runConsole(fakeLocal, fixtureRoot, ['cwd']);
    expect(path.resolve(res.stdout)).toBe(path.resolve(fixtureRoot));
  });

  it('transmet les arguments sans interprétation par un shell', async () => {
    const res = await runConsole(fakeLocal, fixtureRoot, ['echo', 'a;b', '$(x)', '&&', '"q"']);
    expect(res.stdout).toBe('a;b $(x) && "q"');
  });

  it('code de sortie non nul → ConsoleError "exit" avec stderr', async () => {
    const err = await expectConsoleError(runConsole(fakeLocal, fixtureRoot, ['fail', '3', 'Cache', 'absent']));
    expect(err.kind).toBe('exit');
    expect(err.exitCode).toBe(3);
    expect(err.stderr).toBe('Cache absent');
  });

  it('dépassement du délai → ConsoleError "timeout" et processus tué', async () => {
    const started = Date.now();
    const err = await expectConsoleError(runConsole(fakeLocal, fixtureRoot, ['sleep', '10000'], { timeoutMs: 300 }));
    expect(err.kind).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('annulation via AbortSignal → ConsoleError "aborted"', async () => {
    const ctrl = new AbortController();
    const p = runConsole(fakeLocal, fixtureRoot, ['sleep', '10000'], { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 100);
    expect((await expectConsoleError(p)).kind).toBe('aborted');
  });

  it('sortie trop volumineuse → ConsoleError "output-limit"', async () => {
    const err = await expectConsoleError(
      runConsole(fakeLocal, fixtureRoot, ['flood', '200000'], { maxOutputBytes: 1000 }),
    );
    expect(err.kind).toBe('output-limit');
  });

  // Seulement après `npm run fixture:setup` (vendor/ présent) : vraie console Symfony via PHP.
  it.skipIf(!existsSync(path.join(fixtureRoot, 'vendor')))('exécute la vraie console de la fixture', async () => {
    const res = await runConsole(DEFAULT_SETTINGS, fixtureRoot, ['debug:router', '--format=json'], {
      timeoutMs: 30_000,
    });
    // Comme l'extension : tolère les avertissements PHP écrits avant le JSON.
    expect(parseDebugRouterJson(res.stdout).find((r) => r.name === 'app_home')?.path).toBe('/');
  }, 35_000); // premier lancement : le cache de la fixture peut être recompilé

  it('exécutable introuvable → ConsoleError "not-found" qui nomme le réglage', async () => {
    const settings = { ...fakeLocal, phpPath: 'php-qui-n-existe-pas-42' };
    const err = await expectConsoleError(runConsole(settings, fixtureRoot, ['echo']));
    expect(err.kind).toBe('not-found');
    expect(err.message).toContain('symfony.phpPath');
  });
});
