// Complétion des champs d'entités Doctrine (critères findBy / DQL du QueryBuilder).

import { type CompletionItem, CompletionItemKind, MarkupKind, type Position } from 'vscode-languageserver';
import type { EntityField } from '../index/entityIndex';
import type { ParsedDocument } from '../parsing/documents';
import { type DoctrineContext, doctrineFieldAt } from './doctrineReferences';

function shortName(fqcn: string): string {
  return fqcn.slice(fqcn.lastIndexOf('\\') + 1);
}

export function fieldDetail(field: EntityField): string {
  if (field.kind === 'association') return `${field.type ?? 'association'}${field.target ? ` → ${shortName(field.target)}` : ''}`;
  return field.type ?? '';
}

export async function doctrineCompletion(ctx: DoctrineContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const ref = await doctrineFieldAt(ctx, doc, position);
  const entity = ref ? ctx.entities.entity(ref.entity) : undefined;
  if (!ref || !entity) return null;
  const fields = entity.fields.filter((f) => f.name.startsWith(ref.prefix));
  if (fields.length === 0) return null;
  return fields.map((f, i) => {
    const label = f.name.slice(ref.prefix.length);
    return {
      label,
      kind: f.kind === 'association' ? CompletionItemKind.Reference : CompletionItemKind.Field,
      detail: fieldDetail(f),
      documentation: { kind: MarkupKind.Markdown, value: `\`${shortName(entity.fqcn)}::$${f.name.split('.')[0]}\`${f.kind === 'id' ? ' (identifiant)' : ''}` },
      sortText: String(i).padStart(6, '0'),
      textEdit: { range: ref.range, newText: label },
    };
  });
}
