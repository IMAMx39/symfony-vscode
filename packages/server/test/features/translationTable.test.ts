import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CreateFile, TextDocumentEdit, TextEdit, WorkspaceEdit } from 'vscode-languageserver';
import { type TranslationTableContext, translationEdit, translationTable } from '../../src/features/translationTable';
import { TranslationIndex } from '../../src/index/translationIndex';
import { UsageIndex } from '../../src/index/usageIndex';
import { uriToPath } from '../../src/project/uri';
import type { CatalogueFile } from '../../src/sources/translations/catalogues';
import { readTranslationConfig } from '../../src/sources/translations/translationConfig';
import { discoverTranslationDirs, loadCatalogueFiles } from '../../src/sources/translations/translationFiles';
import { fixtureRoot } from '../helpers';

const rel = (file: string) => path.relative(fixtureRoot, file).split(path.sep).join('/');
const range = (line: number, character: number) => ({ start: { line, character }, end: { line, character } });

let catalogues: CatalogueFile[];
let translations: TranslationIndex;
beforeAll(async () => {
  const config = await readTranslationConfig(fixtureRoot, (n) => (n === 'app.default_locale' ? 'fr' : undefined));
  const locales = { defaultLocale: config.defaultLocale ?? 'en', fallbacks: config.fallbacks };
  catalogues = await loadCatalogueFiles(await discoverTranslationDirs(fixtureRoot, config), locales);
  translations = TranslationIndex.build(catalogues, locales);
});

/** Usages synthétiques : home.title ×2 (messages) + 1 de domaine inconnu, deux clés absentes de tout catalogue. */
function usages(): UsageIndex {
  const index = UsageIndex.empty();
  const file = path.join(fixtureRoot, 'templates', 'x.html.twig');
  index.setFile(file, [
    { kind: 'translation', name: 'home.title', domain: 'messages', path: file, range: range(1, 4) },
    { kind: 'translation', name: 'home.title', domain: 'messages', path: file, range: range(2, 4) },
    { kind: 'translation', name: 'home.title', path: file, range: range(3, 4) },
    { kind: 'translation', name: 'nav.missing', domain: 'messages', path: file, range: range(4, 4) },
    { kind: 'translation', name: 'shop.cart', domain: 'shop', path: file, range: range(5, 4) },
  ]);
  return index;
}

const ctx = (): TranslationTableContext => ({
  projectRoot: fixtureRoot,
  catalogues,
  translations,
  usages: usages(),
  defaultPath: path.join(fixtureRoot, 'translations'),
});

describe('tableau des traductions', () => {
  it('locales : par défaut, fallbacks, puis celles des catalogues du projet', () => {
    const table = translationTable(ctx());
    expect(table.defaultLocale).toBe('fr');
    expect(table.locales).toEqual(['fr', 'en']);
  });

  it('domaines des catalogues du projet (pas des bundles), plus ceux des clés utilisées absentes', () => {
    expect(translationTable(ctx()).domains.map((d) => d.domain)).toEqual(['admin', 'emails', 'messages', 'shop']);
  });

  it('catalogues de chaque domaine par locale, dans l’ordre de chargement', () => {
    const messages = translationTable(ctx()).domains.find((d) => d.domain === 'messages')!;
    expect(messages.catalogues).toEqual({
      fr: ['translations/messages+intl-icu.fr.yaml', 'translations/messages.fr.yaml'],
      en: ['translations/messages.en.xlf'],
    });
  });

  it('une ligne par clé, une cellule par locale traduite (valeur et emplacement)', () => {
    const messages = translationTable(ctx()).domains.find((d) => d.domain === 'messages')!;
    expect(messages.rows.map((r) => r.key)).toEqual([
      'Welcome to %site%',
      'cart.items',
      'contact.success',
      'home.english_only',
      'home.subtitle',
      'home.title',
      'nav.blog',
      'nav.missing',
    ]);
    const title = messages.rows.find((r) => r.key === 'home.title')!;
    expect(title.declared).toBe(true);
    expect(Object.keys(title.cells)).toEqual(['fr', 'en']);
    expect(title.cells.fr).toMatchObject({ value: 'Bienvenue', file: 'translations/messages.fr.yaml', range: range(1, 4) });
    expect(title.cells.en).toMatchObject({ value: 'Welcome', file: 'translations/messages.en.xlf' });
    expect(uriToPath(title.cells.fr!.uri)).toBe(path.join(fixtureRoot, 'translations', 'messages.fr.yaml'));

    const icu = messages.rows.find((r) => r.key === 'cart.items')!;
    expect(icu.cells.fr?.file).toBe('translations/messages+intl-icu.fr.yaml');
    expect(Object.keys(messages.rows.find((r) => r.key === 'home.english_only')!.cells)).toEqual(['en']);
  });

  it('usages par clé (un domaine inconnu compte pour tous) ; clés utilisées mais absentes de tout catalogue', () => {
    const table = translationTable(ctx());
    const messages = table.domains.find((d) => d.domain === 'messages')!;
    expect(messages.rows.find((r) => r.key === 'home.title')!.usages.map((u) => u.range.start.line)).toEqual([1, 2, 3]);
    expect(messages.rows.find((r) => r.key === 'nav.blog')!.usages).toEqual([]);
    expect(messages.rows.find((r) => r.key === 'nav.missing')).toMatchObject({ declared: false, cells: {} });
    const shop = table.domains.find((d) => d.domain === 'shop')!;
    expect(shop).toMatchObject({ catalogues: {}, rows: [{ key: 'shop.cart', declared: false, cells: {} }] });
  });
});

describe('édition d’une cellule', () => {
  const readText = (file: string) => readFile(file, 'utf8');

  /** Fichier modifié (ou créé) et son texte après application de la modification. */
  async function applied(edit: WorkspaceEdit): Promise<{ file: string; text: string; created: boolean }> {
    const create = edit.documentChanges?.find((c): c is CreateFile => 'kind' in c && c.kind === 'create');
    if (create) {
      const doc = edit.documentChanges?.find((c): c is TextDocumentEdit => 'textDocument' in c);
      return { file: rel(uriToPath(create.uri)), text: (doc?.edits[0] as TextEdit | undefined)?.newText ?? '', created: true };
    }
    const [[uri, edits]] = Object.entries(edit.changes ?? {}) as [[string, TextEdit[]]];
    const file = uriToPath(uri);
    const lines = (await readText(file)).split('\n');
    const offset = (p: { line: number; character: number }) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
    let text = lines.join('\n');
    for (const e of [...edits].sort((a, b) => offset(b.range.start) - offset(a.range.start))) {
      text = text.slice(0, offset(e.range.start)) + e.newText + text.slice(offset(e.range.end));
    }
    return { file: rel(file), text, created: false };
  }

  async function edit(domain: string, locale: string, key: string, value: string) {
    const result = await translationEdit(ctx(), { domain, locale, key, value }, readText);
    if ('error' in result) throw new Error(result.error);
    return applied(result.edit);
  }

  it('valeur existante : seule la valeur change (YAML, ICU, XLIFF 1.2 et 2.0)', async () => {
    const yaml = await edit('messages', 'fr', 'home.title', 'Accueil');
    expect(yaml.file).toBe('translations/messages.fr.yaml');
    expect(yaml.text).toBe((await readText(path.join(fixtureRoot, yaml.file))).replace('title: Bienvenue', 'title: Accueil'));

    const icu = await edit('messages', 'fr', 'cart.items', '{count, plural, other {# articles}}');
    expect(icu.file).toBe('translations/messages+intl-icu.fr.yaml');
    expect(icu.text).toBe("cart.items: '{count, plural, other {# articles}}'\n");

    const v12 = await edit('messages', 'en', 'home.subtitle', 'The demo site & more');
    expect(v12.file).toBe('translations/messages.en.xlf');
    expect(v12.text).toContain('<target>The demo site &amp; more</target>');
    expect(v12.text).not.toContain('The demo website');

    const v20 = await edit('admin', 'fr', 'dashboard.users', 'Membres');
    expect(v20.file).toBe('translations/admin.fr.xlf');
    expect(v20.text).toContain('<target>Membres</target>');
  });

  it('clé absente de la locale : ajoutée au catalogue simple de la locale (comme « Ajouter la clé »)', async () => {
    const yaml = await edit('messages', 'fr', 'home.english_only', 'Seulement en anglais');
    expect(yaml.file).toBe('translations/messages.fr.yaml');
    expect(yaml.text).toContain("    subtitle: 'Le site de démonstration'\n    english_only: 'Seulement en anglais'\n");

    const xliff = await edit('messages', 'en', 'contact.success', 'Thanks %name%, your message was sent.');
    expect(xliff.file).toBe('translations/messages.en.xlf');
    expect(xliff.text).toMatch(/<trans-unit id="[^"]+" resname="contact\.success">\n\s+<source>contact\.success<\/source>\n\s+<target>Thanks %name%, your message was sent\.<\/target>/);
  });

  it('locale sans catalogue : création à côté des catalogues du domaine, sinon dans default_path', async () => {
    expect(await edit('emails', 'en', 'welcome.subject', 'Welcome, %name%!')).toEqual({
      file: 'translations/emails/emails.en.yaml',
      text: "welcome.subject: 'Welcome, %name%!'\n",
      created: true,
    });
    expect(await edit('messages', 'de', 'nav.blog', 'Blog')).toEqual({ file: 'translations/messages.de.yaml', text: "nav.blog: 'Blog'\n", created: true });
    expect(await edit('shop', 'fr', 'shop.cart', 'Panier')).toEqual({ file: 'translations/shop.fr.yaml', text: "shop.cart: 'Panier'\n", created: true });
  });

  it('domaine ou locale invalide : erreur', async () => {
    expect(await translationEdit(ctx(), { domain: 'messages', locale: '../x', key: 'a', value: 'b' }, readText)).toHaveProperty('error');
    expect(await translationEdit(ctx(), { domain: 'a/b', locale: 'fr', key: 'a', value: 'b' }, readText)).toHaveProperty('error');
  });
});
