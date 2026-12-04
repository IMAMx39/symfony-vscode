// Variables d'un template Twig :
//   - passées par le code qui le rend : `render('x', ['a' => …])`, `renderView`, `renderBlock`,
//     `$twig->render`, `TemplatedEmail::htmlTemplate('x')->context([…])`, `#[Template('x')]`
//     (tableau retourné par la méthode), `{% include 'x' with {a: …} %}`, `{% embed %}`,
//     `include('x', {a: …})`. Enregistrées avec l'usage du template dans l'index des usages ;
//   - déclarées dans le template : `{% set %}`, `{% for %}` (dans la boucle), `{% import … as m %}`,
//     arguments de `{% macro %}`, `{% props %}` d'un composant.

import type { Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import type { TemplateVariable } from '../index/usageIndex';
import type { ParsedDocument } from '../parsing/documents';
import { literalKeys, twigPositional } from '../parsing/literalKeys';
import { isStringNode, stringNodeReference } from '../parsing/stringReferences';
import { parseChain } from '../parsing/twigScan';
import { argument, phpArguments } from '../sources/php/phpArguments';
import { type ValueExpr, phpValueExpression } from '../sources/php/valueExpressions';

export type { TemplateVariable };

function nodeRange(node: Node): Range {
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column },
    end: { line: node.endPosition.row, character: node.endPosition.column },
  };
}

/** Plage du nom d'une clé de littéral (chaîne PHP ou Twig, nom de hash, raccourci `{x}`). */
function keyRange(node: Node): Range {
  if (isStringNode(node)) return stringNodeReference(node).range;
  if (node.type === 'hash_key' || node.type === 'hash_value') {
    const inner = node.namedChildren[0];
    if (inner) return keyRange(inner);
  }
  return nodeRange(node);
}

/** Valeur associée à une clé de littéral : `'a' => valeur` (PHP), `a: valeur` ou `{a}` (Twig). */
function valueOfKey(key: Node): Node | undefined {
  if (key.type === 'hash_key') {
    const value = key.nextNamedSibling;
    return value?.type === 'hash_value' ? (value.namedChildren[0] ?? undefined) : undefined;
  }
  if (key.type === 'hash_value') return key.namedChildren[0] ?? undefined; // raccourci `{slug}`
  const element = key.parent;
  const value = element?.type === 'array_element_initializer' ? element.namedChildren.at(-1) : undefined;
  return value && value.id !== key.id ? value : undefined;
}

type ValueTyper = (value: Node) => ValueExpr | undefined;

const phpTyper: ValueTyper = (value) => phpValueExpression(value);

function twigTyper(doc: ParsedDocument): ValueTyper {
  return (value) => {
    const chain = doc.path ? parseChain(value.text) : undefined;
    return chain ? { kind: 'twig', path: doc.path!, offset: value.startIndex, chain } : undefined;
  };
}

function variablesOf(literal: Node | undefined, typer: ValueTyper): TemplateVariable[] | undefined {
  const keys = literal ? literalKeys(literal) : undefined;
  return keys?.keys.map((k) => {
    const value = valueOfKey(k.node);
    const type = value ? typer(value) : undefined;
    return { name: k.name, range: keyRange(k.node), ...(type ? { type } : {}) };
  });
}

/** Méthodes dont le tableau de variables est le 3e argument : (vue, bloc, paramètres). */
const BLOCK_RENDERERS = new Set(['renderBlock', 'renderBlockView']);

/** `->context([…])` dans la même chaîne d'appels que `->htmlTemplate('x')`. */
function emailContext(call: Node): Node | undefined {
  const contextArgument = (n: Node): Node | undefined =>
    (n.type === 'member_call_expression' || n.type === 'nullsafe_member_call_expression') && n.childForFieldName('name')?.text === 'context'
      ? phpArguments(n.childForFieldName('arguments')).positional[0]
      : undefined;
  // Après : `->htmlTemplate('x')->context([…])` (l'appel courant est l'objet du suivant).
  for (let inner: Node = call, outer = call.parent; outer?.childForFieldName('object')?.id === inner.id; inner = outer, outer = outer.parent) {
    const found = contextArgument(outer);
    if (found) return found;
  }
  // Avant : `->context([…])->htmlTemplate('x')`.
  for (let inner = call.childForFieldName('object'); inner; inner = inner.childForFieldName('object')) {
    const found = contextArgument(inner);
    if (found) return found;
  }
  return undefined;
}

/** Tableaux retournés directement par une méthode (`return [...]`), hors fonctions imbriquées. */
function returnedArrays(method: Node): Node[] {
  const body = method.childForFieldName('body');
  const arrays: Node[] = [];
  for (const ret of body?.descendantsOfType('return_statement') ?? []) {
    let nested = false;
    for (let p = ret?.parent; p && p.id !== body!.id; p = p.parent) {
      if (/^(anonymous_function|arrow_function|function_definition|method_declaration|class_declaration)/.test(p.type)) nested = true;
    }
    const value = ret?.namedChildren[0];
    if (!nested && value?.type === 'array_creation_expression') arrays.push(value);
  }
  return arrays;
}

function phpVariables(stringNode: Node): TemplateVariable[] | undefined {
  const arg = stringNode.parent;
  const args = arg?.parent;
  const owner = args?.parent;
  if (arg?.type !== 'argument' || args?.type !== 'arguments' || !owner) return undefined;

  if (owner.type === 'attribute') {
    // #[Template('x')] : tableau retourné par la méthode annotée.
    let method: Node | null = owner.parent;
    while (method && method.type !== 'method_declaration' && method.type !== 'function_definition') method = method.parent;
    if (!method) return undefined;
    const vars = returnedArrays(method).flatMap((a) => variablesOf(a, phpTyper) ?? []);
    return vars;
  }
  if (owner.type !== 'member_call_expression' && owner.type !== 'nullsafe_member_call_expression') return undefined;
  const method = owner.childForFieldName('name')?.text ?? '';
  if (method === 'htmlTemplate' || method === 'textTemplate') return variablesOf(emailContext(owner), phpTyper);
  const parsed = phpArguments(args);
  const literal = BLOCK_RENDERERS.has(method) ? argument(parsed, 2, 'parameters') : (parsed.named.get('parameters') ?? parsed.named.get('context') ?? parsed.positional[1]);
  return variablesOf(literal, phpTyper);
}

function twigVariables(doc: ParsedDocument, stringNode: Node): TemplateVariable[] | undefined {
  // include('x', {…})
  let node: Node | null = stringNode;
  while (node && node.type !== 'tag_statement' && node.type !== 'function_call') node = node.parent;
  if (!node) return undefined;
  if (node.type === 'function_call') {
    if (node.childForFieldName('name')?.text !== 'include' && node.namedChildren[0]?.text !== 'include') return undefined;
    return variablesOf(twigPositional(node.namedChildren.find((c) => c?.type === 'arguments'))[1], twigTyper(doc));
  }
  // {% include 'x' with {…} %}, {% embed 'x' with {…} %}
  const tag = node.namedChildren.find((c) => c?.type === 'tag')?.text;
  if (tag !== 'include' && tag !== 'embed') return undefined;
  const hash = node.namedChildren.find((c) => c?.type === 'hash');
  return hash ? variablesOf(hash, twigTyper(doc)) : [];
}

/**
 * Variables transmises au template désigné par la chaîne `stringNode` (nom de template d'un appel
 * de rendu) ; undefined si le contexte n'en transmet pas de littéral.
 */
export function templateCallVariables(doc: ParsedDocument, stringNode: Node): TemplateVariable[] | undefined {
  if (doc.grammar === 'php') return phpVariables(stringNode);
  if (doc.grammar === 'twig') return twigVariables(doc, stringNode);
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Variables déclarées dans le template

export type LocalVariableKind = 'set' | 'for' | 'loop' | 'import' | 'macro-argument' | 'macro';

export interface LocalVariable {
  name: string;
  kind: LocalVariableKind;
  range: Range;
  /**
   * Valeur, quand c'est une chaîne d'attributs : `{% set x = a.b %}`, élément de
   * `{% for x in a.b %}` (`element`). `offset` : début de la balise (portée de `a`).
   */
  value?: { chain: string[]; element: boolean; offset: number };
}

export interface LocalScope {
  variables: LocalVariable[];
  /** Le curseur est dans une macro : les variables du template n'y sont pas visibles. */
  inMacro: boolean;
}

function names(nodes: Array<Node | null>, kind: LocalVariableKind): LocalVariable[] {
  return nodes.filter((n): n is Node => n !== null).map((n) => ({ name: n.text, kind, range: nodeRange(n) }));
}

/** Enfants nommés avant le premier enfant (anonyme ou nommé) de texte `stop`. */
function childrenBefore(node: Node, stop: string): Node[] {
  const out: Node[] = [];
  for (const c of node.children) {
    if (!c || c.text === stop) break;
    if (c.isNamed) out.push(c);
  }
  return out;
}

/** Chaîne d'attributs écrite après le premier enfant de texte `after` (`=`, `in`) de la balise. */
function chainAfter(doc: ParsedDocument, statement: Node, after: string): string[] | undefined {
  const marker = statement.children.find((c) => c?.text === after);
  return marker ? parseChain(doc.text.slice(marker.endIndex, statement.endIndex)) : undefined;
}

function isBefore(node: Node, offset: number): boolean {
  return node.startIndex < offset;
}

/**
 * Variables déclarées avant l'offset et visibles à cet endroit (l'arbre Twig est plat : les
 * boucles et macros ouvertes sont suivies par leurs balises de fin).
 */
export function localVariables(doc: ParsedDocument, offset: number): LocalScope {
  const global: LocalVariable[] = [];
  const frames: Array<{ kind: 'for' | 'macro'; variables: LocalVariable[] }> = [];
  for (const directive of doc.tree.rootNode.namedChildren) {
    if (!directive || !isBefore(directive, offset)) break;
    const statement = directive.namedChildren[0];
    if (!statement) continue;
    const current = frames.at(-1)?.variables ?? global;
    switch (statement.type) {
      case 'assignment_statement': {
        const vars = names(childrenBefore(statement, '=').filter((c) => c.type === 'variable'), 'set');
        const chain = vars.length === 1 ? chainAfter(doc, statement, '=') : undefined;
        if (chain) vars[0]!.value = { chain, element: false, offset: directive.startIndex };
        current.push(...vars);
        break;
      }
      case 'for_statement': {
        // Les variables de boucle n'existent qu'une fois la balise fermée.
        if (directive.endIndex > offset) break;
        const vars = names(childrenBefore(statement, 'in').filter((c) => c.type === 'variable'), 'for');
        // `{% for v in x %}`, `{% for k, v in x %}` : v est un élément de x.
        const chain = chainAfter(doc, statement, 'in');
        if (chain && vars.length > 0) vars.at(-1)!.value = { chain, element: true, offset: directive.startIndex };
        frames.push({ kind: 'for', variables: [...vars, { name: 'loop', kind: 'loop', range: nodeRange(statement.namedChildren[0] ?? statement) }] });
        break;
      }
      case 'macro_statement': {
        if (directive.endIndex > offset) break;
        const params = statement.namedChildren.find((c) => c?.type === 'parameters')?.namedChildren ?? [];
        const args = params
          .filter((p): p is Node => p?.type === 'parameter')
          .map((p) => ({ name: /^\w+/.exec(p.text)?.[0] ?? p.text, kind: 'macro-argument' as const, range: nodeRange(p) }));
        frames.push({ kind: 'macro', variables: args });
        break;
      }
      case 'import_statement': {
        const alias = statement.namedChildren.findLast((c) => c?.type === 'name');
        if (alias) current.push(...names([alias], 'import'));
        break;
      }
      case 'from_statement': {
        // `{% from 'x' import a as b, c %}` : b et c sont appelables comme des fonctions.
        const imported = statement.namedChildren.filter((c): c is Node => c?.type === 'name');
        const kept: Node[] = [];
        for (let i = 0; i < imported.length; i++) {
          const next = imported[i]!.nextSibling;
          if (next?.text === 'as') continue; // le nom original est remplacé par l'alias
          kept.push(imported[i]!);
        }
        current.push(...names(kept, 'macro'));
        break;
      }
      case 'tag_statement': {
        const tag = statement.namedChildren[0];
        if (tag?.text === 'endfor' && frames.at(-1)?.kind === 'for') frames.pop();
        else if (tag?.text === 'endmacro' && frames.at(-1)?.kind === 'macro') frames.pop();
        break;
      }
    }
  }
  const inMacro = frames.some((f) => f.kind === 'macro');
  // Dans une macro, seules ses variables (et celles des boucles qu'elle contient) sont visibles.
  const firstMacro = frames.findIndex((f) => f.kind === 'macro');
  const visibleFrames = firstMacro >= 0 ? frames.slice(firstMacro) : frames;
  const imports = global.filter((v) => v.kind === 'import' || v.kind === 'macro');
  return {
    variables: [...(inMacro ? imports : global), ...visibleFrames.flatMap((f) => f.variables)],
    inMacro,
  };
}
