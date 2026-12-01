// Assets du projet pour `asset('…')` et contrôleurs Stimulus pour `stimulus_controller('…')` :
//   - fichiers de public/ (chemin relatif à public/) ;
//   - AssetMapper (symfony/asset-mapper) : chemins logiques des dossiers `framework.asset_mapper.paths`
//     (liste, ou dictionnaire dossier → namespace) ;
//   - contrôleurs Stimulus (symfony/stimulus-bundle) : fichiers `*_controller.js|ts` des dossiers
//     `stimulus.controller_paths` (défaut assets/controllers), nommés comme ControllersMapGenerator
//     (`admin/user_list_controller.js` → `admin--user-list`), et contrôleurs des paquets UX activés
//     dans `stimulus.controllers_json` (défaut assets/controllers.json).
// Les dossiers des bundles (vendor/) ne sont pas parcourus.

import type { Dirent } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';

export const ASSET_MAPPER = 'symfony/asset-mapper';
/** Au-delà, le dossier n'est plus parcouru (build/ d'un projet Encore, etc.). */
const MAX_FILES = 5000;

export interface AssetFile {
  /** Chemin passé à asset() (logique pour l'AssetMapper, relatif à public/ sinon). */
  path: string;
  file: string;
  source: 'public' | 'asset-mapper';
}

export interface StimulusController {
  name: string;
  /** Fichier du contrôleur (absent pour un contrôleur de paquet UX). */
  file?: string;
  /** Paquet npm d'un contrôleur UX (controllers.json). */
  package?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Section `<key>` de tous les fichiers YAML de config/packages/ (hors blocs when@), dans l'ordre des fichiers. */
async function configSections(projectRoot: string, key: string): Promise<Array<Record<string, unknown>>> {
  const dir = path.join(projectRoot, 'config/packages');
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => /\.ya?ml$/.test(n)).sort();
  } catch {
    return [];
  }
  const out: Array<Record<string, unknown>> = [];
  for (const name of names) {
    try {
      const section = record(record(parse(await readFile(path.join(dir, name), 'utf8'), { logLevel: 'silent' }))?.[key]);
      if (section) out.push(section);
    } catch {
      // illisible
    }
  }
  return out;
}

function resolveDir(projectRoot: string, raw: string): string {
  return path.resolve(projectRoot, raw.replaceAll('%kernel.project_dir%', projectRoot));
}

/** Dossiers de l'AssetMapper et leur namespace (préfixe des chemins logiques). */
export async function readAssetMapperPaths(projectRoot: string): Promise<Array<{ dir: string; namespace: string }>> {
  const out: Array<{ dir: string; namespace: string }> = [];
  for (const framework of await configSections(projectRoot, 'framework')) {
    const paths = record(framework['asset_mapper'])?.['paths'];
    if (Array.isArray(paths)) {
      for (const p of paths) if (typeof p === 'string') out.push({ dir: resolveDir(projectRoot, p), namespace: '' });
    } else {
      for (const [dir, ns] of Object.entries(record(paths) ?? {})) {
        out.push({ dir: resolveDir(projectRoot, dir), namespace: typeof ns === 'string' ? ns : '' });
      }
    }
  }
  return out;
}

/** Fichiers d'un dossier (récursif), sans fichiers ni dossiers cachés ; chemins relatifs en `/`. */
async function listFiles(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const parent = (e as Dirent & { parentPath?: string }).parentPath ?? e.path;
    const rel = path.relative(dir, path.join(parent, e.name)).split(path.sep).join('/');
    if (rel.split('/').some((part) => part.startsWith('.'))) continue;
    out.push(rel);
    if (out.length >= MAX_FILES) break;
  }
  return out.sort();
}

/** AssetMapper actif : installé, ou requis dans composer.json (projet sans vendor/), ou configuré. */
export async function assetMapperEnabled(projectRoot: string, installedPackages: ReadonlySet<string>): Promise<boolean> {
  if (installedPackages.has(ASSET_MAPPER)) return true;
  try {
    const composer = record(JSON.parse(await readFile(path.join(projectRoot, 'composer.json'), 'utf8')));
    if (record(composer?.['require'])?.[ASSET_MAPPER] !== undefined) return true;
  } catch {
    // composer.json illisible
  }
  return (await readAssetMapperPaths(projectRoot)).length > 0;
}

/** Assets proposés à asset() : AssetMapper (s'il est actif) puis public/. */
export async function listAssets(projectRoot: string, assetMapper: boolean): Promise<AssetFile[]> {
  const out: AssetFile[] = [];
  const seen = new Set<string>();
  if (assetMapper) {
    for (const { dir, namespace } of await readAssetMapperPaths(projectRoot)) {
      for (const rel of await listFiles(dir)) {
        const logical = namespace ? `${namespace.replace(/\/$/, '')}/${rel}` : rel;
        if (seen.has(logical)) continue;
        seen.add(logical);
        out.push({ path: logical, file: path.join(dir, rel), source: 'asset-mapper' });
      }
    }
  }
  const publicDir = path.join(projectRoot, 'public');
  for (const rel of await listFiles(publicDir)) {
    if (rel.endsWith('.php') || seen.has(rel)) continue;
    seen.add(rel);
    out.push({ path: rel, file: path.join(publicDir, rel), source: 'public' });
  }
  return out;
}

const CONTROLLER_FILE = /[-_]controller\.[jt]s$/;

/** Nom Stimulus d'un fichier de contrôleur (chemin relatif au dossier des contrôleurs). */
export function stimulusControllerName(relativePath: string): string | undefined {
  const rel = relativePath.split('\\').join('/');
  if (!CONTROLLER_FILE.test(path.posix.basename(rel))) return undefined;
  return rel.replace(CONTROLLER_FILE, '').replaceAll('_', '-').replaceAll('/', '--');
}

/** Contrôleurs des paquets UX activés dans controllers.json. */
export function uxControllerNames(json: unknown): Array<{ name: string; package: string }> {
  const out: Array<{ name: string; package: string }> = [];
  for (const [pkg, controllers] of Object.entries(record(record(json)?.['controllers']) ?? {})) {
    for (const [controller, config] of Object.entries(record(controllers) ?? {})) {
      const local = record(config);
      if (local?.['enabled'] === false) continue;
      const custom = local?.['name'];
      const name =
        typeof custom === 'string'
          ? custom.replaceAll('/', '--')
          : `${pkg.replace(/^@/, '')}/${controller}`.replaceAll('_', '-').replaceAll('/', '--');
      out.push({ name, package: pkg });
    }
  }
  return out;
}

/** Contrôleurs Stimulus du projet (fichiers puis paquets UX), triés par nom. */
export async function listStimulusControllers(projectRoot: string): Promise<StimulusController[]> {
  const controllerPaths: string[] = [];
  let controllersJson = path.join(projectRoot, 'assets/controllers.json');
  for (const stimulus of await configSections(projectRoot, 'stimulus')) {
    const paths = stimulus['controller_paths'];
    if (Array.isArray(paths)) for (const p of paths) if (typeof p === 'string') controllerPaths.push(resolveDir(projectRoot, p));
    if (typeof stimulus['controllers_json'] === 'string') controllersJson = resolveDir(projectRoot, stimulus['controllers_json']);
  }
  if (controllerPaths.length === 0) controllerPaths.push(path.join(projectRoot, 'assets/controllers'));

  const byName = new Map<string, StimulusController>();
  for (const dir of controllerPaths) {
    const files = await listFiles(dir);
    for (const rel of files) {
      const name = stimulusControllerName(rel);
      // .ts ignoré si la version .js existe (comme StimulusBundle).
      if (!name || (rel.endsWith('.ts') && files.includes(`${rel.slice(0, -2)}js`)) || byName.has(name)) continue;
      byName.set(name, { name, file: path.join(dir, rel) });
    }
  }
  try {
    for (const ux of uxControllerNames(JSON.parse(await readFile(controllersJson, 'utf8')))) {
      if (!byName.has(ux.name)) byName.set(ux.name, ux);
    }
  } catch {
    // controllers.json absent ou invalide
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
