// Fichiers du projet lus pour l'index des usages : PHP et Twig du projet, YAML de config/.
// Exclus : le code tiers (vendor/, node_modules/), les fichiers générés (var/, public/), les
// catalogues (translations/ : ce sont des déclarations) et les dossiers cachés.

import { readdir } from 'node:fs/promises';
import path from 'node:path';

const EXCLUDED_TOP_DIRS = new Set(['vendor', 'var', 'public', 'translations']);

function excludedDir(name: string, depth: number): boolean {
  return name.startsWith('.') || name === 'node_modules' || (depth === 0 && EXCLUDED_TOP_DIRS.has(name));
}

function wantedFile(segments: readonly string[]): boolean {
  const name = segments[segments.length - 1]!;
  if (name.endsWith('.php') || name.endsWith('.twig')) return true;
  return segments.length > 1 && segments[0] === 'config' && /\.ya?ml$/.test(name);
}

/** Le fichier fait partie des sources lues pour les usages. */
export function isUsageFile(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const segments = rel.split(path.sep);
  if (segments.slice(0, -1).some((s, depth) => excludedDir(s, depth))) return false;
  return wantedFile(segments);
}

/** Fichiers lus pour les usages, triés. */
export async function listUsageFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(dir: string, segments: string[]): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const next = [...segments, entry.name];
      if (entry.isDirectory()) {
        if (!excludedDir(entry.name, segments.length)) await walk(path.join(dir, entry.name), next);
      } else if (entry.isFile() && wantedFile(next)) {
        files.push(path.join(dir, entry.name));
      }
    }
  }
  await walk(root, []);
  // Tri sur le chemin en `/` : même ordre sous Windows et Linux (`Event/` avant `EventListener/`).
  const key = (f: string): string => f.split(path.sep).join('/');
  return files.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}
