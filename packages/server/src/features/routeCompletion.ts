// Complétion des noms de routes (PHP et Twig).

import { type CompletionItem, CompletionItemKind, MarkupKind, type Position } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { unterminatedStringRange } from '../parsing/stringReferences';
import { routeMarkdown } from './routeHover';
import { type RouteContext, routeReferenceAt, routeSummary } from './routeReferences';

/** Chaîne pas encore fermée (`path('|`) : voir unterminatedStringRange. */
const UNTERMINATED: Partial<Record<ParsedDocument['grammar'], RegExp[]>> = {
  php: [/->\s*(?:redirectToRoute|generateUrl|generate)\s*\(\s*(?:(?:route|name)\s*:\s*)?(['"])([^'"]*)$/],
  twig: [/\b(?:path|url)\s*\(\s*(['"])([^'"]*)$/],
};

export function routeCompletion(ctx: RouteContext, doc: ParsedDocument, position: Position): CompletionItem[] | null {
  const ref = routeReferenceAt(ctx.parsers, doc, position);
  const range = ref ? ref.range : unterminatedStringRange(doc, position, UNTERMINATED[doc.grammar] ?? []);
  if (!range) return null;

  return ctx.routes.names().map((name, i): CompletionItem => {
    const route = ctx.routes.get(name)!;
    return {
      label: name,
      kind: CompletionItemKind.Reference,
      detail: routeSummary(route),
      documentation: { kind: MarkupKind.Markdown, value: routeMarkdown(route) },
      sortText: String(i).padStart(6, '0'),
      textEdit: { range, newText: name },
    };
  });
}
