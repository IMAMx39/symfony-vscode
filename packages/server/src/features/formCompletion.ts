// Complétion des options d'un type de formulaire, et des noms de champs d'après data_class.

import { type CompletionItem, CompletionItemKind, type Position } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { type FormContext, formFieldAt, formOptionAt } from './formReferences';

function shortName(fqcn: string): string {
  return fqcn.slice(fqcn.lastIndexOf('\\') + 1);
}

export async function formCompletion(ctx: FormContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const ref = formOptionAt(ctx.parsers, doc, position);
  if (!ref) return formFieldCompletion(ctx, doc, position);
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

/** Propriétés de la classe de données pas encore ajoutées au formulaire. */
async function formFieldCompletion(ctx: FormContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const field = formFieldAt(ctx.parsers, doc, position);
  if (!field) return null;
  const properties = (await ctx.forms.dataProperties(field.dataClass))?.filter((p) => !field.added.includes(p.name));
  if (!properties || properties.length === 0) return null;
  return properties.map((p, i) => ({
    label: p.name,
    kind: CompletionItemKind.Field,
    detail: shortName(p.declaredBy),
    sortText: String(i).padStart(6, '0'),
    textEdit: { range: field.range, newText: p.name },
  }));
}
