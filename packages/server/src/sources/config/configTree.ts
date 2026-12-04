// Arbre des options de configuration d'une extension (`framework`, `security`…), quelle que soit sa
// source : config/reference.php, `config:dump-reference`, ou la table embarquée.

import type { SourceLocation } from '../../index/routeIndex';

export interface ConfigNode {
  /** Types scalaires acceptés (`bool`, `int`, `float`, `string`, `scalar`, `null`, `mixed`…). */
  types: string[];
  /** Valeurs autorisées (énumération). */
  values?: string[];
  doc?: string;
  /** Valeur par défaut, telle qu'écrite par la source. */
  default?: string;
  deprecated?: string;
  required?: boolean;
  example?: string;
  /** Options nommées (nœud tableau). */
  children?: Map<string, ConfigNode>;
  /** Forme des éléments d'un tableau à clés libres (`map` : `firewalls.<nom>`) ou d'une liste. */
  prototype?: ConfigNode;
  prototypeKind?: 'map' | 'list';
  /** Clés libres acceptées en plus des options nommées (`...<string, mixed>`). */
  extraKeys?: boolean;
  location?: SourceLocation;
}

export type ConfigSource = 'reference' | 'console' | 'builtin';

export interface ConfigReference {
  source: ConfigSource;
  /** La source décrit exactement les bundles du projet (diagnostic « option inconnue » permis). */
  reliable: boolean;
  /** Extension (clé racine) → options. */
  extensions: Map<string, ConfigNode>;
  /** config/reference.php lu. */
  file?: string;
}

export function emptyConfigReference(): ConfigReference {
  return { source: 'builtin', reliable: false, extensions: new Map() };
}

/** Le nœud accepte n'importe quelle valeur (variable, `mixed`) : rien à vérifier en dessous. */
export function isVariable(node: ConfigNode): boolean {
  return !node.children && !node.prototype && node.types.includes('mixed');
}

/** Clé telle que Symfony la normalise : `-` → `_` (sauf dans les noms libres des prototypes). */
export function normalizeKey(key: string): string {
  return key.replace(/-/g, '_');
}

/**
 * Option `key` du nœud : option nommée, sinon élément du prototype (nom libre, ou `[]` pour un
 * élément de liste).
 */
export function childNode(node: ConfigNode, key: string): ConfigNode | undefined {
  if (key === '[]') return node.prototypeKind === 'list' ? node.prototype : undefined;
  const named = node.children?.get(key) ?? node.children?.get(normalizeKey(key));
  if (named) return named;
  return node.prototypeKind === 'map' ? node.prototype : undefined;
}

export function nodeAt(root: ConfigNode | undefined, path: readonly string[]): ConfigNode | undefined {
  let node = root;
  for (const key of path) {
    if (!node) return undefined;
    node = childNode(node, key);
  }
  return node;
}

/** Chemins de toutes les options (`*` : nom libre d'un prototype, `[]` : élément de liste), triés. */
export function keyPaths(root: ConfigNode): string[] {
  const out: string[] = [];
  const visit = (node: ConfigNode, prefix: string, depth: number): void => {
    if (depth > 12) return;
    for (const [key, child] of node.children ?? []) {
      const p = prefix ? `${prefix}.${key}` : key;
      out.push(p);
      visit(child, p, depth + 1);
    }
    if (node.prototype) {
      const p = `${prefix}${node.prototypeKind === 'list' ? '[]' : prefix ? '.*' : '*'}`;
      visit(node.prototype, p, depth + 1);
    }
  };
  visit(root, '', 0);
  return out.sort();
}
