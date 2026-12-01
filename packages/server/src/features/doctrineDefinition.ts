// Aller à la définition : champ d'entité (critère ou DQL) → propriété mappée ; entité d'un DQL → sa classe.

import type { LocationLink, Position } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type DoctrineContext, doctrineEntityAt, doctrineFieldAt } from './doctrineReferences';

export async function doctrineDefinition(ctx: DoctrineContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const entityRef = await doctrineEntityAt(ctx, doc, position);
  if (entityRef) {
    const entity = ctx.entities.entity(entityRef.name);
    if (!entity) return null;
    const at = { line: entity.location.line, character: entity.location.character };
    return [{ originSelectionRange: entityRef.range, targetUri: pathToUri(entity.location.path), targetRange: { start: at, end: at }, targetSelectionRange: { start: at, end: at } }];
  }
  const ref = await doctrineFieldAt(ctx, doc, position);
  if (!ref || ref.path === '') return null;
  const field = ctx.entities.field(ref.entity, ref.path);
  if (!field) return null;
  const at = { line: field.location.line, character: field.location.character };
  return [
    {
      originSelectionRange: ref.pathRange,
      targetUri: pathToUri(field.location.path),
      targetRange: { start: at, end: at },
      targetSelectionRange: { start: at, end: at },
    },
  ];
}
