// Complétion des options d'un type de formulaire.

import { type CompletionItem, CompletionItemKind, type Position } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { type FormContext, formOptionAt } from './formReferences';

function shortName(fqcn: string): string {
  return fqcn.slice(fqcn.lastIndexOf('\\') + 1);
}

export async function formCompletion(ctx: FormContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const ref = formOptionAt(ctx.parsers, doc, position);
  if (!ref) return null;
  const options = await ctx.forms.options(ref.type);
  if (!options || options.length === 0) return null;
  return options.map((o, i) => ({
    label: o.name,
    kind: CompletionItemKind.Property,
    detail: o.declaredBy ? shortName(o.declaredBy) : '',
    sortText: String(i).padStart(6, '0'),
    textEdit: { range: ref.range, newText: o.name },
  }));
}
