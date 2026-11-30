// Aller à la définition (Ctrl+clic) sur un nom de template Twig.

import type { LocationLink, Position } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type TemplateContext, templateReferenceAt } from './templateReferences';

const FILE_START = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

/**
 * Fichier(s) du template sous le curseur. Plusieurs cibles si le nom existe dans plusieurs
 * racines (surcharge de bundle) : la première est celle que Twig charge.
 */
export function templateDefinition(ctx: TemplateContext, doc: ParsedDocument, position: Position): LocationLink[] | null {
  const ref = templateReferenceAt(ctx.parsers, doc, position);
  if (!ref || ref.dynamic) return null;
  const locations = ctx.index.resolve(ref.name);
  if (locations.length === 0) return null;
  return locations.map((l) => ({
    originSelectionRange: ref.range,
    targetUri: pathToUri(l.path),
    targetRange: FILE_START,
    targetSelectionRange: FILE_START,
  }));
}
