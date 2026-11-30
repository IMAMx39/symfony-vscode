// Aller à la définition : option de formulaire → sa déclaration dans configureOptions().

import type { LocationLink, Position } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type FormContext, formOptionAt } from './formReferences';

export async function formDefinition(ctx: FormContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = formOptionAt(ctx.parsers, doc, position);
  if (!ref || ref.name === '') return null;
  const option = (await ctx.forms.options(ref.type))?.find((o) => o.name === ref.name);
  if (!option?.location) return null;
  const at = { line: option.location.line, character: option.location.character };
  return [
    {
      originSelectionRange: ref.range,
      targetUri: pathToUri(option.location.path),
      targetRange: { start: at, end: at },
      targetSelectionRange: { start: at, end: at },
    },
  ];
}
