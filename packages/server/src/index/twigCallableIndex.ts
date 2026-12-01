// Index des filtres, fonctions et tests Twig disponibles dans le projet.

import type { TwigCallable, TwigCallableKind } from '../sources/twig/twigExtensions';

export class TwigCallableIndex {
  private constructor(private readonly byKind: ReadonlyMap<TwigCallableKind, ReadonlyMap<string, TwigCallable>>) {}

  static empty(): TwigCallableIndex {
    return new TwigCallableIndex(new Map());
  }

  /** Groupes dans l'ordre d'enregistrement des extensions : comme Twig, le dernier nom déclaré gagne. */
  static build(groups: Iterable<readonly TwigCallable[]>): TwigCallableIndex {
    const byKind = new Map<TwigCallableKind, Map<string, TwigCallable>>();
    for (const group of groups) {
      for (const c of group) {
        let names = byKind.get(c.kind);
        if (!names) byKind.set(c.kind, (names = new Map()));
        names.set(c.name, c);
      }
    }
    return new TwigCallableIndex(byKind);
  }

  get size(): number {
    let n = 0;
    for (const names of this.byKind.values()) n += names.size;
    return n;
  }

  /** Callables d'un type, par nom. */
  all(kind: TwigCallableKind): TwigCallable[] {
    return [...(this.byKind.get(kind)?.values() ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  get(kind: TwigCallableKind, name: string): TwigCallable | undefined {
    return this.byKind.get(kind)?.get(name);
  }
}
