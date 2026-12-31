// Complétion des clés de traduction (selon le domaine) et des noms de domaines.

import { type CompletionItem, CompletionItemKind, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import { t } from '../i18n';
import type { TranslationIndex } from '../index/translationIndex';
import type { ParsedDocument } from '../parsing/documents';
import { unterminatedStringRange } from '../parsing/stringReferences';
import { translationMarkdown } from './translationHover';
import { DEFAULT_DOMAIN, type TranslationContext, translationReferenceAt } from './translationReferences';

/** Chaîne pas encore fermée (`->trans('|`) : voir unterminatedStringRange. Domaine par défaut. */
const UNTERMINATED: Partial<Record<ParsedDocument['grammar'], RegExp[]>> = {
  php: [
    /->\s*trans\s*\(\s*(?:id\s*:\s*)?(['"])([^'"]*)$/,
    /\bTranslatableMessage\s*\(\s*(?:message\s*:\s*)?(['"])([^'"]*)$/,
    // fonction t(), pas une méthode ->t() / ::t() ni une variable $t(
    /(?<![\w>$:])t\s*\(\s*(?:message\s*:\s*)?(['"])([^'"]*)$/,
  ],
  twig: [/\bt\s*\(\s*(['"])([^'"]*)$/],
};

const MAX_DETAIL = 80;

function short(value: string): string {
  const flat = value.replace(/\s+/g, ' ');
  return flat.length > MAX_DETAIL ? `${flat.slice(0, MAX_DETAIL - 1)}…` : flat;
}

/** Traduction affichée en détail : locale par défaut, sinon la première disponible `(locale)`. */
function detailFor(index: TranslationIndex, domain: string, key: string): string {
  const translations = index.translations(domain, key);
  const def = translations.get(index.defaultLocale);
  if (def) return short(def.value);
  const [locale, entry] = [...translations][0] ?? [];
  return entry ? `${short(entry.value)} (${locale})` : '';
}

function keyItems(index: TranslationIndex, domain: string | undefined, range: Range): CompletionItem[] {
  const domains = domain !== undefined ? [domain] : index.domains();
  const items: CompletionItem[] = [];
  for (const d of domains) {
    for (const key of index.keys(d)) {
      const detail = detailFor(index, d, key);
      items.push({
        label: key,
        kind: CompletionItemKind.Text,
        detail: domain !== undefined ? detail : `${detail} — ${d}`,
        documentation: { kind: MarkupKind.Markdown, value: translationMarkdown(index, d, key, index.translations(d, key)) },
        textEdit: { range, newText: key },
      });
    }
  }
  return items.map((item, i) => ({ ...item, sortText: String(i).padStart(6, '0') }));
}

function domainItems(index: TranslationIndex, range: Range): CompletionItem[] {
  return index.domains().map((domain, i) => ({
    label: domain,
    kind: CompletionItemKind.Module,
    detail: t('{0} keys', index.keys(domain).length),
    sortText: String(i).padStart(6, '0'),
    textEdit: { range, newText: domain },
  }));
}

export function translationCompletion(ctx: TranslationContext, doc: ParsedDocument, position: Position): CompletionItem[] | null {
  const ref = translationReferenceAt(ctx.parsers, doc, position);
  if (ref) {
    if (ref.dynamic) return null;
    return ref.kind === 'domain' ? domainItems(ctx.translations, ref.range) : keyItems(ctx.translations, ref.domain, ref.range);
  }
  const range = unterminatedStringRange(doc, position, UNTERMINATED[doc.grammar] ?? []);
  return range ? keyItems(ctx.translations, DEFAULT_DOMAIN, range) : null;
}
