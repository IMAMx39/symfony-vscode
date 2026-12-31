// Paramètres de route dans path('x', {…}) / url() (Twig) et generateUrl('x', [...]) /
// redirectToRoute() / $router->generate() (PHP) : complétion des clés, diagnostic des paramètres
// requis absents. Seuls les littéraux (hash Twig, tableau PHP) aux clés statiques sont analysés.

import {
  type CompletionItem,
  CompletionItemKind,
  type Diagnostic,
  DiagnosticSeverity,
  type Position,
  type Range,
} from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import { t } from '../i18n';
import { type RouteInfo, type RouteParameter, routeParameters } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { stringNodeAt, stringNodeReference } from '../parsing/stringReferences';
import { literalKeys, twigPositional } from '../parsing/literalKeys';
import { argument, phpArguments } from '../sources/php/phpArguments';
import { type RouteContext, isCertainRouteReference } from './routeReferences';

interface RouteCall {
  name: string;
  range: Range;
  /** Le nom est statique et l'appel est bien une génération d'URL. */
  certain: boolean;
  /** Argument des paramètres ; undefined s'il est absent. */
  params: Node | undefined;
}

const QUERIES = { php: 'route-call', twig: 'route-function' } as const;

function paramsArgument(doc: ParsedDocument, routeNode: Node): Node | undefined {
  if (doc.grammar === 'php') {
    const args = routeNode.parent?.parent; // chaîne → argument → arguments
    return args?.type === 'arguments' ? argument(phpArguments(args), 1, 'parameters') : undefined;
  }
  const args = routeNode.parent?.parent?.parent; // chaîne → argument_value → argument → arguments
  return args?.type === 'arguments' ? twigPositional(args)[1] : undefined;
}

function findRouteCalls(ctx: RouteContext, doc: ParsedDocument): RouteCall[] {
  if (doc.grammar !== 'php' && doc.grammar !== 'twig') return [];
  const query = ctx.parsers.query(doc.grammar, QUERIES[doc.grammar]);
  const calls = new Map<number, RouteCall>();
  for (const match of query?.matches(doc.tree.rootNode) ?? []) {
    const node = match.captures.find((c) => c.name === 'route')?.node;
    if (!node || calls.has(node.id)) continue;
    const context: Record<string, string> = {};
    for (const c of match.captures) if (c.name !== 'route') context[c.name] = c.node.text;
    const ref = stringNodeReference(node);
    calls.set(node.id, {
      name: ref.name,
      range: ref.range,
      certain: !ref.dynamic && ref.name !== '' && isCertainRouteReference({ ...ref, context }),
      params: paramsArgument(doc, node),
    });
  }
  return [...calls.values()];
}

// ---------------------------------------------------------------------------------------------
// Diagnostic

export function routeParameterDiagnostics(ctx: RouteContext, doc: ParsedDocument): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const call of findRouteCalls(ctx, doc)) {
    if (!call.certain) continue;
    const route = ctx.routes.get(call.name);
    if (!route) continue;
    const keys = call.params ? literalKeys(call.params) : { keys: [], complete: true };
    if (!keys?.complete) continue;
    const present = new Set(keys.keys.map((k) => k.name));
    // `_locale` & co. : repris du contexte de la requête par le générateur d'URL.
    const missing = routeParameters(route)
      .filter((p) => p.required && !p.name.startsWith('_') && !present.has(p.name))
      .map((p) => p.name);
    if (missing.length === 0) continue;
    diagnostics.push({
      severity: DiagnosticSeverity.Warning,
      range: call.range,
      message:
        missing.length === 1
          ? t('Missing required parameter for route "{0}": {1}', route.name, missing[0]!)
          : t('Missing required parameters for route "{0}": {1}', route.name, missing.join(', ')),
      source: 'symfony',
      code: 'route-parameter-missing',
      data: { route: route.name, missing },
    });
  }
  return diagnostics;
}

// ---------------------------------------------------------------------------------------------
// Complétion

function before(a: { row: number; column: number }, p: Position): boolean {
  return a.row < p.line || (a.row === p.line && a.column < p.character);
}

function after(a: { row: number; column: number }, p: Position): boolean {
  return a.row > p.line || (a.row === p.line && a.column > p.character);
}

/** Strictement entre les délimiteurs du nœud. */
function inside(node: Node, p: Position): boolean {
  return before(node.startPosition, p) && after(node.endPosition, p);
}

function detail(p: RouteParameter): string {
  const base = p.required ? t('mandatory') : t('optional (default {0})', String(p.default));
  return p.requirement !== undefined ? `${base}, ${t('requirement {0}', p.requirement)}` : base;
}

/** Mot (identifiant) autour de la position, sur sa ligne. */
function wordRange(doc: ParsedDocument, position: Position): { range: Range; next: string } {
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  let start = position.character;
  while (start > 0 && /\w/.test(line[start - 1]!)) start--;
  let end = position.character;
  while (end < line.length && /\w/.test(line[end]!)) end++;
  return {
    range: { start: { line: position.line, character: start }, end: { line: position.line, character: end } },
    next: line.slice(end).trimStart()[0] ?? '',
  };
}

/** Élément du littéral (array_element_initializer, hash_key/hash_value) qui contient la position. */
function elementAt(params: Node, position: Position): Node | undefined {
  for (const child of params.namedChildren) {
    if (child && !before(child.endPosition, position) && !after(child.startPosition, position)) return child;
  }
  return undefined;
}

/** Ce que la complétion insère, ou undefined si la position est une valeur. */
function insertion(doc: ParsedDocument, params: Node, position: Position): { range: Range; quoted: boolean; suffix: string } | undefined {
  const str = stringNodeAt(doc, position);
  const element = elementAt(params, position);
  if (str && params.startIndex <= str.startIndex && str.endIndex <= params.endIndex) {
    if (doc.grammar === 'php') {
      const parent = str.parent;
      if (parent?.type !== 'array_element_initializer' || parent.namedChildren[0]?.id !== str.id) return undefined;
    } else if (str.parent?.type !== 'hash_key') {
      return undefined;
    }
    return { range: stringNodeReference(str).range, quoted: true, suffix: '' };
  }
  if (doc.grammar === 'php') {
    // Après `=>` : position de valeur.
    const arrow = element?.children.find((c) => c?.type === '=>');
    if (arrow && !after(arrow.endPosition, position)) return undefined;
    const { range } = wordRange(doc, position);
    return { range, quoted: false, suffix: ' => ' };
  }
  // Twig : une valeur qui suit une clé n'est pas complétée.
  if (element?.type === 'hash_value' && element.previousNamedSibling?.type === 'hash_key') return undefined;
  const { range, next } = wordRange(doc, position);
  return { range, quoted: false, suffix: next === ':' ? '' : ': ' };
}

export function routeParameterCompletion(ctx: RouteContext, doc: ParsedDocument, position: Position): CompletionItem[] | null {
  for (const call of findRouteCalls(ctx, doc)) {
    if (!call.params || !inside(call.params, position)) continue;
    const route: RouteInfo | undefined = call.certain ? ctx.routes.get(call.name) : undefined;
    const keys = route ? literalKeys(call.params) : undefined;
    if (!route || !keys) return null;
    const edit = insertion(doc, call.params, position);
    if (!edit) return null;
    const element = elementAt(call.params, position);
    const present = new Set(keys.keys.filter((k) => k.node.id !== element?.id && !(element && k.node.parent?.id === element.id)).map((k) => k.name));
    return routeParameters(route)
      .filter((p) => !present.has(p.name))
      .map((p, i): CompletionItem => {
        const text = edit.quoted ? p.name : doc.grammar === 'php' ? `'${p.name}'${edit.suffix}` : `${p.name}${edit.suffix}`;
        return {
          label: p.name,
          kind: CompletionItemKind.Property,
          detail: detail(p),
          sortText: `${p.required ? 0 : 1}${String(i).padStart(4, '0')}`,
          filterText: p.name,
          textEdit: { range: edit.range, newText: text },
        };
      });
  }
  return null;
}
