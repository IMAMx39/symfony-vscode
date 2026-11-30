import { describe, expect, it } from 'vitest';
import { TranslationIndex } from '../../src/index/translationIndex';
import type { CatalogueFile } from '../../src/sources/translations/catalogues';

function cat(path: string, domain: string, locale: string, entries: Record<string, string>): CatalogueFile {
  return {
    path,
    domain,
    locale,
    format: 'yaml',
    entries: Object.entries(entries).map(([key, value], line) => ({ key, value, line, character: 0 })),
  };
}

const files = [
  cat('/b/acme.fr.yaml', 'acme', 'fr', { 'a.title': 'Bundle', 'a.only': 'Seul' }),
  cat('/p/messages.en.yaml', 'messages', 'en', { hello: 'Hello', 'en.only': 'English' }),
  cat('/p/messages.fr.yaml', 'messages', 'fr', { hello: 'Bonjour', bye: 'Au revoir' }),
  cat('/p/messages.de.yaml', 'messages', 'de', { hello: 'Hallo' }),
  // Le projet surcharge le bundle (fichier lu plus tard).
  cat('/p/acme.fr.yaml', 'acme', 'fr', { 'a.title': 'Projet' }),
];

describe('TranslationIndex', () => {
  const index = TranslationIndex.build(files, { defaultLocale: 'fr', fallbacks: ['en'] });

  it('domaines et clés triés', () => {
    expect(index.domains()).toEqual(['acme', 'messages']);
    expect(index.keys('messages')).toEqual(['bye', 'en.only', 'hello']);
    expect(index.keys('nope')).toEqual([]);
    expect(index.size).toBe(5);
  });

  it('traductions : locale par défaut, puis fallbacks, puis les autres par ordre alphabétique', () => {
    const t = index.translations('messages', 'hello');
    expect([...t.keys()]).toEqual(['fr', 'en', 'de']);
    expect(t.get('fr')).toEqual({ value: 'Bonjour', location: { path: '/p/messages.fr.yaml', line: 0, character: 0 } });
    expect(index.translations('messages', 'nope').size).toBe(0);
  });

  it('le dernier fichier lu l’emporte (projet > bundle)', () => {
    expect(index.translation('acme', 'a.title', 'fr')?.value).toBe('Projet');
    expect(index.translation('acme', 'a.title', 'fr')?.location.path).toBe('/p/acme.fr.yaml');
    expect(index.translation('acme', 'a.only', 'fr')?.value).toBe('Seul');
  });

  it('catalogues présents par domaine et locale', () => {
    expect(index.hasDomain('messages')).toBe(true);
    expect(index.hasDomain('nope')).toBe(false);
    expect(index.hasCatalogue('messages', 'fr')).toBe(true);
    expect(index.hasCatalogue('acme', 'en')).toBe(false);
    expect(index.catalogueFiles('messages', 'fr')).toEqual(['/p/messages.fr.yaml']);
  });

  it('index vide', () => {
    const empty = TranslationIndex.empty();
    expect(empty.size).toBe(0);
    expect(empty.domains()).toEqual([]);
    expect(empty.defaultLocale).toBe('en');
  });
});
