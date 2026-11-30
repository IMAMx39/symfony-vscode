import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { TemplateRoot } from '../sources/templateRoots';

export interface TemplateLocation {
  /** Nom logique : `base.html.twig`, `@Admin/x.html.twig`. */
  name: string;
  /** Fichier absolu. */
  path: string;
  root: TemplateRoot;
}

const TEMPLATE_EXT = '.twig'; // twig.file_name_pattern par défaut des projets Symfony

/** Normalisation du FilesystemLoader de Twig : `\` → `/`, `//` → `/`. */
export function normalizeTemplateName(name: string): string {
  return name.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/** Namespace d'un nom logique, sans `@` (ni `!`) ; '' pour le namespace principal. */
export function templateNamespace(name: string): string {
  if (!name.startsWith('@')) return '';
  const slash = name.indexOf('/');
  return (slash < 0 ? name.slice(1) : name.slice(1, slash)).replace(/^!/, '');
}

/** Forme canonique pour la recherche : `@!Ns/x` (dossier d'origine d'un bundle) se résout comme `@Ns/x`. */
function lookupKey(name: string): string {
  return normalizeTemplateName(name).replace(/^@!/, '@');
}

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Index en mémoire des templates Twig. Un même nom peut exister dans plusieurs racines
 * (surcharge de bundle) : les emplacements sont triés dans l'ordre de recherche du loader.
 */
export class TemplateIndex {
  private readonly byName = new Map<string, TemplateLocation[]>();
  private readonly rootOrder: Map<TemplateRoot, number>;

  private constructor(readonly roots: readonly TemplateRoot[]) {
    this.rootOrder = new Map(roots.map((r, i) => [r, i]));
  }

  static empty(): TemplateIndex {
    return new TemplateIndex([]);
  }

  static async build(roots: readonly TemplateRoot[]): Promise<TemplateIndex> {
    const index = new TemplateIndex(roots);
    for (const root of roots) {
      let entries: string[];
      try {
        entries = await readdir(root.dir, { recursive: true });
      } catch {
        continue;
      }
      for (const rel of entries) {
        if (rel.endsWith(TEMPLATE_EXT)) index.insert(root, path.join(root.dir, rel));
      }
    }
    return index;
  }

  get size(): number {
    return this.byName.size;
  }

  private nameIn(root: TemplateRoot, file: string): string {
    const rel = path.relative(root.dir, file).split(path.sep).join('/');
    return root.namespace === '' ? rel : `@${root.namespace}/${rel}`;
  }

  private insert(root: TemplateRoot, file: string): boolean {
    const name = this.nameIn(root, file);
    const list = this.byName.get(name) ?? [];
    if (list.some((l) => l.path === file && l.root === root)) return false;
    list.push({ name, path: file, root });
    list.sort((a, b) => (this.rootOrder.get(a.root) ?? 0) - (this.rootOrder.get(b.root) ?? 0));
    this.byName.set(name, list);
    return true;
  }

  /** Noms uniques : namespace principal d'abord, puis namespaces, ordre alphabétique. */
  names(): string[] {
    return [...this.byName.keys()].sort((a, b) => {
      const na = a.startsWith('@');
      const nb = b.startsWith('@');
      if (na !== nb) return na ? 1 : -1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }

  /** Emplacements d'un nom, dans l'ordre du loader (le premier est celui que Twig charge). */
  resolve(name: string): TemplateLocation[] {
    return this.byName.get(lookupKey(name)) ?? [];
  }

  /** Noms logiques sous lesquels un fichier est indexé (`admin/x.html.twig`, `@Admin/x.html.twig`). */
  namesOf(file: string): string[] {
    const normalized = path.normalize(file);
    return this.names().filter((name) => this.byName.get(name)?.some((l) => l.path === normalized));
  }

  has(name: string): boolean {
    return this.resolve(name).length > 0;
  }

  hasNamespace(namespace: string): boolean {
    return namespace === '' || this.roots.some((r) => r.namespace === namespace);
  }

  /** Ajoute un fichier créé ; renvoie true si l'index a changé. */
  addFile(file: string): boolean {
    if (!file.endsWith(TEMPLATE_EXT)) return false;
    const normalized = path.normalize(file);
    let changed = false;
    for (const root of this.roots) {
      if (isInside(root.dir, normalized)) changed = this.insert(root, normalized) || changed;
    }
    return changed;
  }

  /** Retire un fichier supprimé ; renvoie true si l'index a changé. */
  removeFile(file: string): boolean {
    return this.removeWhere((l) => l.path === path.normalize(file));
  }

  /** Retire tous les templates sous un dossier supprimé. */
  removeDirectory(dir: string): boolean {
    const normalized = path.normalize(dir);
    return this.removeWhere((l) => isInside(normalized, l.path));
  }

  private removeWhere(predicate: (l: TemplateLocation) => boolean): boolean {
    let changed = false;
    for (const [name, list] of this.byName) {
      const kept = list.filter((l) => !predicate(l));
      if (kept.length === list.length) continue;
      changed = true;
      if (kept.length === 0) this.byName.delete(name);
      else this.byName.set(name, kept);
    }
    return changed;
  }
}
