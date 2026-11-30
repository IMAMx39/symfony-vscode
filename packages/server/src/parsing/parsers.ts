import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Language, Parser, Query, type Tree } from 'web-tree-sitter';

export type GrammarName = 'php' | 'twig' | 'yaml';
export const GRAMMARS: readonly GrammarName[] = ['php', 'twig', 'yaml'];

export interface ParserAssets {
  /** Runtime `web-tree-sitter.wasm`. */
  runtimeWasm: string;
  /** Dossier contenant `tree-sitter-<grammaire>.wasm`. */
  grammarsDir: string;
  /** Dossier des requêtes : `<grammaire>/<nom>.scm`. */
  queriesDir: string;
}

/** Emplacements dans le bundle (copiés par scripts/build.mjs). */
export function bundledAssets(distDir: string): ParserAssets {
  const wasmDir = path.join(distDir, 'wasm');
  return {
    runtimeWasm: path.join(wasmDir, 'web-tree-sitter.wasm'),
    grammarsDir: wasmDir,
    queriesDir: path.join(distDir, 'queries'),
  };
}

// Le runtime emscripten est global au processus : on ne l'initialise qu'une fois.
let runtimeReady: Promise<void> | undefined;

function initRuntime(runtimeWasm: string): Promise<void> {
  runtimeReady ??= Parser.init({ locateFile: () => runtimeWasm }).catch((err: unknown) => {
    runtimeReady = undefined; // autoriser une nouvelle tentative
    throw new Error(`Initialisation de web-tree-sitter impossible (${runtimeWasm}) : ${String(err)}`);
  });
  return runtimeReady;
}

async function loadGrammar(dir: string, name: GrammarName): Promise<Language> {
  const file = path.join(dir, `tree-sitter-${name}.wasm`);
  let bytes: Uint8Array;
  try {
    bytes = await readFile(file);
  } catch (err) {
    throw new Error(`Grammaire introuvable : ${file} (${String(err)})`);
  }
  try {
    return await Language.load(bytes);
  } catch (err) {
    throw new Error(`Grammaire invalide : ${file} (${err instanceof Error && err.message ? err.message : 'format wasm incompatible'})`);
  }
}

/** Compile toutes les requêtes `<queriesDir>/<grammaire>/*.scm`. Une requête invalide fait échouer le chargement. */
async function loadQueries(dir: string, name: GrammarName, language: Language): Promise<Map<string, Query>> {
  const queries = new Map<string, Query>();
  let files: string[];
  try {
    files = await readdir(path.join(dir, name));
  } catch {
    return queries; // pas de requête pour cette grammaire
  }
  for (const file of files.filter((f) => f.endsWith('.scm')).sort()) {
    const source = await readFile(path.join(dir, name, file), 'utf8');
    try {
      queries.set(file.slice(0, -'.scm'.length), new Query(language, source));
    } catch (err) {
      throw new Error(`Requête invalide ${name}/${file} : ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return queries;
}

interface LoadedGrammar {
  parser: Parser;
  queries: Map<string, Query>;
}

/** Parseurs tree-sitter et requêtes compilées pour PHP, Twig et YAML. */
export class Parsers {
  private constructor(private readonly grammars: ReadonlyMap<GrammarName, LoadedGrammar>) {}

  static async load(assets: ParserAssets): Promise<Parsers> {
    await initRuntime(assets.runtimeWasm);
    // Séquentiel : l'erreur remontée est déterministe (première grammaire en échec).
    const grammars = new Map<GrammarName, LoadedGrammar>();
    for (const name of GRAMMARS) {
      const language = await loadGrammar(assets.grammarsDir, name);
      const parser = new Parser();
      parser.setLanguage(language);
      grammars.set(name, { parser, queries: await loadQueries(assets.queriesDir, name, language) });
    }
    return new Parsers(grammars);
  }

  languages(): GrammarName[] {
    return [...this.grammars.keys()];
  }

  private grammar(name: GrammarName): LoadedGrammar {
    const g = this.grammars.get(name);
    if (!g) throw new Error(`Grammaire non chargée : ${name}`);
    return g;
  }

  /** Parse un texte. L'appelant doit libérer l'arbre avec `tree.delete()`. */
  parse(grammar: GrammarName, text: string): Tree {
    const tree = this.grammar(grammar).parser.parse(text);
    if (!tree) throw new Error(`Parsing ${grammar} interrompu`);
    return tree;
  }

  /** Requête compilée `queries/<grammar>/<name>.scm`, ou undefined si elle n'existe pas. */
  query(grammar: GrammarName, name: string): Query | undefined {
    return this.grammar(grammar).queries.get(name);
  }

  queryNames(grammar: GrammarName): string[] {
    return [...this.grammar(grammar).queries.keys()];
  }
}
