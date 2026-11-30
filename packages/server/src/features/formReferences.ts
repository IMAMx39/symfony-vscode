// Clés d'options de formulaire dans le PHP : $builder->add('champ', TextType::class, ['label' => …]),
// createForm(Type::class, $data, [...]), createNamed(…), createFormBuilder($data, [...])…
// Le type vient de l'argument `X::class` (ou d'une chaîne FQCN) ; `null` ou absent = FormType.
// Requête : parsing/queries/php/form-call.scm.

import type { Position, Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { stringNodeAt, stringNodeReference } from '../parsing/stringReferences';
import { FORM_TYPE, type FormTypeResolver } from '../sources/forms/formTypes';
import { type Arguments, argument, phpArguments } from '../sources/php/phpArguments';
import { classReference, fileScope } from '../sources/php/phpNames';

/** Ce dont les fonctionnalités « formulaires » ont besoin. */
export interface FormContext {
  parsers: Parsers;
  forms: FormTypeResolver;
  projectRoot: string;
}

export interface OptionReference {
  /** FQCN du type de formulaire. */
  type: string;
  name: string;
  range: Range;
}

/** Positions (index, nom) du type et des options selon la méthode appelée. */
function signature(method: string, args: Arguments, isClass: (n: Node | undefined) => boolean): { type?: [number, string]; options: [number, string] } {
  switch (method) {
    case 'add':
      return { type: [1, 'type'], options: [2, 'options'] };
    case 'create':
      // FormFactory::create(type, data, options) ou FormBuilder::create(name, type, options).
      return isClass(args.named.get('type') ? undefined : args.positional[0]) && !args.named.has('name')
        ? { type: [0, 'type'], options: [2, 'options'] }
        : { type: [1, 'type'], options: [2, 'options'] };
    case 'createForm':
    case 'createBuilder':
      return { type: [0, 'type'], options: [2, 'options'] };
    case 'createNamed':
    case 'createNamedBuilder':
      return { type: [1, 'type'], options: [3, 'options'] };
    default: // createFormBuilder
      return { options: [1, 'options'] };
  }
}

function matchedMethod(parsers: Parsers, call: Node): string | undefined {
  const query = parsers.query('php', 'form-call');
  const range = { startPosition: call.startPosition, endPosition: call.endPosition };
  for (const match of query?.matches(call, range) ?? []) {
    if (match.captures.some((c) => c.name === 'call' && c.node.id === call.id)) {
      return match.captures.find((c) => c.name === 'method')?.node.text;
    }
  }
  return undefined;
}

/** Clé d'option sous le curseur (premier niveau du tableau d'options), avec le type visé. */
export function formOptionAt(parsers: Parsers, doc: ParsedDocument, position: Position): OptionReference | undefined {
  if (doc.grammar !== 'php') return undefined;
  const str = stringNodeAt(doc, position);
  const element = str?.parent;
  if (!str || element?.type !== 'array_element_initializer') return undefined;
  const parts = element.namedChildren.filter((c): c is Node => c !== null);
  const hasArrow = element.children.some((c) => c?.type === '=>');
  if (parts[0]?.id !== str.id || (!hasArrow && parts.length !== 1)) return undefined;
  const array = element.parent;
  const call = array?.parent?.type === 'argument' ? array.parent.parent?.parent : undefined;
  if (!array || !call) return undefined;
  const method = matchedMethod(parsers, call);
  if (!method) return undefined;

  const scope = fileScope(doc.tree.rootNode);
  const args = phpArguments(call.childForFieldName('arguments'));
  const sig = signature(method, args, (n) => classReference(n, scope) !== undefined);
  if (argument(args, ...sig.options)?.id !== array.id) return undefined;

  let type: string | undefined = FORM_TYPE;
  if (sig.type) {
    const node = argument(args, ...sig.type);
    type = !node || node.type === 'null' ? FORM_TYPE : classReference(node, scope);
  }
  const ref = stringNodeReference(str);
  if (!type || ref.dynamic) return undefined;
  return { type, name: ref.name, range: ref.range };
}
