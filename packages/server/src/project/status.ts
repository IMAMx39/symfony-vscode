// État des index, envoyé au client (notification `symfony/status`) et résumé en texte pour la
// commande `symfony.status`. Indépendant de l'éditeur : VS Code l'affiche dans la barre d'état.

import { t } from '../i18n';
export type ConsoleState = 'ok' | 'failed' | 'not-run' | 'untrusted' | 'disabled';

export interface ProjectStatus {
  root: string;
  /** Une indexation est en cours pour ce projet. */
  indexing: boolean;
  templates: number;
  routes: number;
  routeSource: 'debug:router' | 'static';
  routesComplete: boolean;
  services: number;
  parameters: number;
  containerXml: boolean;
  translations: number;
  defaultLocale: string;
  entities: number;
  /** Usages indexés (templates, routes, traductions, services, paramètres). */
  usages: number;
  /** Dépréciations de la dernière compilation du conteneur. */
  deprecations: number;
  /** Extensions dont les options de configuration sont connues, et leur source. */
  configExtensions: number;
  configSource: 'reference' | 'console' | 'builtin';
  console: { state: ConsoleState; message?: string };
}

export interface StatusNotification {
  indexing: boolean;
  projects: ProjectStatus[];
  /** Mémoire JS utilisée par le serveur. */
  heapMb: number;
}

const CONSOLE_TEXT: Record<ConsoleState, () => string> = {
  ok: () => 'OK',
  failed: () => t('failed'),
  'not-run': () => t('not run yet'),
  untrusted: () => t('not run (untrusted folder)'),
  disabled: () => t('disabled (symfony.runConsoleOnStartup)'),
};

const CONFIG_SOURCE_TEXT: Record<ProjectStatus['configSource'], () => string> = {
  reference: () => 'config/reference.php',
  console: () => 'config:dump-reference',
  builtin: () => t('built-in table, no diagnostics: requires Symfony 7.4+ or the console'),
};

export function projectLines(p: ProjectStatus): string[] {
  const routes =
    p.routeSource === 'debug:router' ? 'debug:router' : p.routesComplete ? t('static analysis') : t('static analysis, incomplete');
  const services = p.containerXml ? t('container XML + config') : t('config only, no container XML: run cache:warmup');
  const consoleText = CONSOLE_TEXT[p.console.state]() + (p.console.message ? ` — ${p.console.message}` : '');
  return [
    `${p.root}${p.indexing ? ` (${t('indexing')})` : ''}`,
    `  ${p.routes} routes (${routes})`,
    `  ${p.templates} templates`,
    `  ${t('{0} services, {1} parameters ({2})', p.services, p.parameters, services)}`,
    `  ${t('{0} translation keys (default locale: {1})', p.translations, p.defaultLocale)}`,
    `  ${t('{0} Doctrine entities', p.entities)}`,
    `  ${t('{0} usages (reverse references)', p.usages)}`,
    `  ${t('{0} deprecation(s) from the container compilation', p.deprecations)}`,
    `  ${t('{0} configurable extensions ({1})', p.configExtensions, CONFIG_SOURCE_TEXT[p.configSource]())}`,
    `  ${t('bin/console: {0}', consoleText)}`,
  ];
}

export function formatStatus(status: StatusNotification): string {
  const lines: string[] = [];
  if (status.indexing) lines.push(t('Indexing…'), '');
  if (status.projects.length === 0) lines.push(t('No Symfony project detected.'));
  for (const p of status.projects) lines.push(...projectLines(p), '');
  lines.push(t('Server memory: {0} MB', status.heapMb));
  return lines.join('\n');
}
