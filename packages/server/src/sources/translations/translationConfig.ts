// Configuration du traducteur lue statiquement : framework.default_locale et framework.translator
// (default_path, paths, fallbacks) dans config/packages/*.yaml, config/packages/<env>/*.yaml et les
// blocs `when@<env>`, dans l'ordre de MicroKernelTrait. Les listes se cumulent d'un fichier à
// l'autre (comme les nœuds prototypés de la config Symfony) ; les scalaires sont remplacés.

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import type { ParameterValue } from '../../index/serviceIndex';

export interface TranslationConfig {
  /** framework.default_locale résolue ; undefined si absente ou non résoluble statiquement. */
  defaultLocale: string | undefined;
  fallbacks: string[];
  /** Dossier absolu (défaut : <projet>/translations). */
  defaultPath: string;
  /** framework.translator.paths, absolus. */
  paths: string[];
}

export type ParameterResolver = (name: string) => ParameterValue | undefined;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

async function yamlFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isFile() && /\.ya?ml$/.test(e.name))
      .map((e) => path.join(dir, e.name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Remplace les `%paramètres%` d'une valeur ; undefined si l'un d'eux est inconnu ou n'est pas
 * scalaire. `%kernel.project_dir%` vaut toujours la racine locale : la valeur du conteneur peut
 * être un chemin Docker.
 */
export function resolveParameters(raw: string, projectRoot: string, resolve: ParameterResolver): string | undefined {
  let failed = false;
  const out = raw.replace(/%%|%([^%\s]+)%/g, (whole, name: string | undefined) => {
    if (name === undefined) return '%';
    const value = name === 'kernel.project_dir' ? projectRoot : resolve(name);
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
    failed = true;
    return whole;
  });
  return failed ? undefined : out;
}

function stringList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list.filter((v): v is string => typeof v === 'string');
}

/** Ne lève jamais : fichiers absents ou invalides ignorés. */
export async function readTranslationConfig(projectRoot: string, resolve: ParameterResolver, env = 'dev'): Promise<TranslationConfig> {
  const configDir = path.join(projectRoot, 'config/packages');
  const files = [...(await yamlFiles(configDir)), ...(await yamlFiles(path.join(configDir, env)))];

  let defaultLocale: string | undefined;
  let defaultPath: string | undefined;
  const fallbacks: string[] = [];
  const paths: string[] = [];

  const apply = (framework: Record<string, unknown> | undefined): void => {
    if (!framework) return;
    if (typeof framework['default_locale'] === 'string') defaultLocale = framework['default_locale'];
    const translator = record(framework['translator']);
    if (!translator) return;
    if (typeof translator['default_path'] === 'string') defaultPath = translator['default_path'];
    fallbacks.push(...stringList(translator['fallbacks']));
    paths.push(...stringList(translator['paths']));
  };

  for (const file of files) {
    let doc: Record<string, unknown> | undefined;
    try {
      // logLevel silent : les tags Symfony (!php/const…) ne sont pas des erreurs ici.
      doc = record(parse(await readFile(file, 'utf8'), { logLevel: 'silent' }));
    } catch {
      continue;
    }
    apply(record(doc?.['framework']));
    apply(record(record(doc?.[`when@${env}`])?.['framework']));
  }

  const resolveDir = (raw: string): string | undefined => {
    const value = resolveParameters(raw, projectRoot, resolve);
    return value === undefined ? undefined : path.resolve(projectRoot, value);
  };
  return {
    defaultLocale: defaultLocale === undefined ? undefined : resolveParameters(defaultLocale, projectRoot, resolve),
    fallbacks: fallbacks.map((f) => resolveParameters(f, projectRoot, resolve)).filter((f): f is string => f !== undefined),
    defaultPath: (defaultPath !== undefined ? resolveDir(defaultPath) : undefined) ?? path.join(projectRoot, 'translations'),
    paths: paths.map(resolveDir).filter((p): p is string => p !== undefined),
  };
}
