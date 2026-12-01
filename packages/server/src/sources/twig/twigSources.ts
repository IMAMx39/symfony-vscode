// Où trouver les filtres, fonctions et tests Twig d'un projet :
//   1. le cœur de Twig (CoreExtension, EscaperExtension, ajoutées par Twig\Environment) : lu dans
//      vendor/, sinon table embarquée (builtinTwig.json, générée par `npm run fixture:setup`) ;
//   2. les services du conteneur compilé tagués `twig.extension` ou `twig.attribute_extension` ;
//   3. les classes de src/ (extensions du projet, même sans conteneur compilé).

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { ServiceIndex } from '../../index/serviceIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';
import builtinTwig from './builtinTwig.json';
import { type TwigCallable, type TwigCallableKind, parseTwigCallables } from './twigExtensions';

export const CORE_EXTENSIONS = ['Twig\\Extension\\CoreExtension', 'Twig\\Extension\\EscaperExtension'];

const EXTENSION_TAGS = ['twig.extension', 'twig.attribute_extension'];
/** Enveloppe des classes à attributs (`.twig.extension.<id>`) : la classe réelle est taguée elle aussi. */
const ATTRIBUTE_WRAPPER = 'Twig\\Extension\\AttributeExtension';

const KIND_OF: Record<keyof typeof builtinTwig, TwigCallableKind> = { filters: 'filter', functions: 'function', tests: 'test' };

/** Table embarquée du cœur de Twig (sans position : vendor/ absent). */
export function builtinCallables(): TwigCallable[] {
  const out: TwigCallable[] = [];
  for (const [group, kind] of Object.entries(KIND_OF) as Array<[keyof typeof builtinTwig, TwigCallableKind]>) {
    for (const [name, args] of Object.entries(builtinTwig[group] as Record<string, string[] | null>)) {
      out.push({ kind, name, extension: CORE_EXTENSIONS[0]!, ...(args ? { signature: args.join(', ') } : {}) });
    }
  }
  return out;
}

/** Classes des extensions déclarées dans le conteneur, dans l'ordre du XML. */
export function containerExtensionClasses(services: ServiceIndex): string[] {
  const classes: string[] = [];
  for (const def of services.definitions()) {
    if (!def.tags.some((t) => EXTENSION_TAGS.includes(t))) continue;
    const cls = services.resolveClass(def.id);
    if (cls && cls !== ATTRIBUTE_WRAPPER && !classes.includes(cls)) classes.push(cls);
  }
  return classes;
}

/** Fichier (PSR-4) et callables d'une classe ; undefined si aucun fichier n'est lisible. */
export async function readClassCallables(
  parsers: Parsers,
  psr4: readonly Psr4Entry[],
  fqcn: string,
): Promise<{ file: string; callables: TwigCallable[] } | undefined> {
  for (const file of psr4Candidates(psr4, fqcn)) {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    return { file, callables: parseTwigCallables(parsers, file, text) };
  }
  return undefined;
}

/** Fichiers PHP de src/ (triés). */
export async function listSourcePhpFiles(projectRoot: string): Promise<string[]> {
  const src = path.join(projectRoot, 'src');
  let entries: string[];
  try {
    entries = await readdir(src, { recursive: true });
  } catch {
    return [];
  }
  // Tri sur le chemin en `/` : même ordre sous Windows et Linux.
  return entries
    .filter((rel) => rel.endsWith('.php'))
    .map((rel) => rel.split(path.sep).join('/'))
    .sort()
    .map((rel) => path.join(src, rel));
}
