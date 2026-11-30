// Dossiers d'entités mappées par attributs, lus dans config/packages/doctrine.yaml :
// doctrine.orm.mappings (ou doctrine.orm.entity_managers.<em>.mappings), y compris `when@<env>`.
// Les mappings XML/YAML/PHP sont ignorés (attributs seulement). Défaut : src/Entity → App\Entity.

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { type ParameterResolver, resolveParameters } from '../translations/translationConfig';

export interface EntityMappingDir {
  dir: string;
  /** Namespace des classes du dossier, sans `\` final. */
  prefix: string;
}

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

function mappingsOf(orm: Record<string, unknown> | undefined): Array<Record<string, unknown>> {
  if (!orm) return [];
  const direct = Object.values(record(orm['mappings']) ?? {}).map(record);
  const managers = Object.values(record(orm['entity_managers']) ?? {}).flatMap((em) =>
    Object.values(record(record(em)?.['mappings']) ?? {}).map(record),
  );
  return [...direct, ...managers].filter((m): m is Record<string, unknown> => m !== undefined);
}

/** Ne lève jamais. */
export async function readDoctrineMappings(projectRoot: string, resolve: ParameterResolver, env = 'dev'): Promise<EntityMappingDir[]> {
  const configDir = path.join(projectRoot, 'config/packages');
  const files = [...(await yamlFiles(configDir)), ...(await yamlFiles(path.join(configDir, env)))];
  const found: EntityMappingDir[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    let doc: Record<string, unknown> | undefined;
    try {
      doc = record(parse(await readFile(file, 'utf8'), { logLevel: 'silent' }));
    } catch {
      continue;
    }
    for (const root of [doc?.['doctrine'], record(doc?.[`when@${env}`])?.['doctrine']]) {
      for (const mapping of mappingsOf(record(record(root)?.['orm']))) {
        const type = mapping['type'];
        if (type !== undefined && type !== 'attribute') continue;
        if (typeof mapping['dir'] !== 'string' || typeof mapping['prefix'] !== 'string') continue;
        const dir = resolveParameters(mapping['dir'], projectRoot, resolve);
        if (dir === undefined) continue;
        const entry = { dir: path.resolve(projectRoot, dir), prefix: mapping['prefix'].replace(/^\\|\\$/g, '') };
        if (seen.has(entry.dir)) continue;
        seen.add(entry.dir);
        found.push(entry);
      }
    }
  }
  return found.length > 0 ? found : [{ dir: path.join(projectRoot, 'src/Entity'), prefix: 'App\\Entity' }];
}
