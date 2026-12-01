// Clés statiques d'un littéral associatif : tableau PHP (`['a' => 1]`) ou hash Twig (`{a: 1}`).
// Partagé par les paramètres de route et les variables passées aux templates.

import type { Node } from 'web-tree-sitter';
import { arrayElements } from '../sources/php/phpArguments';
import { isStringNode, stringNodeReference } from './stringReferences';

export interface LiteralKeys {
  /** Clés connues ; `node` couvre la clé (Twig : le hash_key, ou le hash_value d'un raccourci). */
  keys: Array<{ name: string; node: Node }>;
  /** Toutes les clés sont connues (pas de clé calculée ni de décomposition). */
  complete: boolean;
}

function staticKey(node: Node | undefined): string | undefined {
  if (!node || !isStringNode(node)) return undefined;
  const ref = stringNodeReference(node);
  return ref.dynamic ? undefined : ref.name;
}

/** Clés d'un littéral ; undefined si le nœud n'est ni un tableau PHP ni un hash Twig. */
export function literalKeys(literal: Node): LiteralKeys | undefined {
  const result: LiteralKeys = { keys: [], complete: true };
  if (literal.type === 'array_creation_expression') {
    for (const { key, value } of arrayElements(literal)) {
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
  if (literal.type === 'hash') {
    let afterKey = false;
    for (const child of literal.namedChildren) {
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

/** Arguments positionnels d'un appel Twig (valeurs). */
export function twigPositional(args: Node | null | undefined): Node[] {
  const values: Node[] = [];
  for (const arg of args?.namedChildren ?? []) {
    if (arg?.type !== 'argument' || arg.namedChildren.some((c) => c?.type === 'argument_name')) continue;
    const value = arg.namedChildren.find((c) => c?.type === 'argument_value')?.namedChildren[0];
    if (value) values.push(value);
  }
  return values;
}
