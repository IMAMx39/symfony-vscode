import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface Psr4Entry {
  /** Préfixe de namespace, avec `\` final (ex. `App\`). */
  prefix: string;
  /** Dossiers absolus associés. */
  dirs: string[];
}

export interface ComposerInfo {
  /** Entrées PSR-4, préfixes les plus longs d'abord. */
  psr4: Psr4Entry[];
  /** Paquets installés (vendor/composer/installed.json). */
  installedPackages: Set<string>;
  /** vendor/composer/installed.json a pu être lu. */
  vendorAvailable: boolean;
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function addPsr4(entries: Psr4Entry[], autoload: unknown, baseDir: string): void {
  if (typeof autoload !== 'object' || autoload === null) return;
  const psr4 = (autoload as Record<string, unknown>)['psr-4'];
  if (typeof psr4 !== 'object' || psr4 === null) return;
  for (const [prefix, value] of Object.entries(psr4)) {
    const dirs = (Array.isArray(value) ? value : [value]).filter((d): d is string => typeof d === 'string');
    entries.push({ prefix, dirs: dirs.map((d) => path.resolve(baseDir, d)) });
  }
}

/**
 * Autoload PSR-4 du projet (composer.json) et des paquets installés (installed.json, format
 * Composer 2). Ne lève jamais.
 */
export async function readComposerInfo(projectRoot: string): Promise<ComposerInfo> {
  const psr4: Psr4Entry[] = [];
  const installedPackages = new Set<string>();

  const root = (await readJson(path.join(projectRoot, 'composer.json'))) as Record<string, unknown> | undefined;
  addPsr4(psr4, root?.['autoload'], projectRoot);
  addPsr4(psr4, root?.['autoload-dev'], projectRoot);

  const composerDir = path.join(projectRoot, 'vendor/composer');
  const installed = await readJson(path.join(composerDir, 'installed.json'));
  // Composer 2 : { packages: [...] } ; Composer 1 : [...]
  const packages = Array.isArray(installed)
    ? installed
    : (installed as Record<string, unknown> | undefined)?.['packages'];
  const vendorAvailable = Array.isArray(packages);
  for (const pkg of Array.isArray(packages) ? packages : []) {
    if (typeof pkg !== 'object' || pkg === null) continue;
    const p = pkg as Record<string, unknown>;
    if (typeof p['name'] === 'string') installedPackages.add(p['name']);
    const installPath =
      typeof p['install-path'] === 'string'
        ? path.resolve(composerDir, p['install-path'])
        : typeof p['name'] === 'string'
          ? path.join(projectRoot, 'vendor', p['name'])
          : undefined;
    if (installPath) addPsr4(psr4, p['autoload'], installPath);
  }

  psr4.sort((a, b) => b.prefix.length - a.prefix.length);
  return { psr4, installedPackages, vendorAvailable };
}

/** Candidats de fichier pour une classe, selon PSR-4 (le plus spécifique d'abord). */
export function psr4Candidates(psr4: readonly Psr4Entry[], fqcn: string): string[] {
  const cls = fqcn.replace(/^\\/, '');
  const candidates: string[] = [];
  for (const { prefix, dirs } of psr4) {
    if (prefix !== '' && !cls.startsWith(prefix)) continue;
    const relative = cls.slice(prefix.length).split('\\').join('/') + '.php';
    for (const dir of dirs) candidates.push(path.join(dir, relative));
  }
  return candidates;
}
