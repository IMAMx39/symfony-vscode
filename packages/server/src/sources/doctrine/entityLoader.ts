// Chargement des entités : tous les fichiers PHP des dossiers de mapping, puis les traits et
// superclasses qu'ils utilisent hors de ces dossiers (trouvés via PSR-4).

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { EntityIndex } from '../../index/entityIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';
import type { EntityMappingDir } from './doctrineConfig';
import { type ClassMapping, parseMappedClasses } from './entityParser';

const MAX_EXTRA_CLASSES = 200;

async function phpFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { recursive: true }))
      .filter((rel) => rel.endsWith('.php'))
      .sort()
      .map((rel) => path.join(dir, rel));
  } catch {
    return [];
  }
}

async function parseFile(parsers: Parsers, file: string): Promise<ClassMapping[]> {
  try {
    return parseMappedClasses(parsers, file, await readFile(file, 'utf8'));
  } catch {
    return [];
  }
}

export interface EntityLoad {
  index: EntityIndex;
  /** Fichiers lus (dossiers de mapping + traits et parents) : leur modification impose de recharger. */
  files: string[];
}

/** Charge l'index et la liste des fichiers lus. Ne lève jamais. */
export async function loadEntities(parsers: Parsers, psr4: readonly Psr4Entry[], mappings: readonly EntityMappingDir[]): Promise<EntityLoad> {
  const files = new Set<string>();
  const classes = new Map<string, ClassMapping>();
  for (const mapping of mappings) {
    for (const file of await phpFiles(mapping.dir)) {
      files.add(file);
      for (const c of await parseFile(parsers, file)) classes.set(c.fqcn, c);
    }
  }

  // Traits et parents hors des dossiers de mapping.
  const pending = [...classes.values()].flatMap((c) => [...c.traits, ...(c.parent ? [c.parent] : [])]);
  let extra = 0;
  while (pending.length > 0 && extra < MAX_EXTRA_CLASSES) {
    const fqcn = pending.pop()!;
    if (classes.has(fqcn)) continue;
    extra++;
    for (const file of psr4Candidates(psr4, fqcn)) {
      const found = (await parseFile(parsers, file)).find((c) => c.fqcn === fqcn);
      if (!found) continue;
      files.add(file);
      classes.set(fqcn, found);
      pending.push(...found.traits, ...(found.parent ? [found.parent] : []));
      break;
    }
  }
  return { index: EntityIndex.build([...classes.values()]), files: [...files] };
}

export async function loadEntityIndex(parsers: Parsers, psr4: readonly Psr4Entry[], mappings: readonly EntityMappingDir[]): Promise<EntityIndex> {
  return (await loadEntities(parsers, psr4, mappings)).index;
}
