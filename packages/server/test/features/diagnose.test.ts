// Jalon 18 : commande « Diagnose configuration » (rapport par projet, problèmes et conseils).

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type DiagnosisInput, collectDiagnosis, diagnosisFindings, formatDiagnosis } from '../../src/features/diagnose';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { DEFAULT_SETTINGS, type SymfonySettings } from '../../src/project/settings';
import type { ProjectStatus } from '../../src/project/status';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { fixtureRoot, serverRoot } from '../helpers';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 7, 12);

const status: ProjectStatus = {
  root: '/srv/app',
  indexing: false,
  templates: 12,
  routes: 8,
  routeSource: 'debug:router',
  routesComplete: true,
  services: 300,
  parameters: 40,
  containerXml: true,
  translations: 20,
  defaultLocale: 'fr',
  entities: 3,
  usages: 50,
  deprecations: 0,
  configExtensions: 6,
  configSource: 'reference',
  console: { state: 'ok' },
};

/** Projet local en bon état ; chaque test change ce qu'il vérifie. */
function input(over: Partial<DiagnosisInput> = {}, settings: Partial<SymfonySettings> = {}): DiagnosisInput {
  return {
    root: '/srv/app',
    detection: 'auto',
    settings: { ...DEFAULT_SETTINGS, ...settings },
    frameworkConstraint: '7.4.*',
    symfonyVersion: 'v7.4.1',
    vendor: true,
    container: { configured: false, path: '/srv/app/var/cache/dev/App_KernelDevDebugContainer.xml', mtimeMs: NOW - 2 * HOUR, projectDir: '/srv/app' },
    newestConfig: { path: '/srv/app/config/services.yaml', mtimeMs: NOW - 3 * HOUR },
    console: { state: 'ok', command: 'php bin/console --version --no-ansi', version: 'Symfony 7.4.1 (env: dev, debug: true)', durationMs: 850 },
    status,
    twigComplete: true,
    now: NOW,
    ...over,
  };
}

const messages = (d: DiagnosisInput) => diagnosisFindings(d).map((f) => `${f.level}: ${f.message}`);

describe('diagnostic de la configuration : problèmes détectés', () => {
  it('projet sain : aucun problème', () => {
    expect(diagnosisFindings(input())).toEqual([]);
  });

  it('vendor/ absent, XML du conteneur absent ou introuvable', () => {
    expect(messages(input({ vendor: false }))).toContain('warning: vendor/ absent');
    expect(messages(input({ container: { configured: false } }))).toContain('warning: Aucun XML du conteneur dans var/cache/dev/');
    expect(messages(input({ container: { configured: true } }, { containerXmlPath: 'x.xml' }))).toContain(
      'error: XML du conteneur introuvable (symfony.containerXmlPath : x.xml)',
    );
  });

  it('XML du conteneur plus ancien que la configuration', () => {
    const stale = input({ newestConfig: { path: '/srv/app/config/packages/twig.yaml', mtimeMs: NOW - HOUR } });
    expect(messages(stale)).toEqual(['warning: Le XML du conteneur est plus ancien que config/packages/twig.yaml']);
    expect(diagnosisFindings(stale)[0]?.hint).toContain('Symfony: Refresh index');
  });

  it('Docker : conteneur compilé dans /app, exécuteur ou dockerWorkdir à régler', () => {
    const container = { configured: false, path: '/srv/app/var/cache/dev/A.xml', mtimeMs: NOW - HOUR, projectDir: '/app' };
    const local = diagnosisFindings(input({ container }));
    expect(local.map((f) => f.message)).toEqual(['Le conteneur a été compilé dans /app (Docker ?), mais symfony.executor vaut « local »']);
    expect(local[0]?.hint).toContain('symfony.dockerWorkdir = /app');
    expect(messages(input({ container }, { executor: 'docker', dockerService: 'php' }))).toEqual([
      'info: symfony.dockerWorkdir est vide ; le conteneur voit le projet dans /app',
    ]);
    expect(messages(input({ container }, { executor: 'docker', dockerService: 'php', dockerWorkdir: '/var/www' }))).toEqual([
      'warning: symfony.dockerWorkdir (/var/www) diffère du dossier du projet dans le conteneur (/app)',
    ]);
    expect(diagnosisFindings(input({ container }, { executor: 'docker', dockerService: 'php', dockerWorkdir: '/app/' }))).toEqual([]);
  });

  it('console : dossier non approuvé, échec (avec conseil selon l’erreur)', () => {
    expect(messages(input({ console: { state: 'skipped', reason: 'untrusted' } }))).toEqual(['info: Dossier non approuvé : bin/console n’est pas exécuté']);
    const failed = diagnosisFindings(
      input({ console: { state: 'failed', kind: 'timeout', command: 'docker compose exec -T php php bin/console --version', message: 'Délai dépassé (20 s)' } }, { executor: 'docker' }),
    );
    expect(failed.map((f) => `${f.level}: ${f.message}`)).toEqual(['error: bin/console a échoué (délai dépassé) : Délai dépassé (20 s)']);
    expect(failed[0]?.hint).toContain('docker compose up');
  });

  it('index : routes incomplètes, Twig incomplet, clés de configuration sans source fiable', () => {
    const d = input({
      status: { ...status, routeSource: 'static', routesComplete: false, configSource: 'builtin' },
      twigComplete: false,
    });
    expect(messages(d)).toEqual([
      'warning: Routes incomplètes (analyse statique)',
      'info: Index Twig incomplet : filtres, fonctions et tests inconnus non signalés',
      'info: Clés de configuration : table embarquée, options inconnues non signalées',
    ]);
  });

  it('les problèmes sont triés : erreurs, avertissements, informations', () => {
    const levels = diagnosisFindings(
      input({ vendor: false, console: { state: 'skipped', reason: 'untrusted' }, container: { configured: true } }, { containerXmlPath: 'x.xml' }),
    ).map((f) => f.level);
    expect(levels).toEqual(['error', 'warning', 'info']);
  });
});

describe('rapport Markdown', () => {
  it('problèmes en tête, puis versions, réglages, conteneur, console et index', () => {
    const text = formatDiagnosis({ folders: ['/srv'], projects: [input({ vendor: false })] });
    expect(text).toContain('# Diagnostic Compass for Symfony');
    expect(text).toContain('## /srv/app');
    expect(text).toContain('⚠️ **vendor/ absent**');
    expect(text).toContain('| symfony/framework-bundle | 7.4.* (installé : v7.4.1) |');
    expect(text).toContain('| `symfony.executor` | `local` |');
    expect(text).toContain('il y a 2 h');
    expect(text).toContain('`php bin/console --version --no-ansi`');
    expect(text).toContain('Symfony 7.4.1 (env: dev, debug: true) en 850 ms');
    expect(text).toContain('8 routes (debug:router)');
    expect(text.indexOf('vendor/ absent')).toBeLessThan(text.indexOf('| symfony/framework-bundle |'));
    expect(formatDiagnosis({ folders: ['/srv'], projects: [input()] })).toContain('✅ Aucun problème détecté.');
  });

  it('aucun projet : dossiers parcourus et conseil symfony.projectRoot', () => {
    const text = formatDiagnosis({ folders: ['/home/me/site'], projects: [] });
    expect(text).toContain('Aucun projet Symfony détecté');
    expect(text).toContain('`/home/me/site`');
    expect(text).toContain('symfony.projectRoot');
  });
});

describe('collecte sur la fixture', () => {
  const fakeConsole: Partial<SymfonySettings> = {
    executor: 'local',
    phpPath: process.execPath,
    consolePath: path.join(serverRoot, 'test/console/fake-console.cjs'),
  };
  async function services(): Promise<ServiceIndex> {
    return ServiceIndex.merge({
      container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
      staticData: await loadStaticServices(fixtureRoot),
    });
  }

  it('console exécutée, XML désigné par le réglage, kernel.project_dir du conteneur', async () => {
    const settings = { ...DEFAULT_SETTINGS, ...fakeConsole, containerXmlPath: path.join(serverRoot, 'test/data/container.xml') };
    const d = await collectDiagnosis({
      root: fixtureRoot,
      detection: 'auto',
      settings,
      frameworkConstraint: '7.4.*',
      services: await services(),
      status: { ...status, root: fixtureRoot },
      twigComplete: true,
      trusted: true,
    });
    expect(d.console).toMatchObject({ state: 'ok', version: 'Symfony 7.4.0 (env: dev, debug: true)' });
    expect(d.container).toMatchObject({ configured: true, path: path.join(serverRoot, 'test/data/container.xml'), projectDir: '/app' });
    expect(d.newestConfig?.path.startsWith(path.join(fixtureRoot, 'config'))).toBe(true);
    expect(d.vendor === (d.symfonyVersion !== undefined)).toBe(true);
  });

  it('dossier non approuvé : la console n’est pas lancée ; échec de lancement rapporté', async () => {
    const base = { root: fixtureRoot, detection: 'auto' as const, frameworkConstraint: '7.4.*', services: ServiceIndex.empty(), status, twigComplete: false };
    expect((await collectDiagnosis({ ...base, settings: { ...DEFAULT_SETTINGS, ...fakeConsole }, trusted: false })).console).toEqual({
      state: 'skipped',
      reason: 'untrusted',
    });
    const missing = await collectDiagnosis({ ...base, settings: { ...DEFAULT_SETTINGS, phpPath: 'php-qui-n-existe-pas-42' }, trusted: true });
    expect(missing.console).toMatchObject({ state: 'failed', kind: 'not-found' });
  });
});
