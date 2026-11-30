// Résolution statique des noms de classes PHP : namespace du fichier, imports `use` (y compris
// groupés), noms qualifiés, `X::class` et chaînes FQCN.

import type { Node } from 'web-tree-sitter';

export interface PhpScope {
  namespace: string;
  /** Alias en minuscules → FQCN (sans `\` initial). */
  uses: Map<string, string>;
}

function clean(name: string): string {
  return name.replace(/\s+/g, '').replace(/^\\/, '');
}

function lastSegment(name: string): string {
  return name.slice(name.lastIndexOf('\\') + 1);
}

/** Namespace et imports de classes du fichier (les `use function` / `use const` sont ignorés). */
export function fileScope(root: Node): PhpScope {
  const scope: PhpScope = { namespace: '', uses: new Map() };
  for (const ns of root.descendantsOfType('namespace_definition')) {
    const name = ns?.childForFieldName('name')?.text;
    if (name) {
      scope.namespace = clean(name);
      break;
    }
  }
  for (const decl of root.descendantsOfType('namespace_use_declaration')) {
    if (!decl || /^use\s+(function|const)\b/i.test(decl.text)) continue;
    const group = decl.childForFieldName('body');
    const prefix = group ? clean(decl.namedChildren.find((c) => c?.type === 'namespace_name')?.text ?? '') : '';
    const clauses = (group ?? decl).namedChildren.filter((c) => c?.type === 'namespace_use_clause');
    for (const clause of clauses) {
      if (!clause) continue;
      const alias = clause.childForFieldName('alias')?.text;
      const target = clause.namedChildren.find((c) => c?.type === 'qualified_name' || c?.type === 'name');
      if (!target) continue;
      const fqcn = clean(prefix ? `${prefix}\\${target.text}` : target.text);
      scope.uses.set((alias ?? lastSegment(fqcn)).toLowerCase(), fqcn);
    }
  }
  return scope;
}

/** `Column`, `ORM\Column`, `\Doctrine\ORM\Mapping\Column`, `namespace\X` → FQCN. */
export function resolveClassName(scope: PhpScope, raw: string): string {
  const name = raw.replace(/\s+/g, '');
  if (name.startsWith('\\')) return name.slice(1);
  if (/^namespace\\/i.test(name)) return scope.namespace ? `${scope.namespace}\\${name.slice(10)}` : name.slice(10);
  const sep = name.indexOf('\\');
  const first = (sep < 0 ? name : name.slice(0, sep)).toLowerCase();
  const imported = scope.uses.get(first);
  if (imported) return sep < 0 ? imported : `${imported}${name.slice(sep)}`;
  return scope.namespace ? `${scope.namespace}\\${name}` : name;
}

/**
 * Classe désignée par une expression : `X::class` ou chaîne littérale `'App\X'`.
 * `self::class` / `static::class` → `selfClass`. Undefined sinon.
 */
export function classReference(node: Node | null | undefined, scope: PhpScope, selfClass?: string): string | undefined {
  if (!node) return undefined;
  if (node.type === 'class_constant_access_expression') {
    const [target, constant] = node.namedChildren;
    if (!target || constant?.text.toLowerCase() !== 'class') return undefined;
    if (target.type !== 'name' && target.type !== 'qualified_name' && target.type !== 'relative_name') return undefined;
    const lower = target.text.toLowerCase();
    if (lower === 'self' || lower === 'static') return selfClass;
    return resolveClassName(scope, target.text);
  }
  const literal = node.type === 'string' || node.type === 'encapsed_string';
  if (literal && node.namedChildren.every((c) => c?.type === 'string_content' || c?.type === 'escape_sequence')) {
    const value = node.text.slice(1, -1).replace(/\\\\/g, '\\');
    return /^\\?[A-Za-z_]\w*(\\[A-Za-z_]\w*)+$/.test(value) ? clean(value) : undefined;
  }
  return undefined;
}

/** Type de classe d'une déclaration (`Repo`, `?Repo`, `Repo|null`) → FQCN ; undefined pour un scalaire. */
export function declaredClassType(typeNode: Node | null | undefined, scope: PhpScope): string | undefined {
  if (!typeNode) return undefined;
  const names = typeNode.type === 'named_type' ? [typeNode] : typeNode.descendantsOfType('named_type');
  for (const n of names) {
    if (!n) continue;
    const text = n.text;
    if (/^(self|static|parent|null|mixed|object|iterable|array|callable)$/i.test(text)) continue;
    return resolveClassName(scope, text);
  }
  return undefined;
}
