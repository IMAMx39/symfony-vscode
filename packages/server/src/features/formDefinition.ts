// Aller à la définition : option de formulaire → sa déclaration dans configureOptions() ;
// nom de champ (`->add('…')`) → propriété de la classe data_class.

import type { LocationLink, Position, Range } from 'vscode-languageserver';
import type { SourceLocation } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type FormContext, formFieldAt, formOptionAt } from './formReferences';

function link(origin: Range, location: SourceLocation): LocationLink[] {
  const at = { line: location.line, character: location.character };
  return [{ originSelectionRange: origin, targetUri: pathToUri(location.path), targetRange: { start: at, end: at }, targetSelectionRange: { start: at, end: at } }];
}

export async function formDefinition(ctx: FormContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = formOptionAt(ctx.parsers, doc, position);
  if (ref) {
    if (ref.name === '') return null;
    const option = (await ctx.forms.options(ref.type))?.find((o) => o.name === ref.name);
    return option?.location ? link(ref.range, option.location) : null;
  }
  const field = formFieldAt(ctx.parsers, doc, position);
  if (!field || field.name === '') return null;
  const property = (await ctx.forms.dataProperties(field.dataClass))?.find((p) => p.name === field.name);
  return property ? link(field.range, property.location) : null;
}
