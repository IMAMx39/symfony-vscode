// Ajout d'une clé dans un catalogue de traduction (code action « Ajouter la clé ») : calcule le
// texte à insérer et sa position, sans réécrire le fichier (commentaires et mise en forme gardés).
//   YAML  : sous la table existante la plus profonde qui préfixe la clé (`home:` pour `home.intro`),
//           sinon à la racine ;
//   XLIFF : après la dernière unité (1.2 : trans-unit ; 2.0 : unit/segment).

import { createHash } from 'node:crypto';
import { type Node as YamlNode, type YAMLMap, isMap, isScalar, parseDocument } from 'yaml';

export interface Insertion {
  /** Offset (UTF-16) dans le texte. */
  offset: number;
  text: string;
}

/** Valeur provisoire d'une clé ajoutée : préfixe `__`, comme `translation:extract`. */
export function untranslated(key: string): string {
  return `__${key}`;
}

function eol(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

// ---------------------------------------------------------------------------------------------
// YAML

const YAML_RESERVED = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;

function yamlKey(key: string): string {
  if (/^[A-Za-z_][\w.-]*$/.test(key) && !YAML_RESERVED.test(key)) return key;
  return yamlString(key);
}

function yamlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function keyText(node: unknown): string | undefined {
  return isScalar(node) ? String(node.value) : undefined;
}

/** Fin de la ligne qui contient l'offset (avant `\r\n` / `\n`). */
function lineEnd(text: string, offset: number): number {
  // Un bloc `|` se termine après son dernier saut de ligne : on reste sur sa dernière ligne.
  let from = offset;
  if (from > 0 && text[from - 1] === '\n') from--;
  let end = text.indexOf('\n', from);
  if (end < 0) end = text.length;
  return end > 0 && text[end - 1] === '\r' ? end - 1 : end;
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

export function yamlInsertion(text: string, key: string, value: string): Insertion | undefined {
  const doc = parseDocument(text, { logLevel: 'silent' });
  if (doc.errors.length > 0) return undefined;
  const nl = eol(text);
  const entry = (k: string) => `${yamlKey(k)}: ${yamlString(value)}`;

  // Descente dans les tables en bloc dont la clé préfixe le reste de la clé.
  let map: YAMLMap | undefined = isMap(doc.contents) ? doc.contents : undefined;
  let rest = key;
  let depth = 0;
  while (map) {
    let next: { map: YAMLMap; rest: string } | undefined;
    for (const pair of map.items) {
      const k = keyText(pair.key);
      if (k === undefined || !rest.startsWith(`${k}.`) || !isMap(pair.value) || pair.value.flow) continue;
      if (!next || k.length > rest.length - next.rest.length - 1) next = { map: pair.value, rest: rest.slice(k.length + 1) };
    }
    if (!next) break;
    map = next.map;
    rest = next.rest;
    depth++;
  }

  if (depth === 0 || !map || map.items.length === 0) {
    // Racine : à la fin du fichier.
    if (text.trim() === '') return { offset: text.length, text: `${entry(key)}${nl}` };
    const sep = text.endsWith('\n') ? '' : nl;
    return { offset: text.length, text: `${sep}${entry(key)}${nl}` };
  }
  const first = map.items[0]!.key as YamlNode;
  const last = map.items[map.items.length - 1]!;
  const firstOffset = first.range?.[0] ?? 0;
  const indent = text.slice(lineStart(text, firstOffset), firstOffset);
  const lastEnd = (last.value as YamlNode | null)?.range?.[1] ?? (last.key as YamlNode).range?.[1] ?? firstOffset;
  return { offset: lineEnd(text, lastEnd), text: `${nl}${indent}${entry(rest)}` };
}

// ---------------------------------------------------------------------------------------------
// XLIFF

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Identifiant court et stable, comme les ID générés par XliffFileDumper. */
function unitId(key: string): string {
  return createHash('sha1').update(key).digest('base64url').slice(0, 7);
}

function indentOf(text: string, offset: number): string {
  return /^[ \t]*/.exec(text.slice(lineStart(text, offset)))![0];
}

/** Pas d'indentation du fichier : tabulation, ou plus petite indentation non nulle (4 par défaut). */
function indentStep(text: string): string {
  const indents = [...text.matchAll(/^([ \t]+)</gm)].map((m) => m[1]!);
  if (indents.some((i) => i.includes('\t'))) return '\t';
  const smallest = Math.min(...indents.map((i) => i.length));
  return ' '.repeat(Number.isFinite(smallest) ? smallest : 4);
}

export function xliffInsertion(text: string, key: string, value: string): Insertion | undefined {
  const nl = eol(text);
  const v2 = /urn:oasis:names:tc:xliff:document:2\.0|<xliff[^>]*version="2\.0"/.test(text);
  const [unit, container] = v2 ? ['unit', 'file'] : ['trans-unit', 'body'];
  const id = unitId(key);

  const lines = (indent: string, step: string): string[] =>
    v2
      ? [
          `${indent}<unit id="${id}" name="${xml(key)}">`,
          `${indent}${step}<segment>`,
          `${indent}${step}${step}<source>${xml(key)}</source>`,
          `${indent}${step}${step}<target>${xml(value)}</target>`,
          `${indent}${step}</segment>`,
          `${indent}</unit>`,
        ]
      : [
          `${indent}<trans-unit id="${id}" resname="${xml(key)}">`,
          `${indent}${step}<source>${xml(key)}</source>`,
          `${indent}${step}<target>${xml(value)}</target>`,
          `${indent}</trans-unit>`,
        ];

  const lastClose = text.lastIndexOf(`</${unit}>`);
  if (lastClose >= 0) {
    const indent = indentOf(text, lastClose);
    const open = text.lastIndexOf(`<${unit}`, lastClose);
    // Pas d'indentation : celle du premier enfant de l'unité, relative à l'unité.
    const child = /\n([ \t]*)</.exec(text.slice(open, lastClose))?.[1];
    const step = child !== undefined && child.length > indent.length ? child.slice(indent.length) : '    ';
    const end = lastClose + `</${unit}>`.length;
    return { offset: end, text: nl + lines(indent, step).join(nl) };
  }
  const closeContainer = text.lastIndexOf(`</${container}>`);
  if (closeContainer < 0) return undefined;
  const parentIndent = indentOf(text, closeContainer);
  const step = indentStep(text);
  return { offset: lineStart(text, closeContainer), text: lines(parentIndent + step, step).join(nl) + nl };
}
