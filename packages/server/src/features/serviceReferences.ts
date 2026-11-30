// Références à des services ('@id', alias:, #[Autowire(service: …)]) et à des paramètres
// ('%nom%', #[Autowire(param: …)], getParameter()) dans le YAML et le PHP.

import type { Position, Range } from 'vscode-languageserver';
import type { SourceLocation } from '../index/routeIndex';
import type { ServiceIndex } from '../index/serviceIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { GrammarName, Parsers } from '../parsing/parsers';
import { type StringReference, findStringReferences, rangeContains } from '../parsing/stringReferences';

export type SymbolKind = 'service' | 'parameter';

export interface SymbolReference {
  kind: SymbolKind;
  /** ID de service ou nom de paramètre (sans @ ni %). */
  name: string;
  /** Plage du nom seul. */
  range: Range;
  /** `%nom` sans % fermant (frappe en cours). */
  unclosed: boolean;
  /** `@?id` : référence facultative (pas d'erreur si le service manque). */
  optional?: boolean;
  /** Clé YAML qui porte la valeur (`alias`, `decorates`, `parent`). */
  key?: string;
}

/** Ce dont les fonctionnalités « services » ont besoin. */
export interface ServiceContext {
  parsers: Parsers;
  services: ServiceIndex;
  projectRoot: string;
  /** FQCN → position de la classe (PSR-4 + tree-sitter). */
  locateClass(fqcn: string): Promise<SourceLocation | undefined>;
}

const QUERIES: Partial<Record<GrammarName, readonly string[]>> = {
  php: ['autowire-attribute', 'parameter-call'],
  // service-key d'abord : une valeur de `alias:` est un ID même sans @.
  yaml: ['service-key', 'scalar-value'],
};

function sub(range: Range, start: number, end: number): Range {
  // Les noms tiennent sur une ligne : décalage de colonnes depuis le début du contenu.
  return {
    start: { line: range.start.line, character: range.start.character + start },
    end: { line: range.start.line, character: range.start.character + end },
  };
}

/** Segments `%nom%` d'une valeur (`%%` = % littéral). Offsets relatifs au contenu. */
export function percentSegments(content: string): Array<{ start: number; end: number; closed: boolean }> {
  const segments: Array<{ start: number; end: number; closed: boolean }> = [];
  let i = 0;
  while (i < content.length) {
    if (content[i] !== '%') {
      i++;
      continue;
    }
    if (content[i + 1] === '%') {
      i += 2;
      continue;
    }
    const close = content.indexOf('%', i + 1);
    if (close < 0) {
      segments.push({ start: i + 1, end: content.length, closed: false });
      break;
    }
    segments.push({ start: i + 1, end: close, closed: true });
    i = close + 1;
  }
  // Un nom de paramètre ne contient pas d'espace ; %env(…)% n'est pas un paramètre.
  return segments.filter((s) => {
    const name = content.slice(s.start, s.end);
    return !/\s/.test(name) && !name.startsWith('env(');
  });
}

function whole(kind: SymbolKind, ref: StringReference, offset = 0): SymbolReference {
  const key = ref.context['key'];
  return {
    kind,
    name: ref.name.slice(offset),
    range: sub(ref.range, offset, ref.name.length),
    unclosed: false,
    ...(offset === 2 ? { optional: true } : {}),
    ...(key !== undefined ? { key } : {}),
  };
}

/** Interprète une chaîne capturée selon son contexte. */
function interpret(ref: StringReference): SymbolReference[] {
  if (ref.dynamic) return [];
  const { context, name: content } = ref;
  if (context['key'] !== undefined || context['param'] === 'service') return [whole('service', ref)];
  if (context['param'] === 'param' || context['method'] === 'getParameter') return [whole('parameter', ref)];

  // Valeur libre : '@service' ou chaîne contenant des '%paramètres%'.
  if (content.startsWith('@@')) return []; // @ littéral échappé
  if (content.startsWith('@')) return [whole('service', ref, content.startsWith('@?') ? 2 : 1)];
  return percentSegments(content).map((s) => ({
    kind: 'parameter' as const,
    name: content.slice(s.start, s.end),
    range: sub(ref.range, s.start, s.end),
    unclosed: !s.closed,
  }));
}

export function findSymbolReferences(parsers: Parsers, doc: ParsedDocument, around?: Position): SymbolReference[] {
  return findStringReferences(parsers, doc, QUERIES[doc.grammar] ?? [], 'value', around).flatMap(interpret);
}

export function symbolReferenceAt(parsers: Parsers, doc: ParsedDocument, position: Position): SymbolReference | undefined {
  return findSymbolReferences(parsers, doc, position).find((r) => rangeContains(r.range, position));
}
