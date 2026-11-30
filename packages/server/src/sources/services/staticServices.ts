// Analyse statique de la configuration des services (sans cache) : config/services.yaml,
// config/services_<env>.yaml, config/packages/**.yaml (ordre de MicroKernelTrait), leurs
// `imports`, blocs `when@<env>`, prototypes `App\: { resource, exclude }`, alias et paramètres.

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { LineCounter, type YAMLMap, isMap, isScalar, parseDocument } from 'yaml';
import type { SourceLocation } from '../../index/routeIndex';
import type { ParameterInfo, ParameterValue, ServiceData, ServiceDefinition } from '../../index/serviceIndex';

interface LoadContext {
  root: string;
  env: string;
  data: ServiceData;
  visited: Set<string>;
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function yamlFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith('.yaml'))
      .map((e) => path.join(dir, e.name))
      .sort();
  } catch {
    return [];
  }
}

/** Paramètres du noyau, connus sans compiler le conteneur. */
function kernelParameters(root: string, env: string): Map<string, ParameterInfo> {
  const cacheDir = path.join(root, 'var/cache', env);
  const values: Record<string, ParameterValue> = {
    'kernel.project_dir': root,
    'kernel.environment': env,
    'kernel.runtime_environment': env,
    'kernel.debug': env !== 'prod',
    'kernel.build_dir': cacheDir,
    'kernel.cache_dir': cacheDir,
    'kernel.logs_dir': path.join(root, 'var/log'),
    'kernel.charset': 'UTF-8',
    'kernel.secret': '%env(APP_SECRET)%',
    'kernel.default_locale': 'en',
  };
  return new Map(Object.entries(values).map(([name, value]) => [name, { name, value, source: 'kernel' as const }]));
}

/** `../src/{Entity,Kernel.php}` → chemins absolus (accolades développées, `*` final ignoré). */
function expandExcludes(raw: unknown, fromDir: string): string[] {
  const list = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  const out: string[] = [];
  const expand = (pattern: string): string[] => {
    const m = /\{([^{}]*)\}/.exec(pattern);
    if (!m) return [pattern];
    return m[1]!.split(',').flatMap((alt) => expand(pattern.slice(0, m.index) + alt.trim() + pattern.slice(m.index + m[0].length)));
  };
  for (const p of list) {
    if (typeof p !== 'string') continue;
    for (const e of expand(p)) out.push(path.resolve(fromDir, e.replace(/[/\\]\*+$/, '')));
  }
  return out;
}

function isExcluded(file: string, excludes: string[]): boolean {
  return excludes.some((ex) => {
    const rel = path.relative(ex, file);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

/** Prototype `App\: { resource: ../src/ }` : une définition par fichier PHP (convention PSR-4). */
async function registerPrototype(
  ctx: LoadContext,
  namespace: string,
  config: Record<string, unknown>,
  fromDir: string,
  declaration: SourceLocation,
): Promise<void> {
  const resource = config['resource'];
  if (typeof resource !== 'string' || /[*{]/.test(resource)) return;
  const dir = path.resolve(fromDir, resource);
  const excludes = expandExcludes(config['exclude'], fromDir);
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch {
    return;
  }
  const prefix = namespace.endsWith('\\') ? namespace : `${namespace}\\`;
  for (const rel of entries.sort()) {
    if (!rel.endsWith('.php')) continue;
    const file = path.join(dir, rel);
    if (isExcluded(file, excludes)) continue;
    const parts = rel.slice(0, -'.php'.length).split(/[/\\]/);
    if (!parts.every((p) => /^[A-Za-z_\x80-￿][\w\x80-￿]*$/.test(p))) continue;
    const cls = prefix + parts.join('\\');
    if (ctx.data.services.has(cls)) continue;
    ctx.data.services.set(cls, { id: cls, class: cls, public: false, abstract: false, tags: [], source: 'resource', declaration });
  }
}

function looksLikeClass(id: string): boolean {
  return /^\\?[A-Za-z_][\w]*(\\[A-Za-z_][\w]*)+$/.test(id);
}

async function loadServicesMap(ctx: LoadContext, map: YAMLMap, file: string, at: (offset: number) => SourceLocation): Promise<void> {
  for (const pair of map.items) {
    if (!isScalar(pair.key)) continue;
    const id = String(pair.key.value);
    if (id === '_defaults' || id === '_instanceof') continue;
    const declaration = at(pair.key.range?.[0] ?? 0);
    const value: unknown = isScalar(pair.value) ? pair.value.value : isMap(pair.value) ? pair.value.toJSON() : undefined;

    if (typeof value === 'string' && value.startsWith('@')) {
      // Raccourci d'alias : `App\FooInterface: '@App\Foo'`
      ctx.data.services.set(id, { id, alias: value.replace(/^@\??/, ''), public: false, abstract: false, tags: [], source: 'yaml', declaration });
      continue;
    }
    const config = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    if (id.endsWith('\\') && typeof config['resource'] === 'string') {
      await registerPrototype(ctx, id, config, path.dirname(file), declaration);
      continue;
    }
    const alias = typeof config['alias'] === 'string' ? config['alias'] : undefined;
    const cls = typeof config['class'] === 'string' ? config['class'] : looksLikeClass(id) ? id.replace(/^\\/, '') : undefined;
    const tags = Array.isArray(config['tags'])
      ? config['tags']
          .map((t) => (typeof t === 'string' ? t : typeof t === 'object' && t !== null ? (t as Record<string, unknown>)['name'] : undefined))
          .filter((t): t is string => typeof t === 'string')
      : [];
    ctx.data.services.set(id, {
      id,
      ...(alias ? { alias } : cls ? { class: cls } : {}),
      public: config['public'] === true,
      abstract: config['abstract'] === true,
      tags,
      source: 'yaml',
      declaration,
    });
  }
}

function loadParametersMap(ctx: LoadContext, map: YAMLMap, at: (offset: number) => SourceLocation): void {
  for (const pair of map.items) {
    if (!isScalar(pair.key)) continue;
    const name = String(pair.key.value);
    const raw: unknown = pair.value && typeof (pair.value as { toJSON?: unknown }).toJSON === 'function'
      ? (pair.value as { toJSON(): unknown }).toJSON()
      : null;
    ctx.data.parameters.set(name, {
      name,
      value: toParameterValue(raw),
      source: 'yaml',
      declaration: at(pair.key.range?.[0] ?? 0),
    });
  }
}

function toParameterValue(raw: unknown): ParameterValue {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return raw;
  if (Array.isArray(raw)) return raw.map(toParameterValue);
  if (typeof raw === 'object') {
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, toParameterValue(v)]));
  }
  return String(raw);
}

async function loadRootMap(ctx: LoadContext, map: YAMLMap, file: string, at: (offset: number) => SourceLocation): Promise<void> {
  for (const pair of map.items) {
    if (!isScalar(pair.key)) continue;
    const key = String(pair.key.value);
    if (key === 'imports' && pair.value && typeof (pair.value as { toJSON?: unknown }).toJSON === 'function') {
      const imports = (pair.value as { toJSON(): unknown }).toJSON();
      for (const imp of Array.isArray(imports) ? imports : []) {
        const resource = typeof imp === 'string' ? imp : typeof imp === 'object' && imp !== null ? (imp as Record<string, unknown>)['resource'] : undefined;
        if (typeof resource === 'string' && /\.ya?ml$/.test(resource) && !/[*{]/.test(resource)) {
          await loadFile(ctx, path.resolve(path.dirname(file), resource));
        }
      }
    } else if (key === 'parameters' && isMap(pair.value)) {
      loadParametersMap(ctx, pair.value, at);
    } else if (key === 'services' && isMap(pair.value)) {
      await loadServicesMap(ctx, pair.value, file, at);
    } else if (key === `when@${ctx.env}` && isMap(pair.value)) {
      await loadRootMap(ctx, pair.value, file, at);
    }
  }
}

async function loadFile(ctx: LoadContext, file: string): Promise<void> {
  if (ctx.visited.has(file)) return;
  ctx.visited.add(file);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return;
  }
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, logLevel: 'silent' });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return;
  const at = (offset: number): SourceLocation => {
    const { line, col } = lineCounter.linePos(offset);
    return { path: file, line: line - 1, character: col - 1 };
  };
  await loadRootMap(ctx, doc.contents, file, at);
}

/** Services et paramètres déclarés dans la configuration du projet. Ne lève jamais. */
export async function loadStaticServices(root: string, env = 'dev'): Promise<ServiceData> {
  const ctx: LoadContext = {
    root,
    env,
    data: { services: new Map(), parameters: kernelParameters(root, env) },
    visited: new Set(),
  };
  const configDir = path.join(root, 'config');
  // Ordre de MicroKernelTrait::configureContainer.
  const files = [
    ...(await yamlFiles(path.join(configDir, 'packages'))),
    ...(await yamlFiles(path.join(configDir, 'packages', env))),
    path.join(configDir, 'services.yaml'),
    path.join(configDir, `services_${env}.yaml`),
  ];
  for (const file of files) {
    if (await isFile(file)) await loadFile(ctx, file);
  }
  return ctx.data;
}
