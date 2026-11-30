// Détection des noms de templates dans un document (PHP ou Twig), partagée par la
// complétion, la définition et les diagnostics. Les contextes sont décrits par les
// requêtes parsing/queries/<grammaire>/template-*.scm (capture @template = la chaîne).

import type { Position } from 'vscode-languageserver';
import type { TemplateIndex } from '../index/templateIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { GrammarName, Parsers } from '../parsing/parsers';
import { type StringReference, findStringReferences, rangeContains } from '../parsing/stringReferences';

export type TemplateReference = StringReference;

/** Ce dont les fonctionnalités « templates » ont besoin. */
export interface TemplateContext {
  parsers: Parsers;
  index: TemplateIndex;
  projectRoot: string;
  /** vendor/ lu : les namespaces de bundles sont connus (sinon on ne signale pas un namespace inconnu). */
  vendorAvailable: boolean;
}

const QUERIES: Partial<Record<GrammarName, readonly string[]>> = {
  php: ['template-call', 'template-attribute'],
  twig: ['template-tag', 'template-function'],
};

/** Références de templates du document, dans l'ordre du texte. */
export function findTemplateReferences(parsers: Parsers, doc: ParsedDocument, around?: Position): TemplateReference[] {
  return findStringReferences(parsers, doc, QUERIES[doc.grammar] ?? [], 'template', around);
}

/** Référence dont le contenu contient la position (bornes incluses), ou undefined. */
export function templateReferenceAt(parsers: Parsers, doc: ParsedDocument, position: Position): TemplateReference | undefined {
  return findTemplateReferences(parsers, doc, position).find((r) => rangeContains(r.range, position));
}
