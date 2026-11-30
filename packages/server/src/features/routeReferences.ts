// Détection des noms de routes : redirectToRoute / generateUrl / generate en PHP,
// path() / url() en Twig (requêtes parsing/queries/<grammaire>/route-*.scm, capture @route).

import type { Position } from 'vscode-languageserver';
import type { RouteIndex, RouteInfo, SourceLocation } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { GrammarName, Parsers } from '../parsing/parsers';
import { type StringReference, findStringReferences, rangeContains } from '../parsing/stringReferences';

export type RouteReference = StringReference;

/** Ce dont les fonctionnalités « routes » ont besoin. */
export interface RouteContext {
  parsers: Parsers;
  routes: RouteIndex;
  projectRoot: string;
  /** `Classe::méthode` → position de la méthode (PSR-4 + tree-sitter). */
  locateController(controller: string): Promise<SourceLocation | undefined>;
}

const QUERIES: Partial<Record<GrammarName, readonly string[]>> = {
  php: ['route-call'],
  twig: ['route-function'],
};

export function findRouteReferences(parsers: Parsers, doc: ParsedDocument, around?: Position): RouteReference[] {
  return findStringReferences(parsers, doc, QUERIES[doc.grammar] ?? [], 'route', around);
}

export function routeReferenceAt(parsers: Parsers, doc: ParsedDocument, position: Position): RouteReference | undefined {
  return findRouteReferences(parsers, doc, position).find((r) => rangeContains(r.range, position));
}

/**
 * `->generate()` est un nom de méthode très répandu (UUID, PDF, jetons…) : sans analyse de
 * types, on ne le tient pour une génération d'URL que si l'objet ressemble à un routeur.
 */
export function isCertainRouteReference(ref: RouteReference): boolean {
  if (ref.context['method'] !== 'generate') return true;
  return /router|url|generator/i.test(ref.context['object'] ?? '');
}

/** `GET|HEAD /blog/{slug}` */
export function routeSummary(route: RouteInfo): string {
  return `${route.methods.length ? route.methods.join('|') : 'ANY'} ${route.path}`;
}
