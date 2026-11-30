// Détection des noms de templates dans un document (PHP ou Twig), partagée par la
// complétion, la définition et les diagnostics. Les contextes sont décrits par les
// requêtes parsing/queries/<grammaire>/template-*.scm (capture @template = la chaîne).

import type { Position, Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import type { TemplateIndex } from '../index/templateIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { GrammarName, Parsers } from '../parsing/parsers';

export interface TemplateReference {
  /** Nom tel qu'écrit (sans guillemets). */
  name: string;
  /** Plage du contenu de la chaîne, guillemets exclus. */
  range: Range;
  /** Chaîne interpolée (`"x/#{y}"`, `"x/$y"`) : le nom n'est pas connu statiquement. */
  dynamic: boolean;
}

/** Ce dont les fonctionnalités « templates » ont besoin. */
export interface TemplateContext {
  parsers: Parsers;
  index: TemplateIndex;
  projectRoot: string;
  /** vendor/ lu : les namespaces de bundles sont connus (sinon on ne signale pas un namespace inconnu). */
  vendorAvailable: boolean;
}

const QUERIES: Partial<Record<GrammarName, readonly string[]>> = {
  php: ['template-call', 'template-attribute'],
  twig: ['template-tag', 'template-function'],
};

/** Nœuds autorisés dans une chaîne pour qu'elle reste statique. */
const STATIC_STRING_CHILDREN = new Set(['string_content', 'escape_sequence', '"', "'"]);

function isDynamic(node: Node): boolean {
  if (node.type === 'string') return false; // chaîne simple : jamais interpolée
  return node.children.some((c) => c !== null && !STATIC_STRING_CHILDREN.has(c.type));
}

function toReference(node: Node): TemplateReference {
  // Les guillemets font un caractère : le contenu va de start+1 à end-1 (colonnes UTF-16).
  return {
    name: node.text.slice(1, -1),
    range: {
      start: { line: node.startPosition.row, character: node.startPosition.column + 1 },
      end: { line: node.endPosition.row, character: Math.max(node.endPosition.column - 1, 0) },
    },
    dynamic: isDynamic(node),
  };
}

/**
 * Références de templates du document, dans l'ordre du texte. Avec `around`, seules les
 * lignes autour de cette position sont interrogées (requêtes de complétion / définition).
 */
export function findTemplateReferences(parsers: Parsers, doc: ParsedDocument, around?: Position): TemplateReference[] {
  const range = around
    ? { startPosition: { row: around.line, column: 0 }, endPosition: { row: around.line + 1, column: 0 } }
    : undefined;
  const seen = new Set<number>();
  const nodes: Node[] = [];
  for (const queryName of QUERIES[doc.grammar] ?? []) {
    const query = parsers.query(doc.grammar, queryName);
    if (!query) continue;
    for (const capture of query.captures(doc.tree.rootNode, range)) {
      if (capture.name !== 'template' || seen.has(capture.node.id)) continue;
      seen.add(capture.node.id);
      nodes.push(capture.node);
    }
  }
  return nodes.sort((a, b) => a.startIndex - b.startIndex).map(toReference);
}

function contains(range: Range, pos: Position): boolean {
  const afterStart =
    pos.line > range.start.line || (pos.line === range.start.line && pos.character >= range.start.character);
  const beforeEnd = pos.line < range.end.line || (pos.line === range.end.line && pos.character <= range.end.character);
  return afterStart && beforeEnd;
}

/** Référence dont le contenu contient la position (bornes incluses), ou undefined. */
export function templateReferenceAt(
  parsers: Parsers,
  doc: ParsedDocument,
  position: Position,
): TemplateReference | undefined {
  return findTemplateReferences(parsers, doc, position).find((r) => contains(r.range, position));
}
