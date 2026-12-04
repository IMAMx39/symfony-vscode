// Expression symbolique du type d'une valeur, calculée sans entrée-sortie sur l'arbre du fichier
// qui la produit (PHP du contrôleur, Twig qui inclut un template), puis résolue à la demande
// (features/twigTypes.ts) avec les classes lues par PSR-4 et l'index des entités.
//
// PHP : `new X`, `$this`, paramètres typés (ou `@param`), variables affectées dans la même
// fonction (`@var` compris), `foreach`, appels de méthodes et propriétés, appels statiques,
// `getRepository(X::class)`, `??`, `?:`, ternaire, `$x[0]`.

import type { Node, Tree } from 'web-tree-sitter';
import { docComment } from './classMembers';
import { argument, phpArguments } from './phpArguments';
import { type PhpScope, classReference, fileScope, resolveClassName } from './phpNames';
import { type PhpType, docTagType, parseDocType } from './phpTypes';

export type ValueExpr =
  | { kind: 'type'; type: PhpType }
  /** Propriété (`call: false`) ou appel de méthode sur une valeur. */
  | { kind: 'member'; of: ValueExpr; name: string; call: boolean }
  /** `X::create()`, `X::$instance`. */
  | { kind: 'static'; class: string; name: string; call: boolean }
  /** Élément d'un itérable (`foreach`, `$x[0]`, `|first`). */
  | { kind: 'element'; of: ValueExpr }
  | { kind: 'union'; of: ValueExpr[] }
  /** Chaîne Twig (`product.category`, `items|first`) évaluée dans un template, à une position. */
  | { kind: 'twig'; path: string; offset: number; chain: string[] };

const MAX_DEPTH = 10;

interface Env {
  scope: PhpScope;
  self?: string;
  parent?: string;
  /** Déclaration de la classe englobante (propriétés de `$this` lues dans le document même). */
  classNode?: Node;
  depth: number;
}

const scopes = new WeakMap<Tree, PhpScope>();

function scopeOf(node: Node): PhpScope {
  let scope = scopes.get(node.tree);
  if (!scope) {
    scope = fileScope(node.tree.rootNode);
    scopes.set(node.tree, scope);
  }
  return scope;
}

const CLASS_LIKE = new Set(['class_declaration', 'trait_declaration', 'enum_declaration']);
const FUNCTIONS = new Set(['method_declaration', 'function_definition', 'anonymous_function']);

function enclosingClass(node: Node, scope: PhpScope): { self?: string; parent?: string; classNode?: Node } {
  let cls: Node | null = node.parent;
  while (cls && !CLASS_LIKE.has(cls.type)) cls = cls.parent;
  const name = cls?.childForFieldName('name')?.text;
  if (!cls || !name) return {};
  const base = cls.namedChildren.find((c) => c?.type === 'base_clause')?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
  return {
    self: scope.namespace ? `${scope.namespace}\\${name}` : name,
    classNode: cls,
    ...(base ? { parent: resolveClassName(scope, base.text) } : {}),
  };
}

/** Type symbolique de l'expression PHP ; undefined si rien n'est déductible. */
export function phpValueExpression(node: Node): ValueExpr | undefined {
  const scope = scopeOf(node);
  return value(node, { scope, ...enclosingClass(node, scope), depth: 0 });
}

function className(raw: string, env: Env): string | undefined {
  const lower = raw.toLowerCase();
  if (lower === 'self' || lower === 'static') return env.self;
  if (lower === 'parent') return env.parent;
  return resolveClassName(env.scope, raw);
}

function resolver(env: Env): (name: string) => string | undefined {
  return (name) => (name === '$this' ? env.self : className(name, env));
}

function typeExpr(type: PhpType | undefined): ValueExpr | undefined {
  return type && (type.classes.length > 0 || type.element || type.repositoryOf) ? { kind: 'type', type } : undefined;
}

function union(parts: Array<ValueExpr | undefined>): ValueExpr | undefined {
  const known = parts.filter((p): p is ValueExpr => p !== undefined);
  if (known.length <= 1) return known[0];
  return { kind: 'union', of: known };
}

function value(node: Node | null | undefined, env: Env): ValueExpr | undefined {
  if (!node || env.depth > MAX_DEPTH) return undefined;
  const next: Env = { ...env, depth: env.depth + 1 };
  switch (node.type) {
    case 'parenthesized_expression':
    case 'clone_expression':
      return value(node.namedChildren.at(-1), next);
    case 'assignment_expression':
      return value(node.childForFieldName('right'), next);
    case 'object_creation_expression': {
      const name = node.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
      const cls = name ? className(name.text, env) : undefined;
      return cls ? { kind: 'type', type: { classes: [cls] } } : undefined;
    }
    case 'variable_name':
      return variable(node, next);
    case 'member_call_expression':
    case 'nullsafe_member_call_expression': {
      const name = node.childForFieldName('name');
      if (name?.type !== 'name') return undefined;
      if (name.text === 'getRepository') {
        const entity = classReference(argument(phpArguments(node.childForFieldName('arguments')), 0, 'className'), env.scope, env.self);
        if (entity) return { kind: 'type', type: { classes: [], repositoryOf: entity } };
      }
      const of = value(node.childForFieldName('object'), next);
      return of ? { kind: 'member', of, name: name.text, call: true } : undefined;
    }
    case 'member_access_expression':
    case 'nullsafe_member_access_expression': {
      const name = node.childForFieldName('name');
      if (name?.type !== 'name') return undefined;
      const object = node.childForFieldName('object');
      const local = object?.text === '$this' ? localProperty(name.text, env) : undefined;
      if (local) return local;
      const of = value(object, next);
      return of ? { kind: 'member', of, name: name.text, call: false } : undefined;
    }
    case 'scoped_call_expression':
    case 'scoped_property_access_expression': {
      const target = node.childForFieldName('scope');
      const name = node.childForFieldName('name');
      if (!target || !name || (target.type !== 'name' && target.type !== 'qualified_name' && target.type !== 'relative_scope')) return undefined;
      const cls = className(target.text, env);
      return cls ? { kind: 'static', class: cls, name: name.text.replace(/^\$/, ''), call: node.type === 'scoped_call_expression' } : undefined;
    }
    case 'binary_expression': {
      const operator = node.children.find((c) => c && !c.isNamed)?.text;
      if (operator !== '??' && operator !== '?:') return undefined;
      return union([value(node.childForFieldName('left'), next), value(node.childForFieldName('right'), next)]);
    }
    case 'conditional_expression':
      return union([
        value(node.childForFieldName('body') ?? node.childForFieldName('condition'), next),
        value(node.childForFieldName('alternative'), next),
      ]);
    case 'subscript_expression': {
      const of = value(node.namedChildren[0], next);
      return of ? { kind: 'element', of } : undefined;
    }
    default:
      return undefined;
  }
}

/** Propriété de la classe englobante déclarée dans le document (type déclaré ou `@var`). */
function localProperty(name: string, env: Env): ValueExpr | undefined {
  const typed = (declared: Node | null, docType: string | undefined) =>
    (docType ? typeExpr(parseDocType(docType, resolver(env))) : undefined) ?? (declared ? typeExpr(parseDocType(declared.text, resolver(env))) : undefined);
  for (const member of env.classNode?.childForFieldName('body')?.namedChildren ?? []) {
    if (member?.type === 'property_declaration') {
      const declares = member.namedChildren.some((e) => e?.type === 'property_element' && e.childForFieldName('name')?.text === `$${name}`);
      if (!declares) continue;
      const comment = docComment(member);
      return typed(member.childForFieldName('type'), comment ? docTagType(comment, 'var') : undefined);
    }
    if (member?.type === 'method_declaration' && member.childForFieldName('name')?.text === '__construct') {
      for (const p of member.childForFieldName('parameters')?.namedChildren ?? []) {
        if (p?.type !== 'property_promotion_parameter' || p.childForFieldName('name')?.text !== `$${name}`) continue;
        return typed(p.childForFieldName('type'), undefined);
      }
    }
  }
  return undefined;
}

/** Le nœud est dans la fonction `fn` sans traverser une autre fonction (sauf fléchée). */
function sameFunction(node: Node, fn: Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (p.id === fn.id) return true;
    if (FUNCTIONS.has(p.type)) return false;
  }
  return false;
}

function namedVar(comment: string, name: string): string | undefined {
  const type = docTagType(comment, 'var', name);
  return type && new RegExp(`\\${name}(?!\\w)`).test(comment) ? type : undefined;
}

function variable(node: Node, env: Env): ValueExpr | undefined {
  const name = node.text;
  if (name === '$this') return env.self ? { kind: 'type', type: { classes: [env.self] } } : undefined;
  let fn: Node | null = node.parent;
  while (fn && !FUNCTIONS.has(fn.type)) fn = fn.parent;
  if (!fn) return undefined;

  let best: { at: number; expr: () => ValueExpr | undefined } | undefined;
  const offer = (at: number, expr: () => ValueExpr | undefined) => {
    if (!best || at > best.at) best = { at, expr };
  };
  for (const a of fn.descendantsOfType('assignment_expression')) {
    if (!a || a.childForFieldName('left')?.text !== name || a.endIndex > node.startIndex || !sameFunction(a, fn)) continue;
    offer(a.startIndex, () => {
      // `/** @var X $a */` juste avant l'instruction : prioritaire sur la valeur affectée.
      const statement = a.parent?.type === 'expression_statement' ? a.parent : a;
      const comment = statement.previousNamedSibling;
      const docType = comment?.type === 'comment' ? docTagType(comment.text, 'var', name) : undefined;
      return (docType ? typeExpr(parseDocType(docType, resolver(env))) : undefined) ?? value(a.childForFieldName('right'), env);
    });
  }
  for (const f of fn.descendantsOfType('foreach_statement')) {
    const body = f?.childForFieldName('body');
    // Dans la boucle, ou après (la variable garde le dernier élément).
    const inside = !!body && node.startIndex >= body.startIndex && node.endIndex <= body.endIndex;
    if (!f || !body || (!inside && f.endIndex > node.startIndex) || !sameFunction(f, fn)) continue;
    const [iterable, target] = f.namedChildren;
    const valueVar = target?.type === 'pair' ? target.namedChildren[1] : target;
    if (valueVar?.text !== name) continue;
    offer(f.startIndex, () => {
      const of = value(iterable, env);
      return of ? { kind: 'element', of } : undefined;
    });
  }
  for (const c of fn.descendantsOfType('comment')) {
    if (!c || c.endIndex > node.startIndex || !sameFunction(c, fn)) continue;
    const docType = namedVar(c.text, name);
    if (docType) offer(c.startIndex, () => typeExpr(parseDocType(docType, resolver(env))));
  }
  const found = (best as { expr: () => ValueExpr | undefined } | undefined)?.expr();
  if (found || best) return found;

  // Paramètre de la fonction : `@param` du docblock, sinon type déclaré.
  for (const p of fn.childForFieldName('parameters')?.namedChildren ?? []) {
    if (!p || p.childForFieldName('name')?.text !== name) continue;
    const comment = fn.type === 'method_declaration' || fn.type === 'function_definition' ? docComment(fn) : undefined;
    const docType = comment ? docTagType(comment, 'param', name) : undefined;
    const fromDoc = docType ? typeExpr(parseDocType(docType, resolver(env))) : undefined;
    const declared = p.childForFieldName('type');
    return fromDoc ?? (declared ? typeExpr(parseDocType(declared.text, resolver(env))) : undefined);
  }
  return undefined;
}
