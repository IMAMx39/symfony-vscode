// Inlay hints : traduction (locale par défaut, puis fallbacks) après une clé de traduction
// (`'clé'|trans`, `->trans('clé')`, `{% trans %}clé{% endtrans %}`), chemin de la route après son
// nom (`path('x')`, `generateUrl('x')`, `redirectToRoute('x')`). Mêmes détections que la complétion.

import { type InlayHint, type Position, type Range } from 'vscode-languageserver';
import type { RouteIndex } from '../index/routeIndex';
import type { TranslationIndex } from '../index/translationIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { offsetAt, positionAt } from '../parsing/twigScan';
import type { InlayHintSettings } from '../project/settings';
import { findRouteReferences, isCertainRouteReference } from './routeReferences';
import { findTranslationReferences } from './translationReferences';

export interface InlayHintContext {
  parsers: Parsers;
  translations: TranslationIndex;
  routes: RouteIndex;
}

const MAX_LABEL = 40;

/** Texte d'un indice : sur une ligne, tronqué. */
export function hintLabel(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL)}…` : flat;
}

function inRange(range: Range, position: Position): boolean {
  const after = (a: Position, b: Position) => a.line > b.line || (a.line === b.line && a.character >= b.character);
  return after(position, range.start) && after(range.end, position);
}

/** Position juste après la chaîne (guillemet fermant compris s'il y en a un). */
function afterString(doc: ParsedDocument, end: Position): Position {
  const offset = offsetAt(doc.text, end);
  const next = doc.text[offset];
  return next === "'" || next === '"' ? positionAt(doc.text, offset + 1) : end;
}

/** Traduction affichée : locale par défaut, sinon le premier fallback qui la déclare. */
function translated(translations: TranslationIndex, domain: string, key: string): { value: string; locale: string } | undefined {
  for (const locale of [translations.defaultLocale, ...translations.fallbacks]) {
    const entry = translations.translation(domain, key, locale);
    if (entry && entry.value !== '') return { value: entry.value, locale };
  }
  return undefined;
}

export function symfonyInlayHints(ctx: InlayHintContext, doc: ParsedDocument, range: Range, settings: InlayHintSettings): InlayHint[] {
  if (doc.grammar !== 'php' && doc.grammar !== 'twig') return [];
  const hints: InlayHint[] = [];
  if (settings.translations) {
    for (const ref of findTranslationReferences(ctx.parsers, doc)) {
      if (ref.kind !== 'key' || ref.dynamic || ref.domain === undefined || !inRange(range, ref.range.end)) continue;
      const found = translated(ctx.translations, ref.domain, ref.name);
      if (!found) continue;
      hints.push({ position: afterString(doc, ref.range.end), label: hintLabel(found.value), paddingLeft: true, tooltip: `${ref.domain} · ${found.locale}` });
    }
  }
  if (settings.routes) {
    for (const ref of findRouteReferences(ctx.parsers, doc)) {
      if (ref.dynamic || !isCertainRouteReference(ref) || !inRange(range, ref.range.end)) continue;
      const route = ctx.routes.get(ref.name);
      if (!route) continue;
      const methods = route.methods.length > 0 ? route.methods.join('|') : 'ANY';
      hints.push({ position: afterString(doc, ref.range.end), label: hintLabel(route.path), paddingLeft: true, tooltip: `${methods} · ${route.name}` });
    }
  }
  return hints.sort((a, b) => a.position.line - b.position.line || a.position.character - b.position.character);
}
