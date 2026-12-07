/** Réglages `symfony.*` envoyés par le client (VS Code, Zed…). */
export type ExecutorKind = 'local' | 'docker';

export interface SymfonySettings {
  /** Chemin de la console, relatif à la racine du projet (ou au workdir du conteneur). */
  consolePath: string;
  executor: ExecutorKind;
  /** Service docker compose qui exécute PHP. */
  dockerService: string;
  /** Racine du projet dans le conteneur (`-w` de docker compose exec). Vide = workdir par défaut. */
  dockerWorkdir: string;
  /** Binaire PHP local (ignoré avec l'exécuteur docker). */
  phpPath: string;
  /** XML du conteneur compilé. Vide = auto-détection dans var/cache/dev/. */
  containerXmlPath: string;
  /** Lancer bin/console (debug:router…) au démarrage, si le dossier est approuvé. */
  runConsoleOnStartup: boolean;
  /** Racine du projet Symfony, relative au dossier du workspace. Vide = détection automatique. */
  projectRoot: string;
  /** Familles de diagnostics publiées. */
  diagnostics: DiagnosticSettings;
  /** CodeLens : routes au-dessus des actions de contrôleur, usages en tête des templates. */
  codeLens: boolean;
  /** CodeLens « qui peut accéder » (pare-feu, access_control, #[IsGranted]) au-dessus des actions. */
  accessCodeLens: boolean;
  /** Inlay hints après les noms reconnus. */
  inlayHints: InlayHintSettings;
}

export interface InlayHintSettings {
  /** Traduction (locale par défaut) après `'clé'|trans`, `->trans('clé')`. */
  translations: boolean;
  /** Chemin après `path('nom')`, `generateUrl('nom')`… */
  routes: boolean;
}

export interface DiagnosticSettings {
  templates: boolean;
  /** Routes inconnues et paramètres requis manquants. */
  routes: boolean;
  translations: boolean;
  /** Services et paramètres inconnus dans le YAML de config/. */
  services: boolean;
  /** Champs d'entité inconnus (findBy, DQL du QueryBuilder). */
  doctrine: boolean;
  /** Dépréciations de la compilation du conteneur (var/cache/dev/*Deprecations.log). */
  deprecations: boolean;
  /** Option de configuration inconnue (config/packages/), avec une source fiable seulement. */
  config: boolean;
  /** Filtre, fonction ou test Twig inconnu (index Twig complet seulement). */
  twig: boolean;
}

export const DEFAULT_SETTINGS: Readonly<SymfonySettings> = Object.freeze({
  consolePath: 'bin/console',
  executor: 'local',
  dockerService: 'php',
  dockerWorkdir: '',
  phpPath: 'php',
  containerXmlPath: '',
  runConsoleOnStartup: true,
  projectRoot: '',
  diagnostics: Object.freeze({ templates: true, routes: true, translations: true, services: true, doctrine: true, deprecations: true, config: true, twig: true }),
  codeLens: true,
  accessCodeLens: true,
  inlayHints: Object.freeze({ translations: true, routes: false }),
});

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function str(value: unknown, fallback: string, allowEmpty: boolean): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  return v === '' && !allowEmpty ? fallback : v;
}

/** Valide une configuration brute : toute valeur absente ou invalide prend sa valeur par défaut. */
export function normalizeSettings(raw: unknown): SymfonySettings {
  const r: Record<string, unknown> = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SETTINGS;
  const hints: Record<string, unknown> =
    typeof r['inlayHints'] === 'object' && r['inlayHints'] !== null ? (r['inlayHints'] as Record<string, unknown>) : {};
  const diag: Record<string, unknown> =
    typeof r['diagnostics'] === 'object' && r['diagnostics'] !== null ? (r['diagnostics'] as Record<string, unknown>) : {};
  return {
    consolePath: str(r['consolePath'], d.consolePath, false),
    executor: r['executor'] === 'docker' ? 'docker' : 'local',
    dockerService: str(r['dockerService'], d.dockerService, false),
    dockerWorkdir: str(r['dockerWorkdir'], d.dockerWorkdir, true),
    phpPath: str(r['phpPath'], d.phpPath, false),
    containerXmlPath: str(r['containerXmlPath'], d.containerXmlPath, true),
    runConsoleOnStartup: bool(r['runConsoleOnStartup'], d.runConsoleOnStartup),
    projectRoot: str(r['projectRoot'], d.projectRoot, true),
    diagnostics: {
      templates: bool(diag['templates'], d.diagnostics.templates),
      routes: bool(diag['routes'], d.diagnostics.routes),
      translations: bool(diag['translations'], d.diagnostics.translations),
      services: bool(diag['services'], d.diagnostics.services),
      doctrine: bool(diag['doctrine'], d.diagnostics.doctrine),
      deprecations: bool(diag['deprecations'], d.diagnostics.deprecations),
      config: bool(diag['config'], d.diagnostics.config),
      twig: bool(diag['twig'], d.diagnostics.twig),
    },
    codeLens: bool(r['codeLens'], d.codeLens),
    accessCodeLens: bool(r['accessCodeLens'], d.accessCodeLens),
    inlayHints: {
      translations: bool(hints['translations'], d.inlayHints.translations),
      routes: bool(hints['routes'], d.inlayHints.routes),
    },
  };
}
