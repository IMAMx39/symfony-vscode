// Dossiers de traductions, dans l'ordre de FrameworkExtension::registerTranslatorConfiguration
// (un catalogue lu plus tard surcharge les précédents) :
//   1. composants : symfony/validator, symfony/form, symfony/security-core (Resources/translations)
//   2. bundles actifs : <bundle>/Resources/translations, sinon <bundle>/translations
//   3. framework.translator.paths
//   4. framework.translator.default_path
// Chaque dossier est parcouru récursivement, fichiers triés par chemin (Finder::sortByName).

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { discoverBundles } from '../bundles';
import { type CatalogueFile, parseCatalogueFileName, readCatalogueFile } from './catalogues';
import type { TranslationConfig } from './translationConfig';

export type TranslationDirOrigin = 'component' | 'bundle' | 'path' | 'default';

export interface TranslationDir {
  dir: string;
  origin: TranslationDirOrigin;
}

export interface LocaleFilter {
  defaultLocale: string;
  fallbacks: string[];
}

const COMPONENTS = ['symfony/validator', 'symfony/form', 'symfony/security-core'];

async function isDir(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

async function firstDir(candidates: string[]): Promise<string | undefined> {
  for (const dir of candidates) if (await isDir(dir)) return dir;
  return undefined;
}

/** Dossiers existants, dans l'ordre de chargement de Symfony. Ne lève jamais. */
export async function discoverTranslationDirs(projectRoot: string, config: TranslationConfig): Promise<TranslationDir[]> {
  const bundles = await discoverBundles(projectRoot);
  const candidates: Array<TranslationDir | undefined> = [];

  for (const pkg of COMPONENTS) {
    if (!bundles.installedPackages.has(pkg)) continue;
    candidates.push({ dir: path.join(projectRoot, 'vendor', pkg, 'Resources/translations'), origin: 'component' });
  }
  for (const bundle of bundles.bundles) {
    // AbstractBundle : la classe est dans src/ mais getPath() renvoie la racine du paquet.
    const bases = path.basename(bundle.dir) === 'src' ? [bundle.dir, path.dirname(bundle.dir)] : [bundle.dir];
    const dir = await firstDir(bases.flatMap((b) => [path.join(b, 'Resources/translations'), path.join(b, 'translations')]));
    if (dir) candidates.push({ dir, origin: 'bundle' });
  }
  for (const dir of config.paths) candidates.push({ dir, origin: 'path' });
  candidates.push({ dir: config.defaultPath, origin: 'default' });

  const seen = new Set<string>();
  const dirs: TranslationDir[] = [];
  for (const c of candidates) {
    if (!c || seen.has(c.dir) || !(await isDir(c.dir))) continue;
    seen.add(c.dir);
    dirs.push(c);
  }
  return dirs;
}

/** Dossier de vendor (composant, bundle) : seules la locale par défaut et les fallbacks servent. */
export function isRestrictedDir(dir: TranslationDir): boolean {
  return dir.origin === 'component' || dir.origin === 'bundle';
}

/** Fichiers de catalogue d'un dossier (récursif), triés par chemin. */
export async function listCatalogueFiles(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch {
    return [];
  }
  return entries
    .map((rel) => rel.split(path.sep).join('/'))
    .filter((rel) => parseCatalogueFileName(path.posix.basename(rel)) !== undefined)
    .sort()
    .map((rel) => path.join(dir, rel));
}

/** Catalogues de tous les dossiers, dans l'ordre de chargement. */
export async function loadCatalogueFiles(dirs: TranslationDir[], locales: LocaleFilter): Promise<CatalogueFile[]> {
  const useful = new Set([locales.defaultLocale, ...locales.fallbacks]);
  const perDir = await Promise.all(
    dirs.map(async (dir) => {
      const files = (await listCatalogueFiles(dir.dir)).filter(
        (f) => !isRestrictedDir(dir) || useful.has(parseCatalogueFileName(path.basename(f))!.locale),
      );
      return Promise.all(files.map(readCatalogueFile));
    }),
  );
  return perDir.flat().filter((f): f is CatalogueFile => f !== undefined);
}
