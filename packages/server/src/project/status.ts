// État des index, envoyé au client (notification `symfony/status`) et résumé en texte pour la
// commande `symfony.status`. Indépendant de l'éditeur : VS Code l'affiche dans la barre d'état.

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

const CONSOLE_TEXT: Record<ConsoleState, string> = {
  ok: 'OK',
  failed: 'échec',
  'not-run': 'pas encore exécuté',
  untrusted: 'non exécuté (dossier non approuvé)',
  disabled: 'désactivé (symfony.runConsoleOnStartup)',
};

const CONFIG_SOURCE_TEXT: Record<ProjectStatus['configSource'], string> = {
  reference: 'config/reference.php',
  console: 'config:dump-reference',
  builtin: 'table embarquée, sans diagnostic : Symfony 7.4+ ou console nécessaires',
};

export function projectLines(p: ProjectStatus): string[] {
  const routes =
    p.routeSource === 'debug:router' ? 'debug:router' : `analyse statique${p.routesComplete ? '' : ', incomplète'}`;
  const services = p.containerXml ? 'XML du conteneur + config' : 'config seule, sans XML du conteneur : lancer cache:warmup';
  const consoleText = CONSOLE_TEXT[p.console.state] + (p.console.message ? ` — ${p.console.message}` : '');
  return [
    `${p.root}${p.indexing ? ' (indexation en cours)' : ''}`,
    `  ${p.routes} routes (${routes})`,
    `  ${p.templates} templates`,
    `  ${p.services} services, ${p.parameters} paramètres (${services})`,
    `  ${p.translations} clés de traduction (locale par défaut : ${p.defaultLocale})`,
    `  ${p.entities} entités Doctrine`,
    `  ${p.usages} usages (références inverses)`,
    `  ${p.deprecations} dépréciation(s) à la compilation du conteneur`,
    `  ${p.configExtensions} extensions configurables (${CONFIG_SOURCE_TEXT[p.configSource]})`,
    `  bin/console : ${consoleText}`,
  ];
}

export function formatStatus(status: StatusNotification): string {
  const lines: string[] = [];
  if (status.indexing) lines.push('Indexation en cours…', '');
  if (status.projects.length === 0) lines.push('Aucun projet Symfony détecté.');
  for (const p of status.projects) lines.push(...projectLines(p), '');
  lines.push(`Mémoire du serveur : ${status.heapMb} Mo`);
  return lines.join('\n');
}
