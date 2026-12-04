import { describe, expect, it } from 'vitest';
import { type ProjectStatus, formatStatus } from '../../src/project/status';

const base: ProjectStatus = {
  root: '/app',
  indexing: false,
  templates: 25,
  routes: 12,
  routeSource: 'debug:router',
  routesComplete: true,
  services: 340,
  parameters: 80,
  containerXml: true,
  translations: 10,
  defaultLocale: 'fr',
  entities: 2,
  usages: 57,
  deprecations: 0,
  configExtensions: 6,
  configSource: 'reference',
  console: { state: 'ok' },
};

describe('formatStatus', () => {
  it('résume chaque index du projet', () => {
    const text = formatStatus({ indexing: false, heapMb: 42, projects: [base] });
    expect(text).toContain('/app');
    expect(text).toContain('12 routes (debug:router)');
    expect(text).toContain('25 templates');
    expect(text).toContain('340 services, 80 paramètres (XML du conteneur + config)');
    expect(text).toContain('10 clés de traduction (locale par défaut : fr)');
    expect(text).toContain('2 entités Doctrine');
    expect(text).toContain('57 usages (références inverses)');
    expect(text).toContain('6 extensions configurables (config/reference.php)');
    expect(text).toContain('bin/console : OK');
    expect(text).toContain('Mémoire du serveur : 42 Mo');
  });

  it('analyse statique, console en échec, indexation en cours', () => {
    const text = formatStatus({
      indexing: true,
      heapMb: 10,
      projects: [
        {
          ...base,
          indexing: true,
          routeSource: 'static',
          routesComplete: false,
          containerXml: false,
          console: { state: 'failed', message: 'service "php" is not running' },
        },
      ],
    });
    expect(text).toContain('Indexation en cours');
    expect(text).toContain('12 routes (analyse statique, incomplète)');
    expect(text).toContain('(config seule, sans XML du conteneur : lancer cache:warmup)');
    expect(text).toContain('bin/console : échec — service "php" is not running');
  });

  it('aucun projet', () => {
    expect(formatStatus({ indexing: false, heapMb: 5, projects: [] })).toContain('Aucun projet Symfony détecté');
  });

  it('états de la console', () => {
    const line = (state: ProjectStatus['console']['state']) =>
      formatStatus({ indexing: false, heapMb: 1, projects: [{ ...base, console: { state } }] });
    expect(line('untrusted')).toContain('bin/console : non exécuté (dossier non approuvé)');
    expect(line('disabled')).toContain('bin/console : désactivé (symfony.runConsoleOnStartup)');
    expect(line('not-run')).toContain('bin/console : pas encore exécuté');
  });
});
