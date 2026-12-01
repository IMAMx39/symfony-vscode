// Filtres, fonctions et tests Twig déclarés dans une classe PHP :
//   - extension classique : `new TwigFilter('nom', callable, options)` (TwigFunction, TwigTest) ;
//   - Twig 3.21+ : méthode annotée `#[AsTwigFilter('nom')]` (AsTwigFunction, AsTwigTest).
// La signature (paramètres de la méthode, sans la valeur filtrée ni l'environnement) n'est
// calculée que si le callable désigne une méthode de la même classe.

import type { Node } from 'web-tree-sitter';
import type { SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { isStringNode, stringNodeReference } from '../../parsing/stringReferences';
import { argument, arrayElements, phpArguments } from '../php/phpArguments';
import { fileScope } from '../php/phpNames';

export type TwigCallableKind = 'filter' | 'function' | 'test';

export interface TwigCallable {
  kind: TwigCallableKind;
  name: string;
  /** Classe qui le déclare (FQCN). */
  extension?: string;
  /** Position du nom (chaîne de `new TwigFilter('…')` ou de l'attribut). */
  location?: SourceLocation;
  /** Arguments, au format de debug:twig : `currency = 'EUR'`. */
  signature?: string;
}

const CLASS_KINDS: Record<string, TwigCallableKind> = { TwigFilter: 'filter', TwigFunction: 'function', TwigTest: 'test' };
const ATTRIBUTE_KINDS: Record<string, TwigCallableKind> = {
  AsTwigFilter: 'filter',
  AsTwigFunction: 'function',
  AsTwigTest: 'test',
};

/** Préfiltre textuel : le fichier peut déclarer des filtres, fonctions ou tests. */
export function mayDeclareTwigCallables(text: string): boolean {
  return /\b(?:Twig(?:Filter|Function|Test)|AsTwig(?:Filter|Function|Test))\b/.test(text);
}

function lastSegment(name: string): string {
  return name.slice(name.lastIndexOf('\\') + 1);
}

function staticString(node: Node | undefined): { name: string; node: Node } | undefined {
  if (!node || !isStringNode(node)) return undefined;
  const ref = stringNodeReference(node);
  return ref.dynamic ? undefined : { name: ref.name, node };
}

function location(file: string, node: Node): SourceLocation {
  // Début du contenu, guillemet exclu.
  return { path: file, line: node.startPosition.row, character: node.startPosition.column + 1 };
}

/** Méthode visée par un callable de la même classe : `[$this, 'm']`, `[self::class, 'm']`, `$this->m(...)`, `self::m(...)`. */
function sameClassMethod(callable: Node | undefined, className: string): string | undefined {
  if (!callable) return undefined;
  if (callable.type === 'array_creation_expression') {
    const [target, method] = arrayElements(callable).map((e) => e.value);
    const targetText = target?.text.replace(/\s+/g, '') ?? '';
    const isSelf = ['$this', 'self::class', 'static::class', `${className}::class`].includes(targetText);
    return isSelf ? staticString(method)?.name : undefined;
  }
  const firstClass = callable.childForFieldName('arguments')?.namedChildren.some((c) => c?.type === 'variadic_placeholder');
  if (!firstClass) return undefined;
  if (callable.type === 'member_call_expression' && callable.childForFieldName('object')?.text === '$this') {
    return callable.childForFieldName('name')?.text;
  }
  if (callable.type === 'scoped_call_expression' && /^(self|static)$/i.test(callable.childForFieldName('scope')?.text ?? '')) {
    return callable.childForFieldName('name')?.text;
  }
  return undefined;
}

/** Paramètres d'une méthode au format debug:twig, sans les arguments que Twig fournit lui-même. */
function signatureOf(method: Node, kind: TwigCallableKind): string {
  const params = (method.childForFieldName('parameters')?.namedChildren ?? []).filter(
    (p): p is Node => p !== null && /parameter$/.test(p.type),
  );
  const described = params.map((p) => ({
    name: p.childForFieldName('name')?.text.replace(/^\$/, '') ?? '',
    type: p.childForFieldName('type')?.text ?? '',
    variadic: p.type === 'variadic_parameter',
    defaultValue: p.childForFieldName('default_value')?.text,
  }));
  // needs_charset, needs_environment, needs_context, needs_is_sandboxed : en tête, dans cet ordre.
  while (described.length > 0) {
    const { name, type } = described[0]!;
    const injected =
      /(^|\\)Environment$/.test(type.replace(/^\?/, '')) ||
      (name === 'context' && /array/.test(type)) ||
      name === 'charset' ||
      name === 'isSandboxed';
    if (!injected) break;
    described.shift();
  }
  // Valeur filtrée ou testée.
  if (kind !== 'function') described.shift();
  return described
    .map((p) => (p.variadic ? `...${p.name}` : p.defaultValue !== undefined ? `${p.name} = ${p.defaultValue}` : p.name))
    .join(', ');
}

/** Filtres, fonctions et tests déclarés par les classes d'un fichier PHP. */
export function parseTwigCallables(parsers: Parsers, file: string, text: string): TwigCallable[] {
  if (!mayDeclareTwigCallables(text)) return [];
  const tree = parsers.parse('php', text);
  try {
    const scope = fileScope(tree.rootNode);
    const out: TwigCallable[] = [];
    for (const cls of tree.rootNode.descendantsOfType('class_declaration')) {
      const className = cls?.childForFieldName('name')?.text;
      if (!cls || !className) continue;
      const fqcn = scope.namespace ? `${scope.namespace}\\${className}` : className;
      const methods = new Map<string, Node>();
      for (const m of cls.descendantsOfType('method_declaration')) {
        const name = m?.childForFieldName('name')?.text;
        if (m && name) methods.set(name.toLowerCase(), m);
      }
      const signature = (method: string | undefined, kind: TwigCallableKind) => {
        const node = method ? methods.get(method.toLowerCase()) : undefined;
        return node ? { signature: signatureOf(node, kind) } : {};
      };

      for (const creation of cls.descendantsOfType('object_creation_expression')) {
        const classNode = creation?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
        const kind = classNode ? CLASS_KINDS[lastSegment(classNode.text)] : undefined;
        if (!creation || !kind) continue;
        const args = phpArguments(creation.namedChildren.find((c) => c?.type === 'arguments'));
        const name = staticString(argument(args, 0, 'name'));
        if (!name) continue;
        const method = sameClassMethod(argument(args, 1, 'callable'), className);
        out.push({ kind, name: name.name, extension: fqcn, location: location(file, name.node), ...signature(method, kind) });
      }

      for (const method of methods.values()) {
        for (const attr of method.descendantsOfType('attribute')) {
          const attrName = attr?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name')?.text;
          const kind = attrName ? ATTRIBUTE_KINDS[lastSegment(attrName)] : undefined;
          if (!attr || !kind) continue;
          const name = staticString(argument(phpArguments(attr.childForFieldName('parameters')), 0, 'name'));
          if (!name) continue;
          out.push({ kind, name: name.name, extension: fqcn, location: location(file, name.node), signature: signatureOf(method, kind) });
        }
      }
    }
    return out.sort((a, b) => (a.location?.line ?? 0) - (b.location?.line ?? 0) || (a.location?.character ?? 0) - (b.location?.character ?? 0));
  } finally {
    tree.delete();
  }
}
