// Journal des dépréciations de la compilation du conteneur : `<classe>Deprecations.log`, écrit
// par `Kernel::initializeContainer()` à côté du conteneur (`var/cache/dev/`). C'est un tableau PHP
// sérialisé : message, fichier et ligne du déclencheur, premier appelant (`trace`), occurrences.
// Le fichier n'existe que si la compilation a émis des dépréciations.

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { type PhpValue, phpList, phpUnserialize } from '../php/unserialize';

export interface LoggedFrame {
  file?: string;
  line?: number;
  class?: string;
  function?: string;
}

export interface LoggedDeprecation {
  message: string;
  /** Déclencheur (`trigger_deprecation()`, DebugClassLoader…), souvent dans vendor/. */
  file?: string;
  line?: number;
  /** Premier appelant du déclencheur. */
  trace: LoggedFrame[];
  count: number;
}

function field(value: PhpValue | undefined, name: string): PhpValue | undefined {
  return typeof value === 'object' && value !== null ? value[name] : undefined;
}

function str(value: PhpValue | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function int(value: PhpValue | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function frame(value: PhpValue): LoggedFrame {
  const file = str(field(value, 'file'));
  const line = int(field(value, 'line'));
  const cls = str(field(value, 'class'));
  const fn = str(field(value, 'function'));
  return { ...(file ? { file } : {}), ...(line ? { line } : {}), ...(cls ? { class: cls } : {}), ...(fn ? { function: fn } : {}) };
}

/** Entrées du journal ; liste vide si le contenu est illisible (format inconnu, fichier tronqué). */
export function parseDeprecationLog(data: Buffer | string): LoggedDeprecation[] {
  let value: PhpValue;
  try {
    value = phpUnserialize(data);
  } catch {
    return [];
  }
  const entries: LoggedDeprecation[] = [];
  for (const raw of phpList(value)) {
    const message = str(field(raw, 'message'));
    if (!message) continue;
    const { file, line } = frame(raw);
    entries.push({
      message,
      ...(file ? { file } : {}),
      ...(line ? { line } : {}),
      trace: phpList(field(raw, 'trace')).map(frame),
      count: int(field(raw, 'count')) ?? 1,
    });
  }
  return entries;
}

/** Journal correspondant au XML du conteneur : `App_KernelDevDebugContainer.xml` → `…Deprecations.log`. */
export function deprecationLogFor(containerXml: string): string {
  return containerXml.replace(/\.xml$/, 'Deprecations.log');
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** Journal du conteneur : à côté du XML s'il est connu, sinon le plus récent de var/cache/dev/. */
export async function findDeprecationLog(projectRoot: string, containerXml: string | undefined): Promise<string | undefined> {
  if (containerXml) {
    const file = deprecationLogFor(containerXml);
    return (await exists(file)) ? file : undefined;
  }
  const dir = path.join(projectRoot, 'var/cache/dev');
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('Deprecations.log'));
  } catch {
    return undefined;
  }
  let best: { file: string; mtime: number } | undefined;
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const mtime = (await stat(file)).mtimeMs;
      if (!best || mtime > best.mtime) best = { file, mtime };
    } catch {
      // supprimé entre-temps
    }
  }
  return best?.file;
}

/** Lit le journal ; liste vide s'il est absent ou illisible. */
export async function readDeprecationLog(file: string): Promise<LoggedDeprecation[]> {
  try {
    return parseDeprecationLog(await readFile(file));
  } catch {
    return [];
  }
}
