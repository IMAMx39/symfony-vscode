// Commande `symfony.diagnose` : rapport Markdown sur ce que l'extension voit de chaque projet
// (racine, versions, réglages, XML du conteneur, chemins Docker, console, index), avec les
// problèmes et les conseils en tête. Indépendant de l'éditeur : le client affiche le texte.

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { t } from '../i18n';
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

const CONSOLE_ERROR_TEXT: Record<ConsoleErrorKind, () => string> = {
  config: () => t('incomplete settings'),
  'not-found': () => t('executable not found'),
  spawn: () => t('could not start'),
  exit: () => t('non-zero exit code'),
  timeout: () => t('timed out'),
  aborted: () => t('aborted'),
  'output-limit': () => t('output too large'),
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
      return docker ? t('Check that docker is installed and in the PATH.') : t('Check symfony.phpPath (path to PHP on this machine).');
    case 'timeout':
      return docker ? t('Is the container running? Run docker compose up, then try again.') : t('The console takes too long to answer: run the command below in a terminal.');
    case 'config':
      return t('Complete the executor settings (symfony.dockerService…).');
    default:
      return t('Run the command below in a terminal to see the full error.');
  }
}

function twigReason(d: DiagnosisInput): string {
  if (!d.vendor) return t('no vendor/: the Twig core comes from a built-in table.');
  if (!d.container.path) return t('no container XML: the Twig extensions of the bundles are unknown.');
  return t('a Twig extension could not be fully read (dynamic name, unreadable parent class).');
}

/** Problèmes détectés, triés par gravité (erreurs, avertissements, informations). */
export function diagnosisFindings(d: DiagnosisInput): Finding[] {
  const out: Finding[] = [];
  const docker = d.settings.executor === 'docker';

  if (!d.vendor) {
    out.push({
      level: 'warning',
      message: t('vendor/ is missing'),
      hint: t('Run composer install: the Twig core, bundles, forms and events are read from vendor/ (built-in tables otherwise).'),
    });
  }

  // XML du conteneur
  if (!d.container.path) {
    if (d.container.configured) {
      out.push({
        level: 'error',
        message: t('Container XML not found (symfony.containerXmlPath: {0})', d.settings.containerXmlPath),
        hint: t('Check the path, relative to the project root, or clear the setting for automatic detection.'),
      });
    } else {
      out.push({
        level: 'warning',
        message: t('No container XML in var/cache/dev/'),
        hint: docker
          ? t('Run "Symfony: Refresh index" (cache:warmup in the container); var/ must be shared with the host (volume).')
          : t('Run bin/console cache:warmup, or "Symfony: Refresh index".'),
      });
    }
  } else if (d.newestConfig && d.container.mtimeMs !== undefined && d.newestConfig.mtimeMs > d.container.mtimeMs + MTIME_TOLERANCE_MS) {
    out.push({
      level: 'warning',
      message: t('The container XML is older than {0}', relative(d.root, d.newestConfig.path)),
      hint: t('Services and parameters may be outdated: "Symfony: Refresh index" runs cache:warmup (or reload a page of the application).'),
    });
  }

  // Chemins Docker
  const projectDir = containerProjectDir(d);
  if (projectDir) {
    const workdir = d.settings.dockerWorkdir.replace(/\/+$/, '');
    if (!docker) {
      out.push({
        level: 'warning',
        message: t('The container was compiled in {0} (Docker?), but symfony.executor is "local"', projectDir),
        hint: t('Set symfony.executor = docker, symfony.dockerService (PHP service of compose.yaml) and symfony.dockerWorkdir = {0}.', projectDir),
      });
    } else if (workdir === '') {
      out.push({
        level: 'info',
        message: t('symfony.dockerWorkdir is empty; the container sees the project in {0}', projectDir),
        hint: t('Set symfony.dockerWorkdir = {0}: container paths are converted without guessing, and the console runs in that folder.', projectDir),
      });
    } else if (workdir !== projectDir) {
      out.push({
        level: 'warning',
        message: t('symfony.dockerWorkdir ({0}) differs from the project folder in the container ({1})', workdir, projectDir),
        hint: t('Set symfony.dockerWorkdir = {0}.', projectDir),
      });
    }
  }

  // Console
  if (d.console.state === 'skipped') {
    out.push({
      level: 'info',
      message: t('Untrusted folder: bin/console is not run'),
      hint: t('Trust the folder (Workspace Trust) to get the exact routes (debug:router) and cache:warmup.'),
    });
  } else if (d.console.state === 'failed') {
    out.push({
      level: 'error',
      message: t('bin/console failed ({0}): {1}', CONSOLE_ERROR_TEXT[d.console.kind](), d.console.message.split('\n')[0]!),
      hint: consoleHint(d, d.console.kind),
    });
  }

  // Index et diagnostics qui en dépendent
  if (d.status.routeSource === 'static' && !d.status.routesComplete) {
    out.push({
      level: 'warning',
      message: t('Incomplete routes (static analysis)'),
      hint: t('The "unknown route" diagnostic is disabled; the console (debug:router) gives the complete index.'),
    });
  }
  if (!d.twigComplete) {
    out.push({ level: 'info', message: t('Incomplete Twig index: unknown filters, functions and tests are not reported'), hint: twigReason(d) });
  }
  if (d.status.configSource === 'builtin') {
    out.push({
      level: 'info',
      message: t('Configuration keys: built-in table, unknown options are not reported'),
      hint: t('config/reference.php (Symfony 7.4+) or the console give the exact options of the project.'),
    });
  }
  return out.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

function age(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t('just now');
  if (minutes < 60) return t('{0} min ago', minutes);
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? t('{0} h ago', hours) : t('{0} d ago', Math.floor(hours / 24));
}

const code = (v: string) => (v === '' ? t('(empty)') : `\`${v}\``);

function projectSection(d: DiagnosisInput): string[] {
  const lines = [`## ${d.root}`, '', d.detection === 'setting' ? t('Root set by `symfony.projectRoot`.') : t('Root detected automatically.'), ''];

  lines.push(`### ${t('Problems')}`, '');
  const findings = diagnosisFindings(d);
  if (findings.length === 0) lines.push(`✅ ${t('No problem detected.')}`);
  for (const f of findings) lines.push(`- ${LEVEL_ICON[f.level]} **${f.message}**${f.hint ? ` — ${f.hint}` : ''}`);

  lines.push('', `### ${t('Project')}`, '', '| | |', '| --- | --- |');
  lines.push(`| symfony/framework-bundle | ${d.frameworkConstraint}${d.symfonyVersion ? ` (${t('installed: {0}', d.symfonyVersion)})` : ''} |`);
  lines.push(`| vendor/ | ${d.vendor ? t('present') : t('missing')} |`);

  const s = d.settings;
  lines.push('', `### ${t('Settings')}`, '', `| ${t('Setting')} | ${t('Value')} |`, '| --- | --- |');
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

  lines.push('', `### ${t('Compiled container')}`, '');
  if (d.container.path) {
    const when = d.container.mtimeMs !== undefined ? ` (${age(d.now - d.container.mtimeMs)})` : '';
    lines.push(`- ${t('XML: {0}', `\`${relative(d.root, d.container.path)}\`${when}`)}`);
    if (d.container.projectDir) lines.push(`- ${t('{0}: {1}', '`kernel.project_dir`', `\`${d.container.projectDir}\``)}`);
  } else {
    lines.push(`- ${t('XML: {0}', t('not found'))}`);
  }
  if (d.newestConfig) lines.push(`- ${t('Last modified configuration: {0} ({1})', `\`${relative(d.root, d.newestConfig.path)}\``, age(d.now - d.newestConfig.mtimeMs))}`);

  lines.push('', '### Console', '');
  const c = d.console;
  if (c.state === 'skipped') lines.push(`- ${t('Not run: untrusted folder.')}`);
  else {
    if (c.command) lines.push(`- ${t('Command: {0}', `\`${c.command}\``)}`);
    lines.push(c.state === 'ok' ? `- ${t('Result: {0} in {1} ms', c.version, c.durationMs)}` : `- ${t('Error ({0}): {1}', CONSOLE_ERROR_TEXT[c.kind](), c.message)}`);
  }

  lines.push('', '### Index', '');
  for (const line of projectLines(d.status).slice(1)) lines.push(`- ${line.trim()}`);
  return lines;
}

/** Rapport complet ; `folders` : dossiers du workspace parcourus. */
export function formatDiagnosis(report: { folders: readonly string[]; projects: readonly DiagnosisInput[] }): string {
  const lines = [`# ${t('Compass for Symfony diagnosis')}`, ''];
  if (report.projects.length === 0) {
    lines.push(t('No Symfony project detected (composer.json that requires `symfony/framework-bundle`).'), '', t('Searched folders (and their subfolders, two levels deep):'));
    for (const f of report.folders) lines.push(`- \`${f}\``);
    lines.push('', t('Project deeper or elsewhere: set its root in the `symfony.projectRoot` setting.'));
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
    // Des avertissements PHP (php.ini) peuvent précéder la version.
    const output = result.stdout.trim().split('\n');
    const first = output.find((l) => l.startsWith('Symfony')) ?? output[0] ?? '';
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
