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
import { type RouteInfo, type RouteParameter, routeParameters } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { isStringNode, stringNodeAt, stringNodeReference } from '../parsing/stringReferences';
import { argument, arrayElements, phpArguments } from '../sources/php/phpArguments';
import { type RouteContext, isCertainRouteReference } from './routeReferences';

interface RouteCall {
  name: string;
  range: Range;
  /** Le nom est statique et l'appel est bien une génération d'URL. */
  certain: boolean;
  /** Argument des paramètres ; undefined s'il est absent. */
  params: Node | undefined;
}

interface ParamKeys {
  keys: Array<{ name: string; node: Node }>;
  /** Toutes les clés sont connues (pas de clé calculée ni de décomposition). */
  complete: boolean;
}

const QUERIES = { php: 'route-call', twig: 'route-function' } as const;

/** Arguments positionnels d'un appel Twig (valeurs). */
function twigPositional(args: Node | null | undefined): Node[] {
  const values: Node[] = [];
  for (const arg of args?.namedChildren ?? []) {
    if (arg?.type !== 'argument' || arg.namedChildren.some((c) => c?.type === 'argument_name')) continue;
    const value = arg.namedChildren.find((c) => c?.type === 'argument_value')?.namedChildren[0];
    if (value) values.push(value);
  }
  return values;
}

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

function staticKey(node: Node | undefined): string | undefined {
  if (!node || !isStringNode(node)) return undefined;
  const ref = stringNodeReference(node);
  return ref.dynamic ? undefined : ref.name;
}

/** Clés d'un littéral de paramètres ; undefined si l'argument n'est pas un littéral. */
function literalKeys(params: Node): ParamKeys | undefined {
  const result: ParamKeys = { keys: [], complete: true };
  if (params.type === 'array_creation_expression') {
    for (const { key, value } of arrayElements(params)) {
      if (!key) {
        // Élément de liste (clé entière) ; `...$p` apporte des clés inconnues.
        if (value?.type === 'variadic_unpacking') result.complete = false;
        continue;
      }
      const name = staticKey(key);
      if (name !== undefined) result.keys.push({ name, node: key });
      else if (key.type !== 'integer') result.complete = false;
    }
    return result;
  }
  if (params.type === 'hash') {
    let afterKey = false;
    for (const child of params.namedChildren) {
      if (child?.type === 'hash_key') {
        afterKey = true;
        const inner = child.namedChildren[0];
        const name = inner?.type === 'name' ? inner.text : staticKey(inner ?? undefined);
        if (name !== undefined) result.keys.push({ name, node: child });
        else result.complete = false;
      } else if (child?.type === 'hash_value') {
        // Raccourci `{slug}` = `{slug: slug}`.
        if (!afterKey) {
          const inner = child.namedChildren[0];
          if (inner?.type === 'variable') result.keys.push({ name: inner.text, node: child });
          else result.complete = false;
        }
        afterKey = false;
      }
    }
    return result;
  }
  return undefined;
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
          ? `Paramètre requis manquant pour la route « ${route.name} » : ${missing[0]}`
          : `Paramètres requis manquants pour la route « ${route.name} » : ${missing.join(', ')}`,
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
  const base = p.required ? 'requis' : `facultatif (défaut ${String(p.default)})`;
  return p.requirement !== undefined ? `${base}, exigence ${p.requirement}` : base;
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
