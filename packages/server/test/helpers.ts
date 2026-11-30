import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Position } from 'vscode-languageserver';
import { type ParsedDocument, parseDocument } from '../src/parsing/documents';
import { type ParserAssets, Parsers } from '../src/parsing/parsers';
import { pathToUri } from '../src/project/uri';

export const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
export const serverRoot = path.join(repoRoot, 'packages/server');
export const fixtureRoot = path.join(repoRoot, 'fixtures/symfony-app');
/** vendor/ de la fixture installé (npm run fixture:setup) : bundles et composants visibles. */
export const fixtureVendor = existsSync(path.join(fixtureRoot, 'vendor/composer/installed.json'));

const require = createRequire(import.meta.url);

/** Emplacements des assets dans l'arborescence source (hors bundle). */
export const sourceAssets: ParserAssets = {
  runtimeWasm: require.resolve('web-tree-sitter/web-tree-sitter.wasm'),
  grammarsDir: path.join(serverRoot, 'grammars'),
  queriesDir: path.join(serverRoot, 'src/parsing/queries'),
};

let parsers: Promise<Parsers> | undefined;
export function testParsers(): Promise<Parsers> {
  parsers ??= Parsers.load(sourceAssets);
  return parsers;
}

/** Retire le marqueur `|` du texte et renvoie sa position (ligne/colonne UTF-16). */
export function withCursor(textWithCursor: string): { text: string; position: Position } {
  const offset = textWithCursor.indexOf('|');
  if (offset < 0) throw new Error('marqueur | absent');
  const text = textWithCursor.slice(0, offset) + textWithCursor.slice(offset + 1);
  const before = text.slice(0, offset).split('\n');
  return { text, position: { line: before.length - 1, character: before[before.length - 1]!.length } };
}

/** Document parsé, avec un chemin fictif dans la fixture (l'extension détermine la grammaire). */
export async function doc(fileName: string, text: string): Promise<ParsedDocument> {
  const p = await testParsers();
  const parsed = parseDocument(p, pathToUri(path.join(fixtureRoot, fileName)), text, 1);
  if (!parsed) throw new Error(`grammaire inconnue pour ${fileName}`);
  return parsed;
}
