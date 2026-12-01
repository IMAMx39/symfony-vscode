import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';

export interface TwigPath {
  /** Dossier absolu. */
  dir: string;
  /** Namespace sans `@` ; '' = namespace principal. */
  namespace: string;
}

export interface TwigConfig {
  /** `twig.default_path` absolu (défaut : <projet>/templates). */
  defaultPath: string;
  /** `twig.paths`, dans l'ordre de déclaration. */
  paths: TwigPath[];
  /** Noms des variables globales (`twig.globals`). */
  globals: string[];
}

const CONFIG_FILE = 'config/packages/twig.yaml';

/** Remplace `%kernel.project_dir%` et rend le chemin absolu (relatif = relatif au projet, comme Twig). */
function resolveDir(projectRoot: string, raw: string): string {
  const replaced = raw.replaceAll('%kernel.project_dir%', projectRoot);
  return path.resolve(projectRoot, replaced);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * Lit la configuration Twig statique (config/packages/twig.yaml, hors blocs `when@…`).
 * Ne lève jamais : un fichier absent ou invalide donne les valeurs par défaut de Symfony.
 * Limites : la config PHP (twig.php) et les fichiers par environnement ne sont pas lus.
 */
export async function readTwigConfig(projectRoot: string): Promise<TwigConfig> {
  const config: TwigConfig = { defaultPath: path.join(projectRoot, 'templates'), paths: [], globals: [] };

  let doc: unknown;
  try {
    // logLevel silent : les tags Symfony (!php/const, !tagged_iterator…) ne sont pas des erreurs ici.
    doc = parse(await readFile(path.join(projectRoot, CONFIG_FILE), 'utf8'), { logLevel: 'silent' });
  } catch {
    return config;
  }
  const twig = record(record(doc)?.['twig']);
  if (!twig) return config;

  const defaultPath = twig['default_path'];
  if (typeof defaultPath === 'string' && defaultPath.trim() !== '') {
    config.defaultPath = resolveDir(projectRoot, defaultPath);
  }

  config.globals = Object.keys(record(twig['globals']) ?? {});

  const paths = twig['paths'];
  if (Array.isArray(paths)) {
    for (const p of paths) {
      if (typeof p === 'string') config.paths.push({ dir: resolveDir(projectRoot, p), namespace: '' });
    }
  } else {
    for (const [dir, ns] of Object.entries(record(paths) ?? {})) {
      const namespace = typeof ns === 'string' ? ns.replace(/^@/, '') : '';
      config.paths.push({ dir: resolveDir(projectRoot, dir), namespace });
    }
  }
  return config;
}
