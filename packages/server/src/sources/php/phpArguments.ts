// Arguments d'un appel PHP (positionnels et nommés) et littéraux de tableau.

import type { Node } from 'web-tree-sitter';

export interface Arguments {
  positional: Node[];
  named: Map<string, Node>;
}

/** Arguments PHP : `argument` avec champ `name` facultatif ; la valeur est l'autre enfant nommé. */
export function phpArguments(args: Node | null | undefined): Arguments {
  const result: Arguments = { positional: [], named: new Map() };
  for (const arg of args?.namedChildren ?? []) {
    if (arg?.type !== 'argument') continue;
    const name = arg.childForFieldName('name');
    const value = arg.namedChildren.filter((c) => c !== null && c.id !== name?.id).at(-1);
    if (!value) continue;
    if (name) result.named.set(name.text, value);
    else result.positional.push(value);
  }
  return result;
}

/** Argument nommé `name`, sinon l'argument positionnel `index`. */
export function argument(args: Arguments, index: number, name: string): Node | undefined {
  return args.named.get(name) ?? args.positional[index];
}

/** Éléments d'un littéral de tableau : clé (si `=>`) et valeur. */
export function arrayElements(array: Node | null | undefined): Array<{ element: Node; key: Node | undefined; value: Node | undefined }> {
  if (array?.type !== 'array_creation_expression') return [];
  const out: Array<{ element: Node; key: Node | undefined; value: Node | undefined }> = [];
  for (const element of array.namedChildren) {
    if (element?.type !== 'array_element_initializer') continue;
    const parts = element.namedChildren.filter((c): c is Node => c !== null);
    const hasArrow = element.children.some((c) => c?.type === '=>');
    out.push(hasArrow ? { element, key: parts[0], value: parts[1] } : { element, key: undefined, value: parts[0] });
  }
  return out;
}
