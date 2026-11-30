// Aller à la définition d'une route : méthode du contrôleur, sinon déclaration de la route.

import type { LocationLink, Position } from 'vscode-languageserver';
import type { SourceLocation } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type RouteContext, routeReferenceAt } from './routeReferences';

export async function routeDefinition(ctx: RouteContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = routeReferenceAt(ctx.parsers, doc, position);
  if (!ref || ref.dynamic) return null;
  const route = ctx.routes.get(ref.name);
  if (!route) return null;

  let target: SourceLocation | undefined = route.controllerLocation;
  if (!target && route.controller) target = await ctx.locateController(route.controller);
  target ??= route.declaration;
  if (!target) return null;

  const at = { line: target.line, character: target.character };
  return [
    {
      originSelectionRange: ref.range,
      targetUri: pathToUri(target.path),
      targetRange: { start: at, end: at },
      targetSelectionRange: { start: at, end: at },
    },
  ];
}
