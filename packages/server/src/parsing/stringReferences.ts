// Chaînes littérales repérées par des requêtes tree-sitter (noms de templates, de routes…).
// Chaque requête capture la chaîne sous un nom donné (@template, @route) et, au besoin, son
// contexte (@method, @object, @function) ; ces captures annexes sont renvoyées avec la référence.

import type { Position, Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import type { ParsedDocument } from './documents';
import type { Parsers } from './parsers';

export interface StringReference {
  /** Contenu tel qu'écrit (sans guillemets). */
  name: string;
  /** Plage du contenu, guillemets exclus (colonnes UTF-16). */
  range: Range;
  /** Chaîne interpolée (`"x/#{y}"`, `"x/$y"`) : valeur inconnue statiquement. */
  dynamic: boolean;
  /** Texte des autres captures du motif (`method`, `object`, `function`…). */
  context: Record<string, string>;
}

/** Nœuds autorisés dans une chaîne interpolable pour qu'elle reste statique. */
const STATIC_STRING_CHILDREN = new Set(['string_content', 'escape_sequence', '"', "'"]);

/** Chaînes entre guillemets (PHP, Twig, YAML) ; les autres (scalaire YAML nu) n'en ont pas. */
const QUOTED = new Set(['string', 'encapsed_string', 'interpolated_string', 'single_quote_scalar', 'double_quote_scalar']);

function isDynamic(node: Node): boolean {
  // Seules les chaînes PHP "…" et Twig "…" sont interpolables.
  if (node.type !== 'encapsed_string' && node.type !== 'interpolated_string') return false;
  return node.children.some((c) => c !== null && !STATIC_STRING_CHILDREN.has(c.type));
}

function contentRange(node: Node): Range {
  // Les guillemets font un caractère : le contenu va de start+1 à end-1.
  const q = QUOTED.has(node.type) ? 1 : 0;
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column + q },
    end: { line: node.endPosition.row, character: Math.max(node.endPosition.column - q, 0) },
  };
}

function contentText(node: Node): string {
  return QUOTED.has(node.type) ? node.text.slice(1, -1) : node.text;
}

/** Position d'un offset (UTF-16) du texte d'un nœud. */
export function positionInNode(node: Node, offset: number): Position {
  const before = node.text.slice(0, offset);
  const newline = before.lastIndexOf('\n');
  return newline < 0
    ? { line: node.startPosition.row, character: node.startPosition.column + offset }
    : { line: node.startPosition.row + before.split('\n').length - 1, character: offset - newline - 1 };
}

/** Offset (UTF-16) d'une position dans le texte d'un nœud ; -1 si hors du nœud. */
export function offsetInNode(node: Node, position: Position): number {
  const lines = node.text.split('\n');
  const row = position.line - node.startPosition.row;
  if (row < 0 || row >= lines.length) return -1;
  let offset = 0;
  for (let i = 0; i < row; i++) offset += lines[i]!.length + 1;
  const column = row === 0 ? position.character - node.startPosition.column : position.character;
  if (column < 0 || column > lines[row]!.length) return -1;
  return offset + column;
}

/** Nœud chaîne (PHP ou Twig) qui contient la position, s'il y en a un. */
export function stringNodeAt(doc: ParsedDocument, position: Position): Node | undefined {
  let node: Node | null = doc.tree.rootNode.descendantForPosition({ row: position.line, column: position.character });
  for (let depth = 0; node && depth < 4; depth++, node = node.parent) {
    if (isStringNode(node)) return node;
  }
  return undefined;
}

/** Littéral chaîne PHP ou Twig. */
export function isStringNode(node: Node): boolean {
  return node.type === 'string' || node.type === 'encapsed_string' || node.type === 'interpolated_string';
}

/** Contenu, plage (guillemets exclus) et caractère dynamique d'un nœud chaîne. */
export function stringNodeReference(node: Node): Omit<StringReference, 'context'> {
  return { name: contentText(node), range: contentRange(node), dynamic: isDynamic(node) };
}

/**
 * Chaînes capturées sous `capture` par les requêtes `queryNames` de la grammaire du document,
 * dans l'ordre du texte. Avec `around`, seule la ligne de cette position est interrogée.
 */
export function findStringReferences(
  parsers: Parsers,
  doc: ParsedDocument,
  queryNames: readonly string[],
  capture: string,
  around?: Position,
): StringReference[] {
  const range = around
    ? { startPosition: { row: around.line, column: 0 }, endPosition: { row: around.line + 1, column: 0 } }
    : undefined;
  const found = new Map<number, { node: Node; context: Record<string, string> }>();
  for (const queryName of queryNames) {
    const query = parsers.query(doc.grammar, queryName);
    if (!query) continue;
    for (const match of query.matches(doc.tree.rootNode, range)) {
      const target = match.captures.find((c) => c.name === capture);
      if (!target || found.has(target.node.id)) continue;
      const context: Record<string, string> = {};
      for (const c of match.captures) if (c.name !== capture) context[c.name] = c.node.text;
      found.set(target.node.id, { node: target.node, context });
    }
  }
  return [...found.values()]
    .sort((a, b) => a.node.startIndex - b.node.startIndex)
    .map(({ node, context }) => ({ name: contentText(node), range: contentRange(node), dynamic: isDynamic(node), context }));
}

export function rangeContains(range: Range, pos: Position): boolean {
  const afterStart =
    pos.line > range.start.line || (pos.line === range.start.line && pos.character >= range.start.character);
  const beforeEnd = pos.line < range.end.line || (pos.line === range.end.line && pos.character <= range.end.character);
  return afterStart && beforeEnd;
}

/**
 * Repli textuel quand la chaîne n'est pas encore fermée (`path('|`) : tree-sitter produit alors
 * un nœud ERROR et les requêtes ne trouvent rien. Chaque motif doit se terminer par
 * `(['"])([^'"]*)$` : guillemet ouvrant puis texte déjà tapé.
 */
export function unterminatedStringRange(doc: ParsedDocument, position: Position, patterns: readonly RegExp[]): Range | undefined {
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  const before = line.slice(0, position.character);
  for (const re of patterns) {
    const m = re.exec(before);
    if (!m) continue;
    const quote = m[m.length - 2]!;
    const typed = m[m.length - 1]!;
    // Le contenu va jusqu'au guillemet fermant s'il existe plus loin sur la ligne.
    const closing = line.indexOf(quote, position.character);
    return {
      start: { line: position.line, character: position.character - typed.length },
      end: { line: position.line, character: closing >= 0 ? closing : position.character },
    };
  }
  return undefined;
}
