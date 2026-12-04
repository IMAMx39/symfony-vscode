// Dépréciations de la compilation du conteneur, rattachées à un emplacement du projet :
//   1. fichier du déclencheur, s'il est dans le projet (hors vendor/, var/) ;
//   2. sinon premier appelant (trace) dans le projet ;
//   3. sinon classe (et méthode) du projet citée dans le message (DebugClassLoader) ;
//   4. sinon option de configuration citée (`"framework.x.y"`) : clé YAML de config/packages/ la
//      plus profonde (niveaux implicites sautés : `doctrine.orm.entity_managers.default.mappings`) ;
//   5. sinon sans emplacement (listée par la commande « Show deprecations »).
// Les emplacements sont calculés à la construction, d'après les fichiers du disque.

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Range } from 'vscode-languageserver';
import { LineCounter, type Scalar, type YAMLMap, isMap, isScalar, parseDocument } from 'yaml';
import { inferContainerRoot, toLocalPath } from '../project/containerPaths';
import type { LoggedDeprecation } from '../sources/deprecations/deprecationLog';
import type { SourceLocation } from './routeIndex';

export type DeprecationKind = 'file' | 'class' | 'config' | 'unlocated';

export interface DeprecationEntry {
  message: string;
  count: number;
  kind: DeprecationKind;
  location?: { path: string; range: Range };
}

export interface DeprecationSources {
  projectRoot: string;
  /** Réglage symfony.dockerWorkdir (vide : racine du conteneur déduite des chemins de vendor/). */
  dockerWorkdir: string;
  /** Nom de la méthode (ou de la classe sans méthode) via PSR-4. */
  locate(fqcn: string, method?: string): Promise<SourceLocation | undefined>;
  readText(file: string): Promise<string>;
}

const OUTSIDE_PROJECT = new Set(['vendor', 'var', 'node_modules']);
const QUOTED_CLASS = /"\\?([A-Za-z_]\w*(?:\\[A-Za-z_]\w*)+)(?:::(\w+)\(\))?"/g;
const CONFIG_PATH = /^[A-Za-z_][\w-]*(?:\.[\w-]+)+$/;

function normalizeKey(key: string): string {
  return key.replace(/-/g, '_');
}

class Builder {
  private readonly texts = new Map<string, Promise<string[] | undefined>>();
  private configDocs: Promise<Array<{ file: string; roots: YAMLMap[]; lines: LineCounter }>> | undefined;

  constructor(
    private readonly sources: DeprecationSources,
    private readonly containerRoot: string | undefined,
  ) {}

  private isProjectFile(file: string): boolean {
    const rel = path.relative(this.sources.projectRoot, file);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    return !OUTSIDE_PROJECT.has(rel.split(path.sep)[0] ?? '');
  }

  private lines(file: string): Promise<string[] | undefined> {
    let lines = this.texts.get(file);
    if (!lines) {
      lines = this.sources.readText(file).then(
        (t) => t.split(/\r?\n/),
        () => undefined,
      );
      this.texts.set(file, lines);
    }
    return lines;
  }

  async locate(entry: LoggedDeprecation): Promise<Pick<DeprecationEntry, 'kind' | 'location'>> {
    const frames = [{ file: entry.file, line: entry.line }, ...entry.trace];
    for (const f of frames) {
      if (!f.file || !f.line) continue;
      const file = toLocalPath(f.file, this.sources.projectRoot, this.containerRoot);
      if (!this.isProjectFile(file)) continue;
      const range = await this.lineRange(file, f.line - 1);
      if (range) return { kind: 'file', location: { path: file, range } };
    }
    const cls = await this.classLocation(entry.message);
    if (cls) return { kind: 'class', location: cls };
    const config = await this.configLocation(entry.message);
    if (config) return { kind: 'config', location: config };
    return { kind: 'unlocated' };
  }

  /** Ligne sans son indentation ; undefined si elle n'existe pas ou est vide. */
  private async lineRange(file: string, line: number): Promise<Range | undefined> {
    const text = (await this.lines(file))?.[line]?.trimEnd();
    if (!text) return undefined;
    const start = text.length - text.trimStart().length;
    return { start: { line, character: start }, end: { line, character: text.length } };
  }

  /** Première classe du projet citée ; sa méthode citée (la sienne ou celle de la classe parente). */
  private async classLocation(message: string): Promise<DeprecationEntry['location']> {
    const mentions = [...message.matchAll(QUOTED_CLASS)].map((m) => ({ cls: m[1]!, method: m[2] }));
    const methods = [...new Set(mentions.flatMap((m) => (m.method ? [m.method] : [])))];
    for (const { cls, method } of mentions) {
      for (const candidate of [...new Set([method, ...methods].filter((m): m is string => !!m)), undefined]) {
        const found = await this.sources.locate(cls, candidate);
        if (!found || !this.isProjectFile(found.path)) continue;
        const name = (await this.lines(found.path))?.[found.line]?.slice(found.character).match(/^\w+/)?.[0];
        // Méthode absente : le localisateur renvoie la classe ; on essaie la suivante.
        if (candidate && name !== candidate) continue;
        const length = name?.length ?? 0;
        return {
          path: found.path,
          range: { start: { line: found.line, character: found.character }, end: { line: found.line, character: found.character + length } },
        };
      }
    }
    return undefined;
  }

  private loadConfig(): Promise<Array<{ file: string; roots: YAMLMap[]; lines: LineCounter }>> {
    this.configDocs ??= (async () => {
      const dir = path.join(this.sources.projectRoot, 'config/packages');
      let names: string[];
      try {
        names = (await readdir(dir, { recursive: true })).filter((n) => /\.ya?ml$/.test(n)).sort();
      } catch {
        return [];
      }
      // Fichiers de la racine avant ceux des environnements (config/packages/dev/…).
      names.sort((a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length);
      const docs: Array<{ file: string; roots: YAMLMap[]; lines: LineCounter }> = [];
      for (const name of names) {
        const file = path.join(dir, name);
        const text = (await this.lines(file))?.join('\n');
        if (text === undefined) continue;
        const lines = new LineCounter();
        const doc = parseDocument(text, { lineCounter: lines, logLevel: 'silent' });
        if (!isMap(doc.contents)) continue;
        // Racine, puis les blocs `when@<env>:` (même structure).
        const roots: YAMLMap[] = [doc.contents];
        for (const item of doc.contents.items) {
          if (isScalar(item.key) && String(item.key.value).startsWith('when@') && isMap(item.value)) roots.push(item.value);
        }
        docs.push({ file, roots, lines });
      }
      return docs;
    })();
    return this.configDocs;
  }

  /** Option citée dans un message de configuration : clé YAML la plus profonde qui lui correspond. */
  private async configLocation(message: string): Promise<DeprecationEntry['location']> {
    if (!/\b(option|node|key|setting|configuration)\b/i.test(message) || /\bservice\b/i.test(message)) return undefined;
    const quoted = [...message.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const child = /child node "([^"]+)" at path "([^"]+)"/i.exec(message);
    const candidates = child ? [`${child[2]}.${child[1]}`] : quoted.filter((q) => CONFIG_PATH.test(q));
    const docs = await this.loadConfig();
    for (const candidate of candidates) {
      const segments = candidate.split('.').map(normalizeKey);
      // Clé la plus profonde ; à égalité, le fichier nommé d'après la clé racine (`framework.yaml`
      // plutôt que `asset_mapper.yaml`, qui commence aussi par `framework:`), puis la racine du
      // fichier avant les blocs `when@`.
      let best: { file: string; key: Scalar; score: number; lines: LineCounter } | undefined;
      for (const { file, roots, lines } of docs) {
        const named = path.basename(file).replace(/\.ya?ml$/, '') === segments[0] ? 1 : 0;
        for (const root of roots) {
          const hit = deepestKey(root, segments, 0, true);
          const score = hit ? hit.matched * 2 + named : 0;
          if (hit && (!best || score > best.score)) best = { file, key: hit.key, score, lines };
        }
      }
      const range = best?.key.range;
      if (!best || !range) continue;
      const start = best.lines.linePos(range[0]);
      const end = best.lines.linePos(range[1]);
      return {
        path: best.file,
        range: { start: { line: start.line - 1, character: start.col - 1 }, end: { line: end.line - 1, character: end.col - 1 } },
      };
    }
    return undefined;
  }
}

/**
 * Clé la plus profonde correspondant aux segments, dans l'ordre ; un segment absent est sauté
 * (niveau implicite de la configuration normalisée), sauf le premier, qui doit être une clé racine.
 */
function deepestKey(map: YAMLMap, segments: readonly string[], i: number, required: boolean): { key: Scalar; matched: number } | undefined {
  if (i >= segments.length) return undefined;
  for (const item of map.items) {
    if (!isScalar(item.key) || normalizeKey(String(item.key.value)) !== segments[i]) continue;
    const below = isMap(item.value) ? deepestKey(item.value, segments, i + 1, false) : undefined;
    return below ? { key: below.key, matched: below.matched + 1 } : { key: item.key, matched: 1 };
  }
  return required ? undefined : deepestKey(map, segments, i + 1, false);
}

export class DeprecationIndex {
  private byFile: Map<string, DeprecationEntry[]> | undefined;

  private constructor(
    private readonly entries: readonly DeprecationEntry[],
    /** Journal lu (undefined : aucun journal, compilation sans dépréciation ou cache absent). */
    readonly logFile: string | undefined,
  ) {}

  static empty(): DeprecationIndex {
    return new DeprecationIndex([], undefined);
  }

  static async build(logged: readonly LoggedDeprecation[], sources: DeprecationSources, logFile?: string): Promise<DeprecationIndex> {
    const paths = logged.flatMap((e) => [e.file, ...e.trace.map((f) => f.file)]).filter((p): p is string => !!p);
    const builder = new Builder(sources, sources.dockerWorkdir || inferContainerRoot(paths));
    const entries: DeprecationEntry[] = [];
    for (const e of logged) entries.push({ message: e.message, count: e.count, ...(await builder.locate(e)) });
    return new DeprecationIndex(entries, logFile);
  }

  get size(): number {
    return this.entries.length;
  }

  all(): readonly DeprecationEntry[] {
    return this.entries;
  }

  forFile(file: string): readonly DeprecationEntry[] {
    if (!this.byFile) {
      this.byFile = new Map();
      for (const e of this.entries) {
        if (!e.location) continue;
        this.byFile.set(e.location.path, [...(this.byFile.get(e.location.path) ?? []), e]);
      }
    }
    return this.byFile.get(file) ?? [];
  }
}
