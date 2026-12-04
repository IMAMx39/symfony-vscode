// Modifications minimales d'un catalogue de traduction, sans réécrire le fichier (commentaires et
// mise en forme gardés) :
//   - ajout d'une clé (code action « Ajouter la clé », gestionnaire de traductions)
//       YAML  : sous la table existante la plus profonde qui préfixe la clé (`home:` pour
//               `home.intro`), sinon à la racine ;
//       XLIFF : après la dernière unité (1.2 : trans-unit ; 2.0 : unit/segment) ;
//   - modification d'une valeur (gestionnaire de traductions)
//       YAML  : le scalaire seul, style de guillemets gardé si possible ;
//       XLIFF : le contenu du <target> de l'unité (ajouté après <source> s'il manque).

import { createHash } from 'node:crypto';
import { type Node as YamlNode, type Pair, type YAMLMap, isMap, isScalar, isSeq, parseDocument } from 'yaml';

export interface Insertion {
  /** Offset (UTF-16) dans le texte. */
  offset: number;
  text: string;
}

/** Remplacement de `length` caractères à partir de `offset` (UTF-16). */
export interface Replacement {
  offset: number;
  length: number;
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

/** La valeur peut rester un scalaire nu : relue telle quelle (ni nombre, ni booléen, ni commentaire…). */
function isPlainSafe(value: string): boolean {
  if (value === '' || value !== value.trim() || /[\n\r\t]/.test(value) || YAML_RESERVED.test(value)) return false;
  const doc = parseDocument(`k: ${value}\n`, { logLevel: 'silent' });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return false;
  const node = doc.contents.items[0]?.value;
  return isScalar(node) && node.type === 'PLAIN' && node.value === value;
}

/** Texte YAML de la valeur, dans le style d'origine si possible. */
function yamlValueText(value: string, style: string | undefined): string {
  // Guillemets doubles : JSON est un sous-ensemble valide (échappements \n, \", \\).
  if (/[\n\r\t]/.test(value) || style === 'QUOTE_DOUBLE') return JSON.stringify(value);
  if (style !== 'QUOTE_SINGLE' && isPlainSafe(value)) return value;
  return yamlString(value);
}

/** Paire feuille d'une clé aplatie (`home.title` → `home: { title: … }`, ou `'home.title': …`). */
function findLeaf(node: unknown, rest: string): Pair | undefined {
  if (!isMap(node)) return undefined;
  for (const pair of node.items) {
    const k = keyText(pair.key);
    if (k === undefined) continue;
    if (k === rest && !isMap(pair.value) && !isSeq(pair.value)) return pair;
    if (rest.startsWith(`${k}.`)) {
      const found = findLeaf(pair.value, rest.slice(k.length + 1));
      if (found) return found;
    }
  }
  return undefined;
}

/** Remplacement de la valeur d'une clé existante ; undefined si absente ou YAML invalide. */
export function yamlValueReplacement(text: string, key: string, value: string): Replacement | undefined {
  const doc = parseDocument(text, { logLevel: 'silent' });
  if (doc.errors.length > 0) return undefined;
  const pair = findLeaf(doc.contents, key);
  if (!pair) return undefined;
  const node = pair.value;
  if (node === null || node === undefined) {
    // `clé:` sans valeur ni nœud : après les deux-points.
    const keyEnd = (pair.key as YamlNode).range?.[1];
    const colon = keyEnd === undefined ? -1 : text.indexOf(':', keyEnd);
    return colon < 0 ? undefined : { offset: colon + 1, length: 0, text: ` ${yamlValueText(value, undefined)}` };
  }
  if (!isScalar(node) || !node.range) return undefined;
  const [start, end] = node.range;
  if (start === end) return { offset: start, length: 0, text: ` ${yamlValueText(value, undefined)}` };
  const block = node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED';
  // Un bloc `|` inclut ses sauts de ligne finaux : ils restent.
  const trail = block ? /\s*$/.exec(text.slice(start, end))![0] : '';
  return { offset: start, length: end - start, text: yamlValueText(value, block ? undefined : node.type) + trail };
}

// ---------------------------------------------------------------------------------------------
// XLIFF

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Texte d'élément XML : `"` n'a pas besoin d'être échappé. */
function xmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescapeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, c: string) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;'))
    .replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_m, e: string) => {
      const named: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
      if (e[0] !== '#') return named[e.toLowerCase()]!;
      return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    });
}

function xmlAttribute(attributes: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
  return m ? unescapeXml(m[1] ?? m[2] ?? '') : undefined;
}

/**
 * Remplacement du contenu du <target> de l'unité de la clé (resname en 1.2, name en 2.0, sinon le
 * texte de <source>, comme XliffFileLoader ; la dernière unité gagne). <target/> vide : rempli ;
 * absent : ajouté après <source>. Undefined si la clé n'a pas d'unité.
 */
export function xliffTargetReplacement(text: string, key: string, value: string): Replacement | undefined {
  const v2 = /urn:oasis:names:tc:xliff:document:2\.0|<xliff[^>]*version="2\.0"/.test(text);
  const tag = v2 ? 'unit' : 'trans-unit';
  const unitRe = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, 'g');
  let found: { body: string; bodyStart: number } | undefined;
  for (const m of text.matchAll(unitRe)) {
    const body = m[2]!;
    const source = /<source\b[^>]*>([\s\S]*?)<\/source>/.exec(body);
    const name = xmlAttribute(m[1]!, v2 ? 'name' : 'resname') ?? (source ? unescapeXml(source[1]!) : undefined);
    if (name === key) found = { body, bodyStart: m.index + tag.length + 1 + m[1]!.length + 1 };
  }
  if (!found) return undefined;
  const { body, bodyStart } = found;
  const target = /<target\b([^>]*?)(\/>|>([\s\S]*?)<\/target>)/.exec(body);
  if (target) {
    const attributes = target[1]!;
    if (target[2] === '/>') {
      return { offset: bodyStart + target.index, length: target[0].length, text: `<target${attributes.trimEnd()}>${xmlText(value)}</target>` };
    }
    return { offset: bodyStart + target.index + '<target'.length + attributes.length + 1, length: target[3]!.length, text: xmlText(value) };
  }
  const source = /<source\b[^>]*>[\s\S]*?<\/source>/.exec(body);
  if (!source) return undefined;
  const sourceStart = bodyStart + source.index;
  return { offset: sourceStart + source[0].length, length: 0, text: `${eol(text)}${indentOf(text, sourceStart)}<target>${xmlText(value)}</target>` };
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
