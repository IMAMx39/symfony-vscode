// Survol d'une clé de traduction : traductions par locale (locale par défaut d'abord).

import { type Hover, MarkupKind, type Position } from 'vscode-languageserver';
import type { TranslationEntry, TranslationIndex } from '../index/translationIndex';
import type { ParsedDocument } from '../parsing/documents';
import { type TranslationContext, translationReferenceAt } from './translationReferences';

const MAX_VALUE = 200;

function cell(value: string): string {
  const flat = value.replace(/\s*\n\s*/g, ' ');
  const short = flat.length > MAX_VALUE ? `${flat.slice(0, MAX_VALUE - 1)}…` : flat;
  return short.replace(/\\/g, '\\\\').replace(/\|/g, '\\|') || '*(vide)*';
}

/** Domaines où chercher une clé : le domaine connu, sinon tous ceux qui la contiennent. */
export function domainsFor(index: TranslationIndex, key: string, domain: string | undefined): string[] {
  if (domain !== undefined) return [domain];
  return index.domains().filter((d) => index.translations(d, key).size > 0);
}

export function translationMarkdown(index: TranslationIndex, domain: string, key: string, translations: Map<string, TranslationEntry>): string {
  const lines = [`**${key}** · domaine \`${domain}\``, ''];
  if (!translations.has(index.defaultLocale)) {
    lines.push(`⚠ Clé absente de la locale par défaut \`${index.defaultLocale}\``, '');
  }
  lines.push('| Locale | Traduction |', '|---|---|');
  for (const [locale, entry] of translations) lines.push(`| ${locale} | ${cell(entry.value)} |`);
  return lines.join('\n');
}

export function translationHover(ctx: TranslationContext, doc: ParsedDocument, position: Position): Hover | null {
  const ref = translationReferenceAt(ctx.parsers, doc, position);
  if (!ref || ref.kind !== 'key' || ref.dynamic || ref.name === '') return null;
  const parts = domainsFor(ctx.translations, ref.name, ref.domain)
    .map((d) => ({ d, t: ctx.translations.translations(d, ref.name) }))
    .filter(({ t }) => t.size > 0)
    .map(({ d, t }) => translationMarkdown(ctx.translations, d, ref.name, t));
  if (parts.length === 0) return null;
  return { contents: { kind: MarkupKind.Markdown, value: parts.join('\n\n---\n\n') }, range: ref.range };
}
