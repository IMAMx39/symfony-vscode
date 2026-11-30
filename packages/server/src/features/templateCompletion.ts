// Complétion des noms de templates Twig dans les contextes PHP et Twig.

import path from 'node:path';
import { type CompletionItem, CompletionItemKind, type Position, type Range } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { type TemplateContext, templateReferenceAt } from './templateReferences';

export const TEMPLATE_TRIGGER_CHARACTERS = ["'", '"', '/', '@'];

/**
 * Repli textuel quand la chaîne n'est pas encore fermée (`{% extends '|`) : tree-sitter produit
 * alors un nœud ERROR et les requêtes ne trouvent rien. On regarde le texte avant le curseur.
 */
const UNTERMINATED: Record<'php' | 'twig', RegExp[]> = {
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

function unterminatedRange(doc: ParsedDocument, position: Position): Range | undefined {
  if (doc.grammar !== 'php' && doc.grammar !== 'twig') return undefined;
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  const before = line.slice(0, position.character);
  for (const re of UNTERMINATED[doc.grammar]) {
    const m = re.exec(before);
    if (!m) continue;
    // Le contenu va jusqu'au guillemet fermant s'il existe plus loin sur la ligne.
    const closing = line.indexOf(m[1]!, position.character);
    const end = closing >= 0 ? closing : position.character;
    return {
      start: { line: position.line, character: position.character - m[2]!.length },
      end: { line: position.line, character: end },
    };
  }
  return undefined;
}

export function templateCompletion(ctx: TemplateContext, doc: ParsedDocument, position: Position): CompletionItem[] | null {
  const ref = templateReferenceAt(ctx.parsers, doc, position);
  const range = ref ? ref.range : unterminatedRange(doc, position);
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
