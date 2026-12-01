// Assets et contrôleurs Stimulus dans Twig : complétion et définition (fichier).
//   {{ asset('…') }}                                   fichiers de public/ et de l'AssetMapper
//   {{ stimulus_controller('…') }}, stimulus_action('…', …), stimulus_target('…', …), formes filtre
//   <div data-controller="a b">                         noms séparés par des espaces
// Requête : parsing/queries/twig/asset-function.scm.

import path from 'node:path';
import { type CompletionItem, CompletionItemKind, type LocationLink, type Position, type Range } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { findStringReferences, rangeContains } from '../parsing/stringReferences';
import { pathToUri } from '../project/uri';
import { type SymfonyContext, unclosedStringAt } from './symfonyContext';

type AssetKind = 'asset' | 'controller';

interface AssetReference {
  kind: AssetKind;
  /** Nom complet sous le curseur. */
  name: string;
  range: Range;
}

const UNCLOSED = [/(?:\b|\|\s*)(asset|stimulus_controller|stimulus_action|stimulus_target)\(\s*(['"])([^'"]*)$/];

function kindOf(fn: string): AssetKind {
  return fn === 'asset' ? 'asset' : 'controller';
}

/** Nom de contrôleur sous le curseur dans un attribut data-controller (liste séparée par des espaces). */
function dataControllerAt(doc: ParsedDocument, position: Position): AssetReference | undefined {
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  const before = line.slice(0, position.character);
  const m = /\bdata-controller\s*=\s*(["'])([^"']*)$/.exec(before);
  if (!m) return undefined;
  const typed = /[\w-]*$/.exec(m[2]!)![0];
  let end = position.character;
  while (end < line.length && /[\w-]/.test(line[end]!)) end++;
  const start = position.character - typed.length;
  return { kind: 'controller', name: line.slice(start, end), range: { start: { line: position.line, character: start }, end: { line: position.line, character: end } } };
}

function assetReferenceAt(ctx: SymfonyContext, doc: ParsedDocument, position: Position): AssetReference | undefined {
  if (doc.grammar !== 'twig') return undefined;
  const captured = findStringReferences(ctx.parsers, doc, ['asset-function'], 'value', position).find(
    (r) => !r.dynamic && rangeContains(r.range, position),
  );
  if (captured) return { kind: kindOf(captured.context['function'] ?? ''), name: captured.name, range: captured.range };
  const data = dataControllerAt(doc, position);
  if (data) return data;
  const unclosed = unclosedStringAt(doc, position, UNCLOSED);
  if (!unclosed) return undefined;
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  return {
    kind: kindOf(unclosed.groups[0] ?? ''),
    name: line.slice(unclosed.range.start.character, unclosed.range.end.character),
    range: unclosed.range,
  };
}

function relative(ctx: SymfonyContext, file: string): string {
  return path.relative(ctx.projectRoot, file).split(path.sep).join('/');
}

export async function assetCompletion(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const ref = assetReferenceAt(ctx, doc, position);
  if (!ref) return null;
  const catalog = await ctx.assets();
  const items: CompletionItem[] =
    ref.kind === 'asset'
      ? catalog.files.map((a, i) => ({
          label: a.path,
          kind: CompletionItemKind.File,
          detail: relative(ctx, a.file),
          sortText: String(i).padStart(6, '0'),
          textEdit: { range: ref.range, newText: a.path },
        }))
      : catalog.controllers.map((c, i) => ({
          label: c.name,
          kind: CompletionItemKind.Class,
          detail: c.file ? relative(ctx, c.file) : (c.package ?? ''),
          sortText: String(i).padStart(6, '0'),
          textEdit: { range: ref.range, newText: c.name },
        }));
  return items.length > 0 ? items : null;
}

export async function assetDefinition(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = assetReferenceAt(ctx, doc, position);
  if (!ref || ref.name === '') return null;
  const catalog = await ctx.assets();
  const file = ref.kind === 'asset' ? catalog.files.find((a) => a.path === ref.name)?.file : catalog.controllers.find((c) => c.name === ref.name)?.file;
  if (!file) return null;
  const start = { line: 0, character: 0 };
  return [{ originSelectionRange: ref.range, targetUri: pathToUri(file), targetRange: { start, end: start }, targetSelectionRange: { start, end: start } }];
}
