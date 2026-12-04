// Contexte des fonctionnalités du jalon 10 : variables d'environnement, rôles, assets / Stimulus,
// événements. Les index lents à suivre par le file watcher (fichiers .env, public/, assets/) sont
// lus à la demande, avec un cache.

import type { SecurityConfig } from '../sources/security/securityConfig';
import type { Position, Range } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { type StringReference, findStringReferences, rangeContains } from '../parsing/stringReferences';
import type { AssetFile, StimulusController } from '../sources/assets/assets';
import type { EnvIndex } from '../sources/env/envFiles';
import type { EventIndex } from '../sources/events/events';
import type { RoleIndex } from '../sources/security/roles';

export interface AssetCatalog {
  files: AssetFile[];
  controllers: StimulusController[];
}

export interface SymfonyContext {
  parsers: Parsers;
  projectRoot: string;
  env(): Promise<EnvIndex>;
  roles: RoleIndex;
  /** Pare-feux, access_control et role_hierarchy (environnement dev). */
  security: SecurityConfig;
  events: EventIndex;
  assets(): Promise<AssetCatalog>;
}

/** Chaîne sous le curseur capturée (`@value`) par l'une des requêtes. */
export function capturedStringAt(parsers: Parsers, doc: ParsedDocument, queryNames: readonly string[], position: Position): StringReference | undefined {
  return findStringReferences(parsers, doc, queryNames, 'value', position).find((r) => !r.dynamic && rangeContains(r.range, position));
}

/**
 * Chaîne pas encore fermée (`is_granted('ROLE_|`) : tree-sitter ne trouve pas la chaîne. Chaque
 * motif se termine par `(['"]?)([^'"]*)$` (guillemet ouvrant, texte tapé). Renvoie le texte tapé,
 * la plage jusqu'au guillemet fermant (s'il est sur la ligne) et les groupes du motif.
 */
export function unclosedStringAt(
  doc: ParsedDocument,
  position: Position,
  patterns: readonly RegExp[],
): { typed: string; range: Range; groups: string[] } | undefined {
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  const before = line.slice(0, position.character);
  for (const re of patterns) {
    const m = re.exec(before);
    if (!m) continue;
    const quote = m[m.length - 2] ?? '';
    const typed = m[m.length - 1] ?? '';
    const closing = quote ? line.indexOf(quote, position.character) : -1;
    let end = closing >= 0 ? closing : position.character;
    if (!quote) while (end < line.length && /[\w.\\-]/.test(line[end]!)) end++;
    return {
      typed,
      range: { start: { line: position.line, character: position.character - typed.length }, end: { line: position.line, character: end } },
      groups: [...m].slice(1).map((g) => g ?? ''),
    };
  }
  return undefined;
}

export function shortClass(fqcn: string): string {
  return fqcn.slice(fqcn.lastIndexOf('\\') + 1);
}
