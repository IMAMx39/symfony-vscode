// Index des traductions : domaine → clé → locale → traduction. Construit à partir des catalogues
// dans l'ordre de chargement de Symfony : un catalogue lu plus tard surcharge les précédents.

import type { CatalogueFile } from '../sources/translations/catalogues';
import type { SourceLocation } from './routeIndex';

export interface TranslationEntry {
  value: string;
  location: SourceLocation;
}

export interface TranslationLocales {
  defaultLocale: string;
  fallbacks: string[];
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class TranslationIndex {
  private constructor(
    /** domaine → clé → locale → traduction */
    private readonly data: Map<string, Map<string, Map<string, TranslationEntry>>>,
    /** `domaine\0locale` → fichiers */
    private readonly catalogues: Map<string, string[]>,
    readonly defaultLocale: string,
    readonly fallbacks: readonly string[],
  ) {}

  static empty(): TranslationIndex {
    return new TranslationIndex(new Map(), new Map(), 'en', []);
  }

  static build(files: readonly CatalogueFile[], locales: TranslationLocales): TranslationIndex {
    const data = new Map<string, Map<string, Map<string, TranslationEntry>>>();
    const catalogues = new Map<string, string[]>();
    for (const file of files) {
      const id = `${file.domain}\0${file.locale}`;
      catalogues.set(id, [...(catalogues.get(id) ?? []), file.path]);
      let domain = data.get(file.domain);
      if (!domain) data.set(file.domain, (domain = new Map()));
      for (const e of file.entries) {
        let byLocale = domain.get(e.key);
        if (!byLocale) domain.set(e.key, (byLocale = new Map()));
        byLocale.set(file.locale, { value: e.value, location: { path: file.path, line: e.line, character: e.character } });
      }
    }
    return new TranslationIndex(data, catalogues, locales.defaultLocale, locales.fallbacks);
  }

  /** Nombre de couples (domaine, clé). */
  get size(): number {
    let n = 0;
    for (const keys of this.data.values()) n += keys.size;
    return n;
  }

  domains(): string[] {
    return [...this.data.keys()].sort(byName);
  }

  hasDomain(domain: string): boolean {
    return this.data.has(domain);
  }

  keys(domain: string): string[] {
    return [...(this.data.get(domain)?.keys() ?? [])].sort(byName);
  }

  /** Un catalogue (même vide) existe pour ce domaine dans cette locale. */
  hasCatalogue(domain: string, locale: string): boolean {
    return this.catalogues.has(`${domain}\0${locale}`);
  }

  /** Fichiers d'un domaine dans une locale, ou dans toutes (ordre d'affichage des locales). */
  catalogueFiles(domain: string, locale?: string): string[] {
    if (locale !== undefined) return this.catalogues.get(`${domain}\0${locale}`) ?? [];
    return [...this.catalogues.entries()]
      .map(([id, files]) => ({ locale: id.slice(id.indexOf('\0') + 1), d: id.slice(0, id.indexOf('\0')), files }))
      .filter((c) => c.d === domain)
      .sort((a, b) => this.localeRank(a.locale) - this.localeRank(b.locale) || byName(a.locale, b.locale))
      .flatMap((c) => c.files);
  }

  /** Locales dans l'ordre d'affichage : par défaut, fallbacks, puis les autres (alphabétique). */
  private localeRank(locale: string): number {
    if (locale === this.defaultLocale) return 0;
    const i = this.fallbacks.indexOf(locale);
    return i >= 0 ? 1 + i : 1 + this.fallbacks.length;
  }

  /** Traductions d'une clé par locale (ordre d'affichage). */
  translations(domain: string, key: string): Map<string, TranslationEntry> {
    const byLocale = this.data.get(domain)?.get(key);
    if (!byLocale) return new Map();
    const sorted = [...byLocale.entries()].sort(
      ([a], [b]) => this.localeRank(a) - this.localeRank(b) || byName(a, b),
    );
    return new Map(sorted);
  }

  /** Entrées retenues dont la déclaration est dans ce fichier de catalogue, par ligne. */
  entriesIn(file: string): Array<{ domain: string; key: string; locale: string; location: SourceLocation }> {
    const found: Array<{ domain: string; key: string; locale: string; location: SourceLocation }> = [];
    for (const [domain, keys] of this.data) {
      for (const [key, byLocale] of keys) {
        for (const [locale, entry] of byLocale) {
          if (entry.location.path === file) found.push({ domain, key, locale, location: entry.location });
        }
      }
    }
    return found.sort((a, b) => a.location.line - b.location.line || a.location.character - b.location.character);
  }

  translation(domain: string, key: string, locale: string): TranslationEntry | undefined {
    return this.data.get(domain)?.get(key)?.get(locale);
  }
}
