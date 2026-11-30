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
}

export const DEFAULT_SETTINGS: Readonly<SymfonySettings> = Object.freeze({
  consolePath: 'bin/console',
  executor: 'local',
  dockerService: 'php',
  dockerWorkdir: '',
  phpPath: 'php',
  containerXmlPath: '',
  runConsoleOnStartup: true,
});

function str(value: unknown, fallback: string, allowEmpty: boolean): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  return v === '' && !allowEmpty ? fallback : v;
}

/** Valide une configuration brute : toute valeur absente ou invalide prend sa valeur par défaut. */
export function normalizeSettings(raw: unknown): SymfonySettings {
  const r: Record<string, unknown> = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SETTINGS;
  return {
    consolePath: str(r['consolePath'], d.consolePath, false),
    executor: r['executor'] === 'docker' ? 'docker' : 'local',
    dockerService: str(r['dockerService'], d.dockerService, false),
    dockerWorkdir: str(r['dockerWorkdir'], d.dockerWorkdir, true),
    phpPath: str(r['phpPath'], d.phpPath, false),
    containerXmlPath: str(r['containerXmlPath'], d.containerXmlPath, true),
    runConsoleOnStartup: typeof r['runConsoleOnStartup'] === 'boolean' ? r['runConsoleOnStartup'] : d.runConsoleOnStartup,
  };
}
