// Aller à la définition : ID de service → classe PHP (alias suivis) ; paramètre → sa déclaration YAML.

import type { LocationLink, Position } from 'vscode-languageserver';
import type { SourceLocation } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type ServiceContext, symbolReferenceAt } from './serviceReferences';

export async function serviceDefinition(ctx: ServiceContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = symbolReferenceAt(ctx.parsers, doc, position);
  if (!ref || ref.name === '') return null;

  let target: SourceLocation | undefined;
  if (ref.kind === 'service') {
    const cls = ctx.services.resolveClass(ref.name);
    if (cls) target = await ctx.locateClass(cls);
    target ??= ctx.services.getService(ref.name)?.declaration;
  } else {
    target = ctx.services.getParameter(ref.name)?.declaration;
  }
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
