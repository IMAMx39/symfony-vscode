// Complétion des noms de templates Twig dans les contextes PHP et Twig.

import path from 'node:path';
import { type CompletionItem, CompletionItemKind, type Position } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { unterminatedStringRange } from '../parsing/stringReferences';
import { type TemplateContext, templateReferenceAt } from './templateReferences';

export const TEMPLATE_TRIGGER_CHARACTERS = ["'", '"', '/', '@'];

/** Chaîne pas encore fermée (`{% extends '|`) : voir unterminatedStringRange. */
const UNTERMINATED: Partial<Record<ParsedDocument['grammar'], RegExp[]>> = {
  php: [
    /->\s*(?:render|renderView|renderBlock|renderBlockView|stream|htmlTemplate|textTemplate)\s*\(\s*(?:view\s*:\s*)?(['"])([^'"]*)$/,
    /#\[\s*(?:[\w\\]*\\)?Template\s*\(\s*(?:template\s*:\s*)?(['"])([^'"]*)$/,
  ],
  twig: [
    /\{%-?\s*(?:extends|include|embed|use|import|from)\s+(['"])([^'"]*)$/,
    /\{%-?\s*form_theme\s+[\w.]+\s+(['"])([^'"]*)$/,
    /\b(?:include|source)\s*\(\s*(['"])([^'"]*)$/,
  ],
};

export function templateCompletion(ctx: TemplateContext, doc: ParsedDocument, position: Position): CompletionItem[] | null {
  const ref = templateReferenceAt(ctx.parsers, doc, position);
  const range = ref ? ref.range : unterminatedStringRange(doc, position, UNTERMINATED[doc.grammar] ?? []);
  if (!range) return null;

  return ctx.index.names().map((name, i): CompletionItem => {
    const file = ctx.index.resolve(name)[0]?.path;
    return {
      label: name,
      kind: CompletionItemKind.File,
      ...(file ? { detail: path.relative(ctx.projectRoot, file).split(path.sep).join('/') } : {}),
      // Ordre de names() : namespace principal d'abord.
      sortText: String(i).padStart(6, '0'),
      textEdit: { range, newText: name },
    };
  });
}
