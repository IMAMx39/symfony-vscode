// Index des entités Doctrine : champs effectifs de chaque entité (traits, superclasses mappées,
// champs embarqués dépliés en `price.amount`) et correspondance repository → entité.

import type { ClassMapping, FieldMapping } from '../sources/doctrine/entityParser';
import type { SourceLocation } from './routeIndex';

export interface EntityField {
  /** Nom utilisable dans findBy() et en DQL (`name`, `category`, `price.amount`). */
  name: string;
  kind: 'id' | 'field' | 'association';
  type?: string;
  /** Entité cible d'une association. */
  target?: string;
  location: SourceLocation;
}

export interface EntityInfo {
  fqcn: string;
  location: SourceLocation;
  fields: EntityField[];
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class EntityIndex {
  private constructor(
    private readonly byClass: Map<string, EntityInfo>,
    private readonly repositories: Map<string, string>,
  ) {}

  static empty(): EntityIndex {
    return new EntityIndex(new Map(), new Map());
  }

  /** `classes` : classes mappées, plus les traits et superclasses qu'elles utilisent. */
  static build(classes: readonly ClassMapping[]): EntityIndex {
    const all = new Map(classes.map((c) => [c.fqcn, c]));

    /** Champs propres, des traits et des parents mappés (le plus proche l'emporte). */
    const ownFields = (fqcn: string, seen: Set<string>): FieldMapping[] => {
      const c = all.get(fqcn);
      if (!c || seen.has(fqcn)) return [];
      seen.add(fqcn);
      const fields = [...c.fields, ...c.traits.flatMap((t) => ownFields(t, seen))];
      const parent = c.parent ? all.get(c.parent) : undefined;
      if (parent && parent.kind !== 'none') fields.push(...ownFields(parent.fqcn, seen));
      const unique = new Map<string, FieldMapping>();
      for (const f of fields) if (!unique.has(f.name)) unique.set(f.name, f);
      return [...unique.values()];
    };

    const expand = (fields: FieldMapping[], prefix: string, depth: number): EntityField[] =>
      fields.flatMap((f): EntityField[] => {
        const name = prefix + f.name;
        if (f.kind !== 'embedded') {
          return [{ name, kind: f.kind, ...(f.type ? { type: f.type } : {}), ...(f.target ? { target: f.target } : {}), location: f.location }];
        }
        const embeddable = f.target ? all.get(f.target) : undefined;
        if (!embeddable || depth > 3) return [];
        return expand(ownFields(embeddable.fqcn, new Set()), `${name}.`, depth + 1);
      });

    const byClass = new Map<string, EntityInfo>();
    const repositories = new Map<string, string>();
    for (const c of classes) {
      if (c.kind !== 'entity') continue;
      const fields = expand(ownFields(c.fqcn, new Set()), '', 0).sort((a, b) => byName(a.name, b.name));
      byClass.set(c.fqcn, { fqcn: c.fqcn, location: c.location, fields });
      if (c.repositoryClass) repositories.set(c.repositoryClass, c.fqcn);
    }
    return new EntityIndex(byClass, repositories);
  }

  get size(): number {
    return this.byClass.size;
  }

  entities(): string[] {
    return [...this.byClass.keys()].sort(byName);
  }

  entity(fqcn: string): EntityInfo | undefined {
    return this.byClass.get(fqcn.replace(/^\\/, ''));
  }

  field(entity: string, name: string): EntityField | undefined {
    return this.entity(entity)?.fields.find((f) => f.name === name);
  }

  /** Repository déclaré par une entité (`repositoryClass`), s'il y en a un. */
  repositoryFor(entity: string): string | undefined {
    const fqcn = entity.replace(/^\\/, '');
    for (const [repository, managed] of this.repositories) if (managed === fqcn) return repository;
    return undefined;
  }

  /** Entité gérée par un repository (`#[ORM\Entity(repositoryClass: …)]`). */
  entityForRepository(repository: string): string | undefined {
    return this.repositories.get(repository.replace(/^\\/, ''));
  }
}
