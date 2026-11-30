// Aller à la définition : clé → sa déclaration dans chaque locale (locale par défaut d'abord) ;
// domaine → ses catalogues de la locale par défaut (sinon de toutes les locales).

import type { LocationLink, Position, Range } from 'vscode-languageserver';
import type { SourceLocation } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { domainsFor } from './translationHover';
import { type TranslationContext, translationReferenceAt } from './translationReferences';

function link(origin: Range, target: SourceLocation): LocationLink {
  const at = { line: target.line, character: target.character };
  return { originSelectionRange: origin, targetUri: pathToUri(target.path), targetRange: { start: at, end: at }, targetSelectionRange: { start: at, end: at } };
}

export function translationDefinition(ctx: TranslationContext, doc: ParsedDocument, position: Position): LocationLink[] | null {
  const ref = translationReferenceAt(ctx.parsers, doc, position);
  if (!ref || ref.dynamic || ref.name === '') return null;
  const index = ctx.translations;

  let targets: SourceLocation[];
  if (ref.kind === 'domain') {
    const files = index.hasCatalogue(ref.name, index.defaultLocale)
      ? index.catalogueFiles(ref.name, index.defaultLocale)
      : index.catalogueFiles(ref.name);
    targets = files.map((path) => ({ path, line: 0, character: 0 }));
  } else {
    targets = domainsFor(index, ref.name, ref.domain).flatMap((d) => [...index.translations(d, ref.name).values()].map((e) => e.location));
  }
  return targets.length > 0 ? targets.map((t) => link(ref.range, t)) : null;
}
