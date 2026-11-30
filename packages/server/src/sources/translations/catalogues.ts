// Lecture des catalogues de traduction (un fichier = un domaine dans une locale) :
// `<domaine>.<locale>.<format>`, comme Translator::addResourceFiles. Formats pris en charge :
// YAML (clés imbriquées aplaties avec des points), XLIFF 1.2 et 2.0, JSON.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sax from 'sax';
import { LineCounter, type Node as YamlNode, isMap, isScalar, isSeq, parseDocument } from 'yaml';

export type CatalogueFormat = 'yaml' | 'xliff' | 'json';

export interface CatalogueEntry {
  key: string;
  value: string;
  /** Position de la clé (YAML) ou de l'unité de traduction (XLIFF), 0-based. */
  line: number;
  character: number;
}

export interface CatalogueFile {
  path: string;
  domain: string;
  locale: string;
  format: CatalogueFormat;
  entries: CatalogueEntry[];
}

const FORMATS: Record<string, CatalogueFormat> = { yaml: 'yaml', yml: 'yaml', xlf: 'xliff', xliff: 'xliff', json: 'json' };

/** Suffixe des catalogues au format ICU MessageFormat : même domaine. */
const ICU_SUFFIX = '+intl-icu';

/** `messages+intl-icu.fr.yaml` → { domain: 'messages', locale: 'fr', format: 'yaml' }. */
export function parseCatalogueFileName(
  basename: string,
): { domain: string; locale: string; format: CatalogueFormat } | undefined {
  const parts = basename.split('.');
  if (parts.length < 3) return undefined;
  const format = FORMATS[parts.pop()!.toLowerCase()];
  const locale = parts.pop()!;
  let domain = parts.join('.');
  if (domain.endsWith(ICU_SUFFIX)) domain = domain.slice(0, -ICU_SUFFIX.length);
  if (!format || domain === '' || locale === '') return undefined;
  return { domain, locale, format };
}

// -------------------------------------------------------------------------------------------
// YAML / JSON

function scalarText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

/** Aplatit comme ArrayLoader::flatten : `a: { b: x }` → `a.b`, listes indexées `a.0`. */
function flatten(node: YamlNode | null, prefix: string, at: (offset: number) => { line: number; character: number }, out: CatalogueEntry[], keyOffset: number): void {
  if (isMap(node)) {
    for (const pair of node.items) {
      if (!isScalar(pair.key)) continue;
      const key = prefix + scalarText(pair.key.value);
      flatten(pair.value as YamlNode | null, `${key}.`, at, out, pair.key.range?.[0] ?? keyOffset);
    }
  } else if (isSeq(node)) {
    node.items.forEach((item, i) => {
      const offset = (item as YamlNode | null)?.range?.[0] ?? keyOffset;
      flatten(item as YamlNode | null, `${prefix}${i}.`, at, out, offset);
    });
  } else if (prefix !== '') {
    const value = isScalar(node) ? scalarText(node.value) : '';
    out.push({ key: prefix.slice(0, -1), value, ...at(keyOffset) });
  }
}

/** Entrées d'un catalogue YAML (ou JSON, sous-ensemble de YAML). Aucune entrée si invalide. */
export function parseYamlCatalogue(text: string): CatalogueEntry[] {
  const lineCounter = new LineCounter();
  // logLevel silent : les tags inconnus ne sont pas des erreurs ici.
  const doc = parseDocument(text, { lineCounter, logLevel: 'silent' });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return [];
  const at = (offset: number) => {
    const { line, col } = lineCounter.linePos(offset);
    return { line: line - 1, character: col - 1 };
  };
  const out: CatalogueEntry[] = [];
  flatten(doc.contents, '', at, out, 0);
  return out;
}

// -------------------------------------------------------------------------------------------
// XLIFF

interface Unit {
  /** resname (1.2) ou name (2.0). */
  name: string | undefined;
  source: string | undefined;
  target: string | undefined;
  targetState: string | undefined;
  line: number;
  character: number;
}

/** Début de chaque ligne (offsets UTF-16), pour convertir un offset en position. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function positionAt(starts: number[], offset: number): { line: number; character: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: offset - starts[lo]! };
}

/** <source>/<target> enfant direct de <trans-unit> ou <segment> (pas de <alt-trans>…). */
function isUnitChild(stack: string[]): boolean {
  const parent = stack[stack.length - 2];
  return parent === 'trans-unit' || parent === 'segment';
}

/**
 * Entrées d'un catalogue XLIFF, comme XliffFileLoader :
 *   1.2 : <trans-unit resname="clé"> (sinon <source>) ; valeur = <target>, sinon <source> ;
 *         une cible `needs-translation` identique à la source est ignorée.
 *   2.0 : <unit name="clé"> (sinon <source> du segment) ; valeur = <target>, sinon <source>.
 * Aucune entrée si le XML est invalide.
 */
export function parseXliffCatalogue(text: string): CatalogueEntry[] {
  const starts = lineStarts(text);
  const parser = sax.parser(true, { trim: false, position: true });
  const entries: CatalogueEntry[] = [];
  const stack: string[] = [];
  let unit: Unit | undefined;
  let segment: { source?: string; target?: string; targetState?: string } | undefined;
  let textTarget: 'source' | 'target' | undefined;
  let buffer = '';
  let failed = false;

  const localName = (name: string): string => name.slice(name.indexOf(':') + 1);
  const emit = (u: Unit, source: string | undefined, target: string | undefined, targetState: string | undefined): void => {
    const key = u.name ? u.name : source;
    if (key === undefined) return;
    if (targetState === 'needs-translation' && target !== undefined && (target === key || target === source)) return;
    entries.push({ key, value: target ?? source ?? '', line: u.line, character: u.character });
  };

  parser.onopentag = (tag) => {
    const name = localName(tag.name);
    const attrs = tag.attributes as Record<string, string>;
    stack.push(name);
    if (name === 'trans-unit' || name === 'unit') {
      // startTagPosition : offset (1-based) du caractère qui suit `<`.
      const pos = positionAt(starts, parser.startTagPosition - 1);
      unit = {
        name: name === 'trans-unit' ? attrs['resname'] : attrs['name'],
        source: undefined,
        target: undefined,
        targetState: undefined,
        ...pos,
      };
    } else if (name === 'segment' && unit) {
      segment = {};
    } else if ((name === 'source' || name === 'target') && unit && textTarget === undefined && isUnitChild(stack)) {
      textTarget = name;
      buffer = '';
      if (name === 'target' && attrs['state'] !== undefined) {
        if (segment) segment.targetState = attrs['state'];
        else unit.targetState = attrs['state'];
      }
    }
  };
  const onText = (t: string): void => {
    if (textTarget) buffer += t;
  };
  parser.ontext = onText;
  parser.oncdata = onText;
  parser.onclosetag = (rawName) => {
    const name = localName(rawName);
    stack.pop();
    if (textTarget === name && unit) {
      textTarget = undefined;
      const holder = segment ?? unit;
      if (name === 'source') holder.source = buffer;
      else holder.target = buffer;
    } else if (name === 'segment' && unit && segment) {
      emit(unit, segment.source, segment.target, segment.targetState);
      segment = undefined;
    } else if (name === 'trans-unit' && unit) {
      emit(unit, unit.source, unit.target, unit.targetState);
      unit = undefined;
    } else if (name === 'unit') {
      unit = undefined;
    }
  };
  parser.onerror = () => {
    failed = true;
  };

  try {
    parser.write(text).close();
  } catch {
    failed = true;
  }
  return failed || stack.length > 0 ? [] : entries;
}

// -------------------------------------------------------------------------------------------

/** Lit un catalogue d'après son nom de fichier ; undefined si illisible ou non pris en charge. */
export async function readCatalogueFile(file: string): Promise<CatalogueFile | undefined> {
  const name = parseCatalogueFileName(path.basename(file));
  if (!name) return undefined;
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
  const entries = name.format === 'xliff' ? parseXliffCatalogue(text) : parseYamlCatalogue(text);
  return { path: file, ...name, entries };
}
