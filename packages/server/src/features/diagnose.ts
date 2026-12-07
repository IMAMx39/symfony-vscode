// Commande `symfony.diagnose` : rapport Markdown sur ce que l'extension voit de chaque projet
// (racine, versions, réglages, XML du conteneur, chemins Docker, console, index), avec les
// problèmes et les conseils en tête. Indépendant de l'éditeur : le client affiche le texte.

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ConsoleError, type ConsoleErrorKind, buildConsoleCommand, runConsole } from '../console/executor';
import type { ServiceIndex } from '../index/serviceIndex';
import type { SymfonySettings } from '../project/settings';
import { type ProjectStatus, projectLines } from '../project/status';
import { findContainerXml } from '../sources/services/containerXml';

export type ConsoleCheck =
  | { state: 'ok'; command: string; version: string; durationMs: number }
  | { state: 'failed'; command?: string; kind: ConsoleErrorKind; message: string }
  | { state: 'skipped'; reason: 'untrusted' };

export interface DiagnosisInput {
  root: string;
  /** Racine imposée par symfony.projectRoot, ou trouvée automatiquement. */
  detection: 'setting' | 'auto';
  settings: SymfonySettings;
  /** Contrainte de symfony/framework-bundle dans composer.json. */
  frameworkConstraint: string;
  /** Version installée de symfony/framework-bundle (vendor/composer/installed.json). */
  symfonyVersion?: string;
  vendor: boolean;
  container: {
    /** symfony.containerXmlPath renseigné. */
    configured: boolean;
    path?: string;
    mtimeMs?: number;
    /** Paramètre kernel.project_dir du conteneur : le projet tel que PHP le voit. */
    projectDir?: string;
  };
  /** Fichier de config/ (ou composer.lock) modifié le plus récemment. */
  newestConfig?: { path: string; mtimeMs: number };
  console: ConsoleCheck;
  status: ProjectStatus;
  twigComplete: boolean;
  now: number;
}

export type FindingLevel = 'error' | 'warning' | 'info';

export interface Finding {
  level: FindingLevel;
  message: string;
  hint?: string;
}

const LEVEL_ORDER: Record<FindingLevel, number> = { error: 0, warning: 1, info: 2 };
const LEVEL_ICON: Record<FindingLevel, string> = { error: '❌', warning: '⚠️', info: 'ℹ️' };

const CONSOLE_ERROR_TEXT: Record<ConsoleErrorKind, string> = {
  config: 'réglages incomplets',
  'not-found': 'exécutable introuvable',
  spawn: 'lancement impossible',
  exit: 'code de sortie non nul',
  timeout: 'délai dépassé',
  aborted: 'interrompu',
  'output-limit': 'sortie trop volumineuse',
};

/** Marge sur les dates : un XML écrit pendant le même warmup que la config n'est pas « plus ancien ». */
const MTIME_TOLERANCE_MS = 1000;

function normalizeDir(p: string): string {
  const s = p.replaceAll('\\', '/').replace(/\/+$/, '');
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s;
}

function relative(root: string, file: string): string {
  const rel = path.relative(root, file).split(path.sep).join('/');
  return rel === '' || rel.startsWith('..') ? file : rel;
}

/** kernel.project_dir du conteneur, quand il diffère de la racine locale (compilé dans Docker…). */
function containerProjectDir(d: DiagnosisInput): string | undefined {
  const dir = d.container.projectDir;
  return dir && normalizeDir(dir) !== normalizeDir(d.root) ? dir.replace(/\/+$/, '') : undefined;
}

function consoleHint(d: DiagnosisInput, kind: ConsoleErrorKind): string {
  const docker = d.settings.executor === 'docker';
  switch (kind) {
    case 'not-found':
      return docker ? 'Vérifiez que docker est installé et dans le PATH.' : 'Vérifiez symfony.phpPath (chemin de PHP sur cette machine).';
    case 'timeout':
      return docker ? 'Le conteneur est-il démarré ? Lancez docker compose up, puis réessayez.' : 'La console met trop de temps à répondre : lancez la commande ci-dessous dans un terminal.';
    case 'config':
      return 'Complétez les réglages de l’exécuteur (symfony.dockerService…).';
    default:
      return 'Lancez la commande ci-dessous dans un terminal pour voir l’erreur complète.';
  }
}

function twigReason(d: DiagnosisInput): string {
  if (!d.vendor) return 'vendor/ absent : le cœur de Twig vient d’une table embarquée.';
  if (!d.container.path) return 'pas de XML du conteneur : les extensions Twig des bundles sont inconnues.';
  return 'une extension Twig n’a pas pu être lue entièrement (nom dynamique, classe parente illisible).';
}

/** Problèmes détectés, triés par gravité (erreurs, avertissements, informations). */
export function diagnosisFindings(d: DiagnosisInput): Finding[] {
  const out: Finding[] = [];
  const docker = d.settings.executor === 'docker';

  if (!d.vendor) {
    out.push({
      level: 'warning',
      message: 'vendor/ absent',
      hint: 'Lancez composer install : le cœur de Twig, les bundles, les formulaires et les événements sont lus dans vendor/ (sinon : tables embarquées).',
    });
  }

  // XML du conteneur
  if (!d.container.path) {
    if (d.container.configured) {
      out.push({
        level: 'error',
        message: `XML du conteneur introuvable (symfony.containerXmlPath : ${d.settings.containerXmlPath})`,
        hint: 'Vérifiez le chemin, relatif à la racine du projet, ou videz le réglage pour la détection automatique.',
      });
    } else {
      out.push({
        level: 'warning',
        message: 'Aucun XML du conteneur dans var/cache/dev/',
        hint: docker
          ? 'Lancez « Symfony: Refresh index » (cache:warmup dans le conteneur) ; var/ doit être partagé avec l’hôte (volume).'
          : 'Lancez bin/console cache:warmup, ou « Symfony: Refresh index ».',
      });
    }
  } else if (d.newestConfig && d.container.mtimeMs !== undefined && d.newestConfig.mtimeMs > d.container.mtimeMs + MTIME_TOLERANCE_MS) {
    out.push({
      level: 'warning',
      message: `Le XML du conteneur est plus ancien que ${relative(d.root, d.newestConfig.path)}`,
      hint: 'Services et paramètres peut-être périmés : « Symfony: Refresh index » lance cache:warmup (ou rechargez une page de l’application).',
    });
  }

  // Chemins Docker
  const projectDir = containerProjectDir(d);
  if (projectDir) {
    const workdir = d.settings.dockerWorkdir.replace(/\/+$/, '');
    if (!docker) {
      out.push({
        level: 'warning',
        message: `Le conteneur a été compilé dans ${projectDir} (Docker ?), mais symfony.executor vaut « local »`,
        hint: `Réglez symfony.executor = docker, symfony.dockerService (service PHP de compose.yaml) et symfony.dockerWorkdir = ${projectDir}.`,
      });
    } else if (workdir === '') {
      out.push({
        level: 'info',
        message: `symfony.dockerWorkdir est vide ; le conteneur voit le projet dans ${projectDir}`,
        hint: `Réglez symfony.dockerWorkdir = ${projectDir} : chemins du conteneur convertis sans les deviner, console lancée dans ce dossier.`,
      });
    } else if (workdir !== projectDir) {
      out.push({
        level: 'warning',
        message: `symfony.dockerWorkdir (${workdir}) diffère du dossier du projet dans le conteneur (${projectDir})`,
        hint: `Réglez symfony.dockerWorkdir = ${projectDir}.`,
      });
    }
  }

  // Console
  if (d.console.state === 'skipped') {
    out.push({
      level: 'info',
      message: 'Dossier non approuvé : bin/console n’est pas exécuté',
      hint: 'Approuvez le dossier (Workspace Trust) pour les routes exactes (debug:router) et cache:warmup.',
    });
  } else if (d.console.state === 'failed') {
    out.push({
      level: 'error',
      message: `bin/console a échoué (${CONSOLE_ERROR_TEXT[d.console.kind]}) : ${d.console.message.split('\n')[0]}`,
      hint: consoleHint(d, d.console.kind),
    });
  }

  // Index et diagnostics qui en dépendent
  if (d.status.routeSource === 'static' && !d.status.routesComplete) {
    out.push({
      level: 'warning',
      message: 'Routes incomplètes (analyse statique)',
      hint: 'Le diagnostic « route inconnue » est désactivé ; la console (debug:router) donne l’index complet.',
    });
  }
  if (!d.twigComplete) {
    out.push({ level: 'info', message: 'Index Twig incomplet : filtres, fonctions et tests inconnus non signalés', hint: twigReason(d) });
  }
  if (d.status.configSource === 'builtin') {
    out.push({
      level: 'info',
      message: 'Clés de configuration : table embarquée, options inconnues non signalées',
      hint: 'config/reference.php (Symfony 7.4+) ou la console donnent les options exactes du projet.',
    });
  }
  return out.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

function age(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `il y a ${hours} h` : `il y a ${Math.floor(hours / 24)} j`;
}

const code = (v: string) => (v === '' ? '(vide)' : `\`${v}\``);

function projectSection(d: DiagnosisInput): string[] {
  const lines = [`## ${d.root}`, '', d.detection === 'setting' ? 'Racine imposée par `symfony.projectRoot`.' : 'Racine détectée automatiquement.', ''];

  lines.push('### Problèmes', '');
  const findings = diagnosisFindings(d);
  if (findings.length === 0) lines.push('✅ Aucun problème détecté.');
  for (const f of findings) lines.push(`- ${LEVEL_ICON[f.level]} **${f.message}**${f.hint ? ` — ${f.hint}` : ''}`);

  lines.push('', '### Projet', '', '| | |', '| --- | --- |');
  lines.push(`| symfony/framework-bundle | ${d.frameworkConstraint}${d.symfonyVersion ? ` (installé : ${d.symfonyVersion})` : ''} |`);
  lines.push(`| vendor/ | ${d.vendor ? 'présent' : 'absent'} |`);

  const s = d.settings;
  lines.push('', '### Réglages', '', '| Réglage | Valeur |', '| --- | --- |');
  const settings: Array<[string, string]> = [
    ['symfony.projectRoot', s.projectRoot],
    ['symfony.executor', s.executor],
    ['symfony.phpPath', s.phpPath],
    ['symfony.consolePath', s.consolePath],
    ['symfony.dockerService', s.dockerService],
    ['symfony.dockerWorkdir', s.dockerWorkdir],
    ['symfony.containerXmlPath', s.containerXmlPath],
    ['symfony.runConsoleOnStartup', String(s.runConsoleOnStartup)],
  ];
  for (const [name, value] of settings) lines.push(`| \`${name}\` | ${code(value)} |`);

  lines.push('', '### Conteneur compilé', '');
  if (d.container.path) {
    const when = d.container.mtimeMs !== undefined ? ` (${age(d.now - d.container.mtimeMs)})` : '';
    lines.push(`- XML : \`${relative(d.root, d.container.path)}\`${when}`);
    if (d.container.projectDir) lines.push(`- \`kernel.project_dir\` : \`${d.container.projectDir}\``);
  } else {
    lines.push('- XML : introuvable');
  }
  if (d.newestConfig) lines.push(`- Configuration modifiée en dernier : \`${relative(d.root, d.newestConfig.path)}\` (${age(d.now - d.newestConfig.mtimeMs)})`);

  lines.push('', '### Console', '');
  const c = d.console;
  if (c.state === 'skipped') lines.push('- Non exécutée : dossier non approuvé.');
  else {
    if (c.command) lines.push(`- Commande : \`${c.command}\``);
    lines.push(c.state === 'ok' ? `- Résultat : ${c.version} en ${c.durationMs} ms` : `- Erreur (${CONSOLE_ERROR_TEXT[c.kind]}) : ${c.message}`);
  }

  lines.push('', '### Index', '');
  for (const line of projectLines(d.status).slice(1)) lines.push(`- ${line.trim()}`);
  return lines;
}

/** Rapport complet ; `folders` : dossiers du workspace parcourus. */
export function formatDiagnosis(report: { folders: readonly string[]; projects: readonly DiagnosisInput[] }): string {
  const lines = ['# Diagnostic Compass for Symfony', ''];
  if (report.projects.length === 0) {
    lines.push('Aucun projet Symfony détecté (composer.json qui requiert `symfony/framework-bundle`).', '', 'Dossiers parcourus (et leurs sous-dossiers sur deux niveaux) :');
    for (const f of report.folders) lines.push(`- \`${f}\``);
    lines.push('', 'Projet plus profond ou ailleurs : indiquez sa racine dans le réglage `symfony.projectRoot`.');
    return lines.join('\n');
  }
  for (const p of report.projects) lines.push(...projectSection(p), '');
  return lines.join('\n').trimEnd() + '\n';
}

// ---------------------------------------------------------------------------------------------
// Collecte (entrées-sorties)

const CONSOLE_TIMEOUT_MS = 20_000;
const CONFIG_EXTENSIONS = /\.(ya?ml|php|xml)$/;

async function mtime(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).mtimeMs;
  } catch {
    return undefined;
  }
}

async function installedSymfonyVersion(root: string): Promise<string | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(root, 'vendor/composer/installed.json'), 'utf8'));
    // Composer 2 : { packages: [...] } ; Composer 1 : [...]
    const packages = Array.isArray(raw) ? raw : (raw as { packages?: unknown }).packages;
    if (!Array.isArray(packages)) return undefined;
    const bundle = packages.find((p): p is { version: string } => (p as { name?: unknown })?.name === 'symfony/framework-bundle');
    return typeof bundle?.version === 'string' ? bundle.version : undefined;
  } catch {
    return undefined;
  }
}

async function newestConfigFile(root: string): Promise<{ path: string; mtimeMs: number } | undefined> {
  const candidates: string[] = [path.join(root, 'composer.lock')];
  try {
    for (const rel of await readdir(path.join(root, 'config'), { recursive: true })) {
      if (CONFIG_EXTENSIONS.test(rel)) candidates.push(path.join(root, 'config', rel));
    }
  } catch {
    // pas de config/
  }
  let newest: { path: string; mtimeMs: number } | undefined;
  for (const file of candidates) {
    const m = await mtime(file);
    if (m !== undefined && (!newest || m > newest.mtimeMs)) newest = { path: file, mtimeMs: m };
  }
  return newest;
}

async function checkConsole(settings: SymfonySettings, root: string, trusted: boolean): Promise<ConsoleCheck> {
  if (!trusted) return { state: 'skipped', reason: 'untrusted' };
  const args = ['--version', '--no-ansi'];
  let command: string | undefined;
  try {
    const cmd = buildConsoleCommand(settings, root, args);
    command = [cmd.command, ...cmd.args].join(' ');
    const result = await runConsole(settings, root, args, { timeoutMs: CONSOLE_TIMEOUT_MS });
    const first = result.stdout.trim().split('\n')[0] ?? '';
    return { state: 'ok', command, version: first.replace(/\s+#.*$/, '').trim(), durationMs: result.durationMs };
  } catch (err) {
    const kind: ConsoleErrorKind = err instanceof ConsoleError ? err.kind : 'spawn';
    const message = err instanceof Error ? err.message : String(err);
    return { state: 'failed', kind, message, ...(command ? { command } : {}) };
  }
}

export interface CollectOptions {
  root: string;
  detection: DiagnosisInput['detection'];
  settings: SymfonySettings;
  frameworkConstraint: string;
  services: ServiceIndex;
  status: ProjectStatus;
  twigComplete: boolean;
  /** Dossier approuvé : la console peut être lancée. */
  trusted: boolean;
  now?: number;
}

export async function collectDiagnosis(o: CollectOptions): Promise<DiagnosisInput> {
  const [xml, symfonyVersion, vendorMtime, newestConfig, consoleCheck] = await Promise.all([
    findContainerXml(o.root, o.settings),
    installedSymfonyVersion(o.root),
    mtime(path.join(o.root, 'vendor/autoload.php')),
    newestConfigFile(o.root),
    checkConsole(o.settings, o.root, o.trusted),
  ]);
  const projectDirParam = o.services.getParameter('kernel.project_dir');
  const projectDir = projectDirParam?.source === 'container' && typeof projectDirParam.value === 'string' ? projectDirParam.value : undefined;
  const xmlMtime = xml ? await mtime(xml) : undefined;
  return {
    root: o.root,
    detection: o.detection,
    settings: o.settings,
    frameworkConstraint: o.frameworkConstraint,
    ...(symfonyVersion ? { symfonyVersion } : {}),
    vendor: vendorMtime !== undefined,
    container: {
      configured: o.settings.containerXmlPath !== '',
      ...(xml ? { path: xml } : {}),
      ...(xmlMtime !== undefined ? { mtimeMs: xmlMtime } : {}),
      ...(projectDir ? { projectDir } : {}),
    },
    ...(newestConfig ? { newestConfig } : {}),
    console: consoleCheck,
    status: o.status,
    twigComplete: o.twigComplete,
    now: o.now ?? Date.now(),
  };
}
