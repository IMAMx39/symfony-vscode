// Blocs Twig : complétion du nom dans `{% block | %}` (blocs des templates parents) et dans
// `block('…')` ; définition (bloc surchargé du parent, bloc rendu par `block()`).
// Parents : `{% extends %}`, puis récursivement les leurs ; `{% use %}` apporte les blocs d'un
// template « trait » ; dans `{% embed 'x' %}…{% endembed %}`, le parent est x.

import { type CompletionItem, CompletionItemKind, type LocationLink, type Position, type Range } from 'vscode-languageserver';
import type { Node, Tree } from 'web-tree-sitter';
import { normalizeTemplateName } from '../index/templateIndex';
import type { ParsedDocument } from '../parsing/documents';
import { isStringNode, stringNodeAt, stringNodeReference, unterminatedStringRange } from '../parsing/stringReferences';
import { offsetAt } from '../parsing/twigScan';
import { type TwigContext, documentTemplateNames, link } from './twigContext';

export interface BlockDefinition {
  name: string;
  /** Nom logique du template qui le déclare. */
  template: string;
  path: string;
  range: Range;
}

interface Scope {
  /** Templates dont les blocs sont hérités (parents directs, `use`). */
  parents: string[];
  /** Blocs déclarés dans la portée (template, ou corps de l'embed). */
  blocks: Array<{ name: string; node: Node }>;
}

/** Profondeur maximale de la chaîne d'héritage (protection contre les cycles non détectés). */
const MAX_DEPTH = 20;

function nodeRange(node: Node): Range {
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column },
    end: { line: node.endPosition.row, character: node.endPosition.column },
  };
}

function statementTag(statement: Node | null | undefined): string | undefined {
  return statement?.type === 'tag_statement' ? statement.namedChildren[0]?.text : undefined;
}

/** Noms de templates statiques d'une balise (`'x'`, `['a', 'b']`, `c ? 'a' : 'b'`). */
function templateNames(statement: Node): string[] {
  const out: string[] = [];
  for (const child of statement.namedChildren.slice(1)) {
    if (!child) continue;
    const strings = isStringNode(child) ? [child] : ['array', 'ternary_expression'].includes(child.type) ? child.namedChildren : [];
    for (const s of strings) {
      if (!s || !isStringNode(s)) continue;
      const ref = stringNodeReference(s);
      if (!ref.dynamic && ref.name !== '') out.push(normalizeTemplateName(ref.name));
    }
    if (out.length > 0) break;
  }
  return out;
}

/**
 * Portée de blocs à l'offset : le corps de l'embed le plus intérieur qui le contient, sinon le
 * template. Sans offset : le template.
 */
function scopeAt(root: Node, offset?: number): Scope {
  const template: Scope = { parents: [], blocks: [] };
  // Priorité : blocs du template, puis des templates « trait » (`use`), puis du parent.
  const uses: string[] = [];
  const extended: string[] = [];
  const stack: Array<Scope & { start: number }> = [];
  let found: Scope | undefined;
  for (const directive of root.namedChildren) {
    if (!directive) continue;
    const statement = directive.namedChildren[0];
    const tag = statementTag(statement);
    if (!statement || !tag) continue;
    const current = stack.at(-1) ?? template;
    if (tag === 'embed') {
      stack.push({ parents: templateNames(statement), blocks: [], start: directive.endIndex });
    } else if (tag === 'endembed') {
      const frame = stack.pop();
      if (frame && offset !== undefined && offset >= frame.start && offset <= directive.startIndex && !found) found = frame;
    } else if (tag === 'block') {
      const name = statement.namedChildren[1];
      if (name) current.blocks.push({ name: name.text, node: name });
    } else if (stack.length === 0 && tag === 'extends') {
      extended.push(...templateNames(statement));
    } else if (stack.length === 0 && tag === 'use') {
      uses.push(...templateNames(statement));
    }
  }
  template.parents = [...uses, ...extended];
  // Embed non fermé contenant le curseur.
  if (!found && offset !== undefined) found = stack.findLast((f) => offset >= f.start);
  return found ?? template;
}

/** Blocs hérités par une portée, du plus proche au plus lointain (premier = celui qui s'applique). */
async function inheritedBlocks(ctx: TwigContext, parents: readonly string[], visited = new Set<string>(), depth = 0): Promise<BlockDefinition[]> {
  const out: BlockDefinition[] = [];
  if (depth > MAX_DEPTH) return out;
  for (const name of parents) {
    const file = ctx.templates.resolve(name)[0]?.path;
    if (!file || visited.has(file)) continue;
    visited.add(file);
    let tree: Tree;
    try {
      tree = ctx.parsers.parse('twig', await ctx.readText(file));
    } catch {
      continue;
    }
    let scope: Scope;
    try {
      scope = scopeAt(tree.rootNode);
      for (const b of scope.blocks) out.push({ name: b.name, template: name, path: file, range: nodeRange(b.node) });
    } finally {
      tree.delete();
    }
    out.push(...(await inheritedBlocks(ctx, scope.parents, visited, depth + 1)));
  }
  return out;
}

function nearestFirst(blocks: readonly BlockDefinition[]): BlockDefinition[] {
  const seen = new Set<string>();
  return blocks.filter((b) => !seen.has(b.name) && seen.add(b.name));
}

/** Blocs du document lui-même, comme définitions. */
function ownDefinitions(ctx: TwigContext, doc: ParsedDocument, scope: Scope): BlockDefinition[] {
  if (!doc.path) return [];
  const template = documentTemplateNames(ctx, doc)[0] ?? '';
  return scope.blocks.map((b) => ({ name: b.name, template, path: doc.path!, range: nodeRange(b.node) }));
}

// ---------------------------------------------------------------------------------------------
// Contextes

/** `{% block nom %}` : le nom sous le curseur. */
function blockTagNameAt(doc: ParsedDocument, position: Position): Node | undefined {
  const node = doc.tree.rootNode.descendantForPosition({ row: position.line, column: position.character });
  if (!node) return undefined;
  const statement = node.parent;
  if (node.type !== 'variable' || statementTag(statement) !== 'block' || statement!.namedChildren[1]?.id !== node.id) return undefined;
  return node;
}

/** Chaîne premier argument de `block('…')`. */
function blockFunctionStringAt(doc: ParsedDocument, position: Position): Node | undefined {
  const str = stringNodeAt(doc, position);
  const argument = str?.parent?.parent;
  const call = argument?.parent?.parent;
  if (str?.parent?.type !== 'argument_value' || call?.type !== 'function_call') return undefined;
  if (call.namedChildren[0]?.text !== 'block' || argument!.parent!.namedChildren[0]?.id !== argument!.id) return undefined;
  return str;
}

const UNTERMINATED_BLOCK_FUNCTION = [/\bblock\s*\(\s*(['"])([^'"]*)$/];

function blockItems(blocks: readonly BlockDefinition[], range: Range): CompletionItem[] {
  return blocks.map((b, i) => ({
    label: b.name,
    kind: CompletionItemKind.Module,
    detail: b.template,
    sortText: String(i).padStart(4, '0'),
    textEdit: { range, newText: b.name },
  }));
}

/** Complétion du nom d'un bloc à surcharger (`{% block | %}`), `range` = mot en cours. */
export async function blockTagCompletion(ctx: TwigContext, doc: ParsedDocument, position: Position, range: Range): Promise<CompletionItem[]> {
  const scope = scopeAt(doc.tree.rootNode, offsetAt(doc.text, position));
  // Blocs déjà surchargés dans la portée (sauf celui qu'on est en train d'écrire).
  const defined = new Set(scope.blocks.filter((b) => b.node.startPosition.row !== position.line).map((b) => b.name));
  const inherited = nearestFirst(await inheritedBlocks(ctx, scope.parents)).filter((b) => !defined.has(b.name));
  return blockItems(inherited, range);
}

/** Complétion dans `block('…')` : blocs du template et de ses parents. */
export async function blockFunctionCompletion(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  if (doc.grammar !== 'twig') return null;
  const str = blockFunctionStringAt(doc, position);
  const range = str ? stringNodeReference(str).range : unterminatedStringRange(doc, position, UNTERMINATED_BLOCK_FUNCTION);
  if (!range) return null;
  const scope = scopeAt(doc.tree.rootNode, offsetAt(doc.text, position));
  const blocks = nearestFirst([...ownDefinitions(ctx, doc, scope), ...(await inheritedBlocks(ctx, scope.parents))]);
  return blockItems(blocks, range);
}

/** Définition : bloc surchargé (parent le plus proche) ou bloc rendu par `block('…')`. */
export async function blockDefinition(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  if (doc.grammar !== 'twig') return null;
  const tagName = blockTagNameAt(doc, position);
  const str = tagName ? undefined : blockFunctionStringAt(doc, position);
  if (!tagName && !str) return null;
  const offset = offsetAt(doc.text, position);
  const scope = scopeAt(doc.tree.rootNode, offset);
  const name = tagName ? tagName.text : stringNodeReference(str!).name;
  const origin = tagName ? nodeRange(tagName) : stringNodeReference(str!).range;
  const candidates = [...(tagName ? [] : ownDefinitions(ctx, doc, scope)), ...(await inheritedBlocks(ctx, scope.parents))];
  const target = candidates.find((b) => b.name === name);
  return target ? [link(origin, target.path, target.range)] : null;
}
