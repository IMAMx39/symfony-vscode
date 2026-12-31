// Parsing statique de la configuration de routing d'un projet (sans exécuter PHP) :
// config/routes/<env>/*.yaml, config/routes/*.yaml, config/routes.yaml (ordre de MicroKernelTrait),
// leurs imports (attributs, YAML, XML) et les routes qu'ils déclarent.

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { LineCounter, isMap, isScalar, parseDocument, type YAMLMap } from 'yaml';
import type { RouteInfo, RouteSource, RouteValue, SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, readComposerInfo } from '../composer';
import { type RouteImportOptions, parseAttributeRoutes } from './attributeRoutes';
import { applyPrefix, normalizeRoutePath } from './routePath';

export interface AttributeImport extends RouteImportOptions {
  /** Dossier (scanné récursivement) ou fichier PHP. */
  target: string;
}

export interface StaticRoutes {
  /** Routes par fichier source (PHP, YAML, XML). */
  byFile: Map<string, RouteInfo[]>;
  /** Imports de type attribut : utiles pour re-parser un seul fichier PHP modifié. */
  attributeImports: AttributeImport[];
  /** Fichiers de configuration lus. */
  configFiles: string[];
  /** Toute la configuration a été comprise : une route absente est vraiment inconnue. */
  complete: boolean;
  /** Ressources ignorées (bundles, config PHP, globs…). */
  unresolved: string[];
}

const NO_PREFIX: RouteImportOptions = { prefix: '', namePrefix: '', trailingSlashOnRoot: true };

interface LoadContext {
  root: string;
  parsers: Parsers;
  env: string;
  psr4: Psr4Entry[];
  result: StaticRoutes;
  visited: Set<string>;
}

async function kind(p: string): Promise<'file' | 'dir' | undefined> {
  try {
    const s = await stat(p);
    return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : undefined;
  } catch {
    return undefined;
  }
}

async function listFiles(dir: string, extensions: string[]): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && extensions.some((ext) => e.name.endsWith(ext)))
      .map((e) => path.join(dir, e.name))
      .sort();
  } catch {
    return [];
  }
}

function combine(outer: RouteImportOptions, prefix: string, namePrefix: string, trailingSlashOnRoot: boolean): RouteImportOptions {
  const parts = [outer.prefix, prefix].map((p) => p.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
  return {
    prefix: parts.length ? `/${parts.join('/')}` : '',
    namePrefix: outer.namePrefix + namePrefix,
    trailingSlashOnRoot: trailingSlashOnRoot && outer.trailingSlashOnRoot,
  };
}

function addRoutes(ctx: LoadContext, file: string, routes: RouteInfo[]): void {
  if (routes.length === 0) return;
  ctx.result.byFile.set(file, [...(ctx.result.byFile.get(file) ?? []), ...routes]);
}

function unresolved(ctx: LoadContext, resource: string): void {
  ctx.result.complete = false;
  ctx.result.unresolved.push(resource);
}

/** Namespace PSR-4 (`App\Controller\`) → dossier. */
async function namespaceDir(ctx: LoadContext, namespace: string): Promise<string | undefined> {
  const ns = namespace.replace(/^\\/, '').replace(/\\?$/, '\\');
  for (const { prefix, dirs } of ctx.psr4) {
    if (!ns.startsWith(prefix)) continue;
    for (const dir of dirs) {
      const candidate = path.join(dir, ...ns.slice(prefix.length).split('\\').filter(Boolean));
      if ((await kind(candidate)) === 'dir') return candidate;
    }
  }
  return undefined;
}

/** Résout un `resource` d'import et charge ce qu'il désigne. */
async function importResource(
  ctx: LoadContext,
  resource: unknown,
  type: string | undefined,
  fromDir: string,
  opts: RouteImportOptions,
): Promise<void> {
  // resource: { path: ../src/Controller/, namespace: App\Controller }  (Psr4DirectoryLoader)
  if (typeof resource === 'object' && resource !== null && typeof (resource as Record<string, unknown>)['path'] === 'string') {
    resource = (resource as Record<string, unknown>)['path'];
  }
  if (typeof resource !== 'string' || resource.trim() === '') {
    unresolved(ctx, String(resource));
    return;
  }
  const isAttribute = type === 'attribute' || type === 'annotation' || type?.startsWith('attribute@') === true;

  // Symfony 7.4 (recette par défaut) : routes des services tagués routing.controller, c'est-à-dire
  // les classes à #[Route] autoconfigurées par le prototype `App\: { resource: ../src/ }`.
  if (resource === 'routing.controllers') {
    const src = path.join(ctx.root, 'src');
    if ((await kind(src)) === 'dir') ctx.result.attributeImports.push({ target: src, ...opts });
    else unresolved(ctx, resource);
    return;
  }

  if (resource.startsWith('@') || /[*?{[]/.test(resource)) {
    unresolved(ctx, resource); // ressource de bundle ou glob
    return;
  }
  if (isAttribute && resource.includes('\\') && !resource.includes('/')) {
    const dir = await namespaceDir(ctx, resource);
    if (dir) ctx.result.attributeImports.push({ target: dir, ...opts });
    else unresolved(ctx, resource);
    return;
  }

  const target = path.resolve(fromDir, resource);
  const k = await kind(target);
  if (isAttribute && (k === 'dir' || (k === 'file' && target.endsWith('.php')))) {
    ctx.result.attributeImports.push({ target, ...opts });
  } else if (k === 'file' && /\.ya?ml$/.test(target)) {
    await loadYamlFile(ctx, target, opts);
  } else if (k === 'file' && target.endsWith('.xml')) {
    await loadXmlFile(ctx, target, opts);
  } else {
    unresolved(ctx, k ? target : resource); // config PHP, dossier sans type, introuvable…
  }
}

// ---------------------------------------------------------------------------------------------
// YAML

function scalarDefaults(value: unknown): Record<string, RouteValue> {
  const out: Record<string, RouteValue> = {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    }
  }
  return out;
}

function stringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) if (typeof v === 'string' || typeof v === 'number') out[k] = String(v);
  }
  return out;
}

function methodsOf(value: unknown): string[] {
  const list = typeof value === 'string' ? value.split('|') : Array.isArray(value) ? value : [];
  return list.filter((m): m is string => typeof m === 'string' && m !== '').map((m) => m.toUpperCase());
}

/** Construit une route (YAML ou XML) ; un chemin localisé donne une route par locale. */
function makeRoutes(
  name: string,
  rawPath: string | Record<string, string>,
  def: { controller?: string | undefined; defaults: Record<string, RouteValue>; requirements: Record<string, string>; methods: string[] },
  opts: RouteImportOptions,
  source: RouteSource,
  declaration: SourceLocation,
): RouteInfo[] {
  const paths: Array<[string | undefined, string]> =
    typeof rawPath === 'string' ? [[undefined, rawPath]] : Object.entries(rawPath).map(([l, p]) => [l, p]);
  const defaults = { ...def.defaults };
  const controller = def.controller ?? (typeof defaults['_controller'] === 'string' ? defaults['_controller'] : undefined);
  delete defaults['_controller'];
  return paths.map(([locale, p]) => {
    const inline = normalizeRoutePath(opts.prefix ? applyPrefix(opts.prefix, p, opts.trailingSlashOnRoot) : p);
    return {
      name: opts.namePrefix + name + (locale ? `.${locale}` : ''),
      path: inline.path,
      methods: def.methods,
      ...(controller ? { controller } : {}),
      defaults: { ...inline.defaults, ...defaults, ...(locale ? { _locale: locale, _canonical_route: opts.namePrefix + name } : {}) },
      requirements: { ...inline.requirements, ...def.requirements },
      source,
      declaration,
    };
  });
}

async function loadYamlFile(ctx: LoadContext, file: string, opts: RouteImportOptions): Promise<void> {
  if (ctx.visited.has(file)) return;
  ctx.visited.add(file);
  ctx.result.configFiles.push(file);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    unresolved(ctx, file);
    return;
  }
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, logLevel: 'silent' });
  if (doc.errors.length > 0) {
    unresolved(ctx, file);
    return;
  }
  if (doc.contents === null) return; // fichier vide
  if (!isMap(doc.contents)) {
    unresolved(ctx, file);
    return;
  }
  const at = (offset: number): SourceLocation => {
    const { line, col } = lineCounter.linePos(offset);
    return { path: file, line: line - 1, character: col - 1 };
  };
  await loadYamlMap(ctx, doc.contents, file, opts, at);
}

async function loadYamlMap(
  ctx: LoadContext,
  map: YAMLMap,
  file: string,
  opts: RouteImportOptions,
  at: (offset: number) => SourceLocation,
): Promise<void> {
  for (const pair of map.items) {
    if (!isScalar(pair.key)) continue;
    const name = String(pair.key.value);
    if (name.startsWith('when@')) {
      if (name === `when@${ctx.env}` && isMap(pair.value)) await loadYamlMap(ctx, pair.value, file, opts, at);
      continue;
    }
    const raw: unknown = isMap(pair.value) ? pair.value.toJSON() : undefined;
    if (typeof raw !== 'object' || raw === null) continue;
    const config = raw as Record<string, unknown>;

    if ('resource' in config) {
      const prefix = typeof config['prefix'] === 'string' ? config['prefix'] : '';
      const namePrefix = typeof config['name_prefix'] === 'string' ? config['name_prefix'] : '';
      const trailing = config['trailing_slash_on_root'] !== false;
      if (typeof config['prefix'] === 'object' && config['prefix'] !== null) {
        unresolved(ctx, `${file}#${name} (localized prefix)`);
        continue;
      }
      const type = typeof config['type'] === 'string' ? config['type'] : undefined;
      await importResource(ctx, config['resource'], type, path.dirname(file), combine(opts, prefix, namePrefix, trailing));
      continue;
    }
    if ('alias' in config) continue; // alias de route : pas une nouvelle route
    const rawPath = config['path'];
    const routePath =
      typeof rawPath === 'string' ? rawPath : typeof rawPath === 'object' && rawPath !== null ? stringRecord(rawPath) : undefined;
    if (routePath === undefined) continue;
    const controller = typeof config['controller'] === 'string' ? config['controller'] : undefined;
    const declaration = at(pair.key.range?.[0] ?? 0);
    addRoutes(
      ctx,
      file,
      makeRoutes(
        name,
        routePath,
        { controller, defaults: scalarDefaults(config['defaults']), requirements: stringRecord(config['requirements']), methods: methodsOf(config['methods']) },
        opts,
        'yaml',
        declaration,
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// XML (lecture légère par expressions régulières : la configuration de routing est simple)

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlDecode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => XML_ENTITIES[e] ?? '');
}

function xmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of raw.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[m[1]!] = xmlDecode(m[2] ?? m[3] ?? '');
  return attrs;
}

function offsetToLocation(text: string, file: string, offset: number): SourceLocation {
  const before = text.slice(0, offset);
  const line = before.split('\n').length - 1;
  return { path: file, line, character: offset - (before.lastIndexOf('\n') + 1) };
}

async function loadXmlFile(ctx: LoadContext, file: string, opts: RouteImportOptions): Promise<void> {
  if (ctx.visited.has(file)) return;
  ctx.visited.add(file);
  ctx.result.configFiles.push(file);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    unresolved(ctx, file);
    return;
  }
  // Commentaires remplacés par des espaces : les positions restent justes.
  const xml = text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));

  const elements = [...xml.matchAll(/<(route|import)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g)].sort(
    (a, b) => (a.index ?? 0) - (b.index ?? 0),
  );
  for (const m of elements) {
    const attrs = xmlAttributes(m[2] ?? '');
    const body = m[3] ?? '';
    if (m[1] === 'import') {
      const trailing = attrs['trailing-slash-on-root'] !== 'false';
      await importResource(ctx, attrs['resource'], attrs['type'], path.dirname(file), combine(opts, attrs['prefix'] ?? '', attrs['name-prefix'] ?? '', trailing));
      continue;
    }
    const name = attrs['id'];
    if (!name) continue;
    const defaults: Record<string, RouteValue> = {};
    const requirements: Record<string, string> = {};
    for (const c of body.matchAll(/<(default|requirement)\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g)) {
      const key = xmlAttributes(c[2] ?? '')['key'];
      if (!key) continue;
      const value = xmlDecode((c[3] ?? '').trim());
      if (c[1] === 'default') defaults[key] = value;
      else requirements[key] = value;
    }
    addRoutes(
      ctx,
      file,
      makeRoutes(
        name,
        attrs['path'] ?? '',
        { controller: attrs['controller'], defaults, requirements, methods: methodsOf((attrs['methods'] ?? '').replace(/[\s,]+/g, '|')) },
        opts,
        'xml',
        offsetToLocation(xml, file, m.index ?? 0),
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Attributs PHP

async function phpFiles(target: string): Promise<string[]> {
  if (target.endsWith('.php')) return [target];
  try {
    const entries = await readdir(target, { recursive: true });
    return entries.filter((e) => e.endsWith('.php')).map((e) => path.join(target, e)).sort();
  } catch {
    return [];
  }
}

/** Imports d'attributs qui couvrent ce fichier PHP. */
export function importsCovering(imports: readonly AttributeImport[], file: string): AttributeImport[] {
  return imports.filter((imp) => {
    if (imp.target === file) return true;
    const rel = path.relative(imp.target, file);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}

/** Routes d'un fichier PHP pour tous les imports qui le couvrent (mise à jour incrémentale). */
export async function parseAttributeFile(
  parsers: Parsers,
  file: string,
  imports: readonly AttributeImport[],
  env = 'dev',
  text?: string,
): Promise<RouteInfo[]> {
  const covering = importsCovering(imports, file);
  if (covering.length === 0) return [];
  let source = text;
  if (source === undefined) {
    try {
      source = await readFile(file, 'utf8');
    } catch {
      return [];
    }
  }
  return covering.flatMap((imp) => parseAttributeRoutes(parsers, file, source, imp, env));
}

// ---------------------------------------------------------------------------------------------

/** Fichiers d'entrée de MicroKernelTrait::configureRoutes, dans l'ordre. */
async function entryFiles(root: string, env: string): Promise<string[]> {
  const configDir = path.join(root, 'config');
  const files = [
    ...(await listFiles(path.join(configDir, 'routes', env), ['.php', '.yaml'])),
    ...(await listFiles(path.join(configDir, 'routes'), ['.php', '.yaml'])),
  ];
  const routesYaml = path.join(configDir, 'routes.yaml');
  const routesPhp = path.join(configDir, 'routes.php');
  if ((await kind(routesYaml)) === 'file') files.push(routesYaml);
  else if ((await kind(routesPhp)) === 'file') files.push(routesPhp);
  return files;
}

/** Charge statiquement toutes les routes du projet. Ne lève jamais. */
export async function loadStaticRoutes(root: string, parsers: Parsers, env = 'dev'): Promise<StaticRoutes> {
  const result: StaticRoutes = { byFile: new Map(), attributeImports: [], configFiles: [], complete: true, unresolved: [] };
  const ctx: LoadContext = { root, parsers, env, psr4: (await readComposerInfo(root)).psr4, result, visited: new Set() };

  const entries = await entryFiles(root, env);
  for (const file of entries) {
    if (file.endsWith('.php')) unresolved(ctx, file);
    else await loadYamlFile(ctx, file, NO_PREFIX);
  }
  if (entries.length === 0) {
    // Aucune configuration : on devine (src/Controller), sans garantie d'exhaustivité.
    const guess = path.join(root, 'src/Controller');
    if ((await kind(guess)) === 'dir') result.attributeImports.push({ target: guess, ...NO_PREFIX });
    result.complete = false;
  }

  for (const imp of result.attributeImports) {
    for (const file of await phpFiles(imp.target)) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      // Pré-filtre : sans « Route » (attribut ou import), pas de route à parser.
      if (!text.includes('Route')) continue;
      addRoutes(ctx, file, parseAttributeRoutes(parsers, file, text, imp, env));
    }
  }
  return result;
}
