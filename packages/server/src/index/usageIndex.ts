// Index des usages (références inverses) : où le code du projet utilise un template, une route,
// une clé de traduction, un service ou un paramètre. Construit fichier par fichier (PHP, Twig,
// YAML de config/) ; un fichier modifié remplace simplement ses usages.

import path from 'node:path';
import type { Range } from 'vscode-languageserver';
import type { ValueExpr } from '../sources/php/valueExpressions';

export type UsageKind = 'template' | 'route' | 'translation' | 'service' | 'parameter';

/** Variable transmise à un template par l'appel qui le rend. */
export interface TemplateVariable {
  name: string;
  /** Plage du nom (clé du tableau ou du hash, guillemets exclus). */
  range: Range;
  /** Type de la valeur transmise, résolu à la demande (features/twigTypes.ts). */
  type?: ValueExpr;
}

export interface Usage {
  kind: UsageKind;
  /** Nom tel qu'écrit : template (normalisé), route, clé de traduction, ID de service, paramètre. */
  name: string;
  /** Traductions : domaine ; absent = inconnu statiquement (variable). */
  domain?: string;
  path: string;
  /** Plage du nom, guillemets exclus. */
  range: Range;
  /** Templates : variables transmises par un littéral (`render('x', ['a' => …])`, `with {a: …}`). */
  variables?: TemplateVariable[];
  /** Templates rendus depuis le PHP : méthode qui contient l'appel ou l'attribut (`App\X::show`). */
  caller?: string;
}

/** Ordre d'affichage : par fichier, puis par position. */
export function compareUsages(a: Usage, b: Usage): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;
}

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const key = (kind: UsageKind, name: string) => `${kind}\0${name}`;

export class UsageIndex {
  private readonly byFile = new Map<string, readonly Usage[]>();
  /** `type\0nom` → usages triés ; recalculé à la demande après une modification. */
  private byKey: Map<string, Usage[]> | undefined;

  static empty(): UsageIndex {
    return new UsageIndex();
  }

  /** Nombre total d'usages. */
  get size(): number {
    let n = 0;
    for (const list of this.byFile.values()) n += list.length;
    return n;
  }

  get fileCount(): number {
    return this.byFile.size;
  }

  /** Remplace les usages d'un fichier. */
  setFile(file: string, usages: readonly Usage[]): void {
    if (usages.length === 0) this.byFile.delete(file);
    else this.byFile.set(file, usages);
    this.byKey = undefined;
  }

  /** Usages d'un fichier, dans l'ordre du texte. */
  usagesIn(file: string): readonly Usage[] {
    return this.byFile.get(file) ?? [];
  }

  removeFile(file: string): boolean {
    const removed = this.byFile.delete(file);
    if (removed) this.byKey = undefined;
    return removed;
  }

  /** Retire les fichiers d'un dossier supprimé. */
  removeDirectory(dir: string): boolean {
    let removed = false;
    for (const file of [...this.byFile.keys()]) {
      if (isInside(dir, file)) removed = this.byFile.delete(file) || removed;
    }
    if (removed) this.byKey = undefined;
    return removed;
  }

  private keyed(): Map<string, Usage[]> {
    if (this.byKey) return this.byKey;
    const map = new Map<string, Usage[]>();
    for (const list of this.byFile.values()) {
      for (const u of list) {
        const k = key(u.kind, u.name);
        const bucket = map.get(k);
        if (bucket) bucket.push(u);
        else map.set(k, [u]);
      }
    }
    for (const bucket of map.values()) bucket.sort(compareUsages);
    this.byKey = map;
    return map;
  }

  /** Usages d'un nom, triés par fichier puis position. */
  usages(kind: UsageKind, name: string): readonly Usage[] {
    return this.keyed().get(key(kind, name)) ?? [];
  }

  /** Noms utilisés pour un type, triés. */
  names(kind: UsageKind): string[] {
    const prefix = `${kind}\0`;
    return [...this.keyed().keys()]
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
}
