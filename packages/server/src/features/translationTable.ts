// Gestionnaire de traductions : tableau clés × locales par domaine, et modification d'une cellule.
//   - tableau : catalogues du projet seulement (pas ceux de vendor/), dans l'ordre de chargement
//     (le dernier catalogue qui déclare une clé gagne, comme l'index) ; plus les clés utilisées
//     dans le code mais absentes de tous les catalogues (bundles compris) ; usages par clé, un
//     usage de domaine inconnu (variable) comptant pour tous les domaines ;
//   - modification : valeur remplacée dans le fichier qui la déclare (YAML : le scalaire ; XLIFF :
//     le <target>), sinon clé ajoutée au catalogue simple de la locale (comme « Ajouter la clé »),
//     sinon catalogue `<domaine>.<locale>.yaml` créé à côté de ceux du domaine (default_path sinon).
// Les modifications sont des WorkspaceEdit : le client les applique (annulables) et enregistre.

import path from 'node:path';
import type { Location, Range, WorkspaceEdit } from 'vscode-languageserver';
import { t } from '../i18n';
import type { TranslationIndex } from '../index/translationIndex';
import type { UsageIndex } from '../index/usageIndex';
import { pathToUri } from '../project/uri';
import {
  type Insertion,
  type Replacement,
  xliffInsertion,
  xliffTargetReplacement,
  yamlInsertion,
  yamlValueReplacement,
} from '../sources/translations/catalogueEdit';
import type { CatalogueFile, CatalogueFormat } from '../sources/translations/catalogues';
import { createFileEdit, isProjectFile, positionAt, relativePath } from './workspaceEdits';

export interface TranslationTableContext {
  projectRoot: string;
  /** Catalogues dans l'ordre de chargement de Symfony (bundles compris). */
  catalogues: readonly CatalogueFile[];
  translations: TranslationIndex;
  usages: UsageIndex;
  /** `framework.translator.default_path`. */
  defaultPath: string;
}

export interface TranslationCell {
  value: string;
  /** Catalogue qui déclare la valeur, relatif à la racine du projet. */
  file: string;
  uri: string;
  range: Range;
}

export interface TranslationRow {
  key: string;
  /** locale → traduction (ordre des locales du tableau). */
  cells: Record<string, TranslationCell>;
  usages: Location[];
  /** false : clé utilisée dans le code mais absente de tous les catalogues. */
  declared: boolean;
}

export interface TranslationDomainTable {
  domain: string;
  /** locale → catalogues du projet (relatifs), dans l'ordre de chargement. */
  catalogues: Record<string, string[]>;
  rows: TranslationRow[];
}

export interface TranslationTable {
  root: string;
  defaultLocale: string;
  /** Locale par défaut, fallbacks, puis les autres locales des catalogues du projet. */
  locales: string[];
  domains: TranslationDomainTable[];
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function emptyDomain(domain: string): { domain: string; catalogues: Record<string, string[]>; rows: Map<string, TranslationRow> } {
  return { domain, catalogues: {}, rows: new Map() };
}

export function translationTable(ctx: TranslationTableContext): TranslationTable {
  const root = ctx.projectRoot;
  const project = ctx.catalogues.filter((c) => isProjectFile(root, c.path));
  const { defaultLocale, fallbacks } = ctx.translations;
  const others = [...new Set(project.map((c) => c.locale))].filter((l) => l !== defaultLocale && !fallbacks.includes(l)).sort(byName);
  const locales = [...new Set([defaultLocale, ...fallbacks, ...others])];

  const domains = new Map<string, ReturnType<typeof emptyDomain>>();
  const domainOf = (name: string) => {
    let d = domains.get(name);
    if (!d) domains.set(name, (d = emptyDomain(name)));
    return d;
  };

  for (const catalogue of project) {
    const d = domainOf(catalogue.domain);
    const file = relativePath(root, catalogue.path);
    (d.catalogues[catalogue.locale] ??= []).push(file);
    const uri = pathToUri(catalogue.path);
    for (const e of catalogue.entries) {
      let row = d.rows.get(e.key);
      if (!row) d.rows.set(e.key, (row = { key: e.key, cells: {}, usages: [], declared: true }));
      const at = { line: e.line, character: e.character };
      row.cells[catalogue.locale] = { value: e.value, file, uri, range: { start: at, end: at } };
    }
  }

  // Usages : domaine connu d'abord (crée les lignes des clés absentes de tout catalogue), puis
  // domaine inconnu, compté pour chaque domaine qui a la clé.
  const unknownDomain: Array<{ key: string; location: Location }> = [];
  for (const key of ctx.usages.names('translation')) {
    for (const u of ctx.usages.usages('translation', key)) {
      const location: Location = { uri: pathToUri(u.path), range: u.range };
      if (u.domain === undefined) {
        unknownDomain.push({ key, location });
        continue;
      }
      let row = domains.get(u.domain)?.rows.get(key);
      if (!row) {
        if (ctx.translations.translations(u.domain, key).size > 0) continue; // fournie par un bundle
        domainOf(u.domain).rows.set(key, (row = { key, cells: {}, usages: [], declared: false }));
      }
      row.usages.push(location);
    }
  }
  for (const { key, location } of unknownDomain) {
    for (const d of domains.values()) d.rows.get(key)?.usages.push(location);
  }

  const rank = (l: string) => locales.indexOf(l);
  return {
    root,
    defaultLocale,
    locales,
    domains: [...domains.values()]
      .sort((a, b) => byName(a.domain, b.domain))
      .map((d) => ({
        domain: d.domain,
        catalogues: d.catalogues,
        rows: [...d.rows.values()]
          .sort((a, b) => byName(a.key, b.key))
          .map((row) => ({
            ...row,
            cells: Object.fromEntries(Object.entries(row.cells).sort(([a], [b]) => rank(a) - rank(b))),
          })),
      })),
  };
}

// ---------------------------------------------------------------------------------------------
// Modification d'une cellule

export interface TranslationEditRequest {
  domain: string;
  locale: string;
  key: string;
  value: string;
}

export type TranslationEditResult = { edit: WorkspaceEdit; file: string; created: boolean } | { error: string };

/** Noms qui deviennent une partie d'un nom de fichier `<domaine>.<locale>.yaml`. */
const DOMAIN_NAME = /^[\w-]+(?:\.[\w-]+)*$/;
const LOCALE_NAME = /^[\w@-]+$/;

function replacementFor(format: CatalogueFormat, text: string, key: string, value: string): Replacement | undefined {
  if (format === 'yaml') return yamlValueReplacement(text, key, value);
  if (format === 'xliff') return xliffTargetReplacement(text, key, value);
  return undefined;
}

function insertionFor(format: CatalogueFormat, text: string, key: string, value: string): Insertion | undefined {
  if (format === 'yaml') return yamlInsertion(text, key, value);
  if (format === 'xliff') return xliffInsertion(text, key, value);
  return undefined;
}

function textEdit(file: string, text: string, r: Replacement): WorkspaceEdit {
  const range = { start: positionAt(text, r.offset), end: positionAt(text, r.offset + r.length) };
  return { changes: { [pathToUri(file)]: [{ range, newText: r.text }] } };
}

export async function translationEdit(
  ctx: TranslationTableContext,
  request: TranslationEditRequest,
  readText: (file: string) => Promise<string>,
): Promise<TranslationEditResult> {
  const { domain, locale, key, value } = request;
  if (!DOMAIN_NAME.test(domain)) return { error: t('Invalid domain: {0}', domain) };
  if (!LOCALE_NAME.test(locale)) return { error: t('Invalid locale: {0}', locale) };
  if (key === '') return { error: t('Empty key') };
  const root = ctx.projectRoot;
  const ofDomain = ctx.catalogues.filter((c) => c.domain === domain && isProjectFile(root, c.path));
  const ofLocale = ofDomain.filter((c) => c.locale === locale);

  // 1. Valeur existante : dans le dernier catalogue qui déclare la clé.
  const declaring = [...ofLocale].reverse().find((c) => c.entries.some((e) => e.key === key));
  if (declaring) {
    if (declaring.format === 'json') return { error: t('JSON format not supported: {0}', relativePath(root, declaring.path)) };
    const text = await readText(declaring.path);
    const replacement = replacementFor(declaring.format, text, key, value);
    if (replacement) return { edit: textEdit(declaring.path, text, replacement), file: declaring.path, created: false };
  }

  // 2. Clé absente : catalogue simple d'abord, variante ICU (`+intl-icu`) ensuite.
  const candidates = ofLocale
    .filter((c) => c.format !== 'json')
    .sort((a, b) => Number(a.path.includes('+intl-icu.')) - Number(b.path.includes('+intl-icu.')));
  for (const catalogue of candidates) {
    const text = await readText(catalogue.path);
    const insertion = insertionFor(catalogue.format, text, key, value);
    if (insertion) {
      return { edit: textEdit(catalogue.path, text, { offset: insertion.offset, length: 0, text: insertion.text }), file: catalogue.path, created: false };
    }
  }
  if (ofLocale.length > 0) return { error: t('Cannot modify {0}', relativePath(root, ofLocale[0]!.path)) };

  // 3. Pas de catalogue dans cette locale : à côté de ceux du domaine (locale par défaut d'abord).
  const sibling = ofDomain.find((c) => c.locale === ctx.translations.defaultLocale) ?? ofDomain[0];
  const file = path.join(sibling ? path.dirname(sibling.path) : ctx.defaultPath, `${domain}.${locale}.yaml`);
  if (!isProjectFile(root, file)) return { error: t('Outside the project: {0}', file) };
  return { edit: createFileEdit(file, yamlInsertion('', key, value)?.text ?? ''), file, created: true };
}
