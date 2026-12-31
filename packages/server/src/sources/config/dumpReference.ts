// Lecture de `bin/console config:dump-reference <alias> --format=yaml` (YamlReferenceDumper) :
// une option par ligne, indentée de 4 espaces par niveau, valeur = défaut ; commentaires
//   - avant la clé : documentation, blocs `Default:` / `Example:` / `Examples:`, `Prototype[: info]`
//     (la clé qui suit est le prototype de son parent : `name:` d'un tableau à clés libres) ;
//   - avant `-` : élément de liste (`Prototype` : forme des éléments) ;
//   - en fin de ligne : `Required`, `Deprecated (…)`, `Example: …`, `One of "a"; "b"`.
// Analyse ligne à ligne : la bibliothèque yaml fusionne le commentaire de fin de ligne d'une clé
// avec ceux de son premier enfant.

import type { ConfigNode } from './configTree';

/** Alias des extensions listées par `config:dump-reference` sans argument (sur stderr). */
export function parseExtensionAliases(output: string): string[] {
  return [...output.matchAll(/^\s+\S+Bundle\s+(\w+)\s*$/gm)].map((m) => m[1]!);
}

/** Sépare `valeur # commentaire` (le `#` n'est pas dans une chaîne). */
function splitComment(rest: string): { value: string; comment?: string } {
  let quote: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(rest[i - 1]!))) {
      return { value: rest.slice(0, i).trim(), comment: rest.slice(i + 1).trim() };
    }
  }
  return { value: rest.trim() };
}

function typesOf(value: string): string[] {
  if (value === '' || value === '~' || value === 'null') return [];
  if (value === 'true' || value === 'false') return ['bool'];
  if (/^-?\d+$/.test(value)) return ['int'];
  if (/^-?\d+\.\d+$/.test(value)) return ['float'];
  if (value === '[]' || value === '{}') return [];
  return ['scalar'];
}

/** Commentaire de fin de ligne : éléments séparés par `, ` (Required, Deprecated (…), Example, One of). */
function applyTrailing(node: ConfigNode, comment: string | undefined): void {
  if (!comment) return;
  const next = '(?=, (?:Required|Deprecated \\(|Example: |One of )|$)';
  if (new RegExp(`(?:^|, )Required${next}`).test(comment)) node.required = true;
  const deprecated = new RegExp(`(?:^|, )Deprecated \\(([\\s\\S]*?)\\)${next}`).exec(comment);
  if (deprecated) node.deprecated = deprecated[1]!;
  const example = new RegExp(`(?:^|, )Example: ([\\s\\S]*?)${next}`).exec(comment);
  if (example) node.example = example[1]!;
  const oneOf = new RegExp(`(?:^|, )One of ([\\s\\S]*?)${next}`).exec(comment);
  if (oneOf) node.values = oneOf[1]!.split('; ').map((v) => v.replace(/^"([\s\S]*)"$/, '$1'));
}

/** Commentaires avant une clé : documentation (hors blocs Default/Example) et marque Prototype. */
function readComments(lines: readonly string[]): { doc?: string; prototype: boolean } {
  const docs: string[] = [];
  let prototype = false;
  let skipping = false;
  for (const line of lines) {
    if (line === '') {
      skipping = false;
      continue;
    }
    if (skipping) continue;
    if (/^(?:Default|Examples?):/.test(line)) {
      skipping = true;
      continue;
    }
    const proto = /^Prototype(?:: ([\s\S]*))?$/.exec(line);
    if (proto) {
      prototype = true;
      if (proto[1]) docs.push(proto[1]);
      continue;
    }
    docs.push(line);
  }
  return { ...(docs.length > 0 ? { doc: docs.join(' ') } : {}), prototype };
}

interface Frame {
  indent: number;
  node: ConfigNode;
}

/** Arbre des options d'un dump YAML ; undefined si le texte n'en est pas un. */
export function parseDumpReference(text: string): { alias: string; node: ConfigNode } | undefined {
  let alias: string | undefined;
  let rootNode: ConfigNode | undefined;
  const stack: Frame[] = [];
  let pending: string[] = [];

  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '') {
      if (pending.length > 0) pending.push('');
      continue;
    }
    // Avertissement PHP écrit avant le YAML (php.ini : module chargé deux fois…).
    if (alias === undefined && /^(?:PHP )?(?:Warning|Notice|Deprecated): /.test(raw)) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();

    if (line.startsWith('#')) {
      if (alias !== undefined) pending.push(line.replace(/^#\s?/, '').trimEnd());
      continue;
    }

    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop();
    const parent = stack[stack.length - 1];

    if (line === '-' || line.startsWith('- ')) {
      // Élément de liste : prototype (forme des éléments) ou valeur par défaut.
      if (parent && readComments(pending).prototype && line === '-') {
        parent.node.prototypeKind = 'list';
        parent.node.prototype = { types: [] };
        stack.push({ indent, node: parent.node.prototype });
      }
      pending = [];
      continue;
    }

    const m = /^('[^']*'|"[^"]*"|[^\s:#][^:]*?):(?:\s+([\s\S]*))?$/.exec(line);
    if (!m) {
      pending = [];
      continue;
    }
    const key = m[1]!.replace(/^(['"])([\s\S]*)\1$/, '$2');
    const { value, comment } = splitComment(m[2] ?? '');
    const comments = readComments(pending);
    pending = [];

    const node: ConfigNode = { types: typesOf(value) };
    if (value !== '' && value !== '~') node.default = value;
    if (comments.doc) node.doc = comments.doc;
    applyTrailing(node, comment);

    if (!parent) {
      if (indent !== 0 || alias !== undefined) continue;
      alias = key;
      rootNode = node;
      delete rootNode.default;
    } else if (comments.prototype) {
      parent.node.prototypeKind = 'map';
      parent.node.prototype = node;
    } else {
      (parent.node.children ??= new Map()).set(key, node);
    }
    stack.push({ indent, node });
  }
  return alias !== undefined && rootNode ? { alias, node: rootNode } : undefined;
}
