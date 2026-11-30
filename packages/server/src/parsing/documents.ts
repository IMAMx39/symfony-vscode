import path from 'node:path';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { Tree } from 'web-tree-sitter';
import { uriToPath } from '../project/uri';
import type { GrammarName, Parsers } from './parsers';

/** Document ouvert, parsé avec la grammaire déduite de son extension. */
export interface ParsedDocument {
  uri: string;
  /** Chemin local, ou undefined pour un document non `file:`. */
  path: string | undefined;
  version: number;
  grammar: GrammarName;
  text: string;
  tree: Tree;
}

/**
 * Grammaire selon l'extension (et non le languageId : « twig » n'existe que si une
 * extension Twig est installée, et chaque éditeur nomme les langages à sa façon).
 */
export function grammarForUri(uri: string): GrammarName | undefined {
  const lower = uri.toLowerCase();
  if (lower.endsWith('.php')) return 'php';
  if (lower.endsWith('.twig')) return 'twig';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  return undefined;
}

export function parseDocument(parsers: Parsers, uri: string, text: string, version: number): ParsedDocument | undefined {
  const grammar = grammarForUri(uri);
  if (!grammar) return undefined;
  let fsPath: string | undefined;
  try {
    fsPath = path.normalize(uriToPath(uri));
  } catch {
    fsPath = undefined;
  }
  return { uri, path: fsPath, version, grammar, text, tree: parsers.parse(grammar, text) };
}

/**
 * Cache des arbres des documents ouverts, par URI et version. Les arbres vivent dans la
 * mémoire WASM : chaque arbre remplacé ou fermé est explicitement libéré.
 */
export class DocumentTrees {
  private readonly cache = new Map<string, ParsedDocument>();

  constructor(private readonly parsers: () => Parsers | undefined) {}

  /** Document parsé, ou undefined si les parseurs ne sont pas prêts ou l'extension non gérée. */
  get(document: TextDocument): ParsedDocument | undefined {
    const cached = this.cache.get(document.uri);
    if (cached && cached.version === document.version) return cached;
    const parsers = this.parsers();
    if (!parsers) return undefined;
    const parsed = parseDocument(parsers, document.uri, document.getText(), document.version);
    cached?.tree.delete();
    if (parsed) this.cache.set(document.uri, parsed);
    else this.cache.delete(document.uri);
    return parsed;
  }

  delete(uri: string): void {
    this.cache.get(uri)?.tree.delete();
    this.cache.delete(uri);
  }
}
