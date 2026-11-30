// Parsing statique des attributs #[Route] d'un fichier PHP, selon les règles de
// Symfony\Component\Routing\Loader\AttributeClassLoader (+ FrameworkBundle).

import type { Node } from 'web-tree-sitter';
import type { RouteInfo, RouteValue, SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { type PhpResult, type PhpValue, UNKNOWN, evalPhp } from './phpValues';
import { applyPrefix, defaultRouteName, normalizeRoutePath } from './routePath';

/** Options d'un import de routes (`prefix`, `name_prefix`, `trailing_slash_on_root`). */
export interface RouteImportOptions {
  prefix: string;
  namePrefix: string;
  trailingSlashOnRoot: boolean;
}

/** Ordre des paramètres du constructeur de #[Route] (Symfony 6.4 / 7.x). */
const ROUTE_PARAMS = [
  'path', 'name', 'requirements', 'options', 'defaults', 'host', 'methods', 'schemes',
  'condition', 'priority', 'locale', 'format', 'utf8', 'stateless', 'env',
];

type Args = Map<string, PhpResult>;

interface Globals {
  name: string;
  path: string | Record<string, string>;
  requirements: Record<string, string>;
  defaults: Record<string, RouteValue>;
  methods: string[];
}

const EMPTY_GLOBALS: Globals = { name: '', path: '', requirements: {}, defaults: {}, methods: [] };

function routeArgs(attr: Node): Args {
  const args: Args = new Map();
  const list = attr.childForFieldName('parameters');
  let position = 0;
  for (const arg of list?.namedChildren ?? []) {
    if (!arg || arg.type !== 'argument') continue;
    const nameNode = arg.childForFieldName('name');
    const valueNode = arg.namedChildren.find((c) => c !== null && c.id !== nameNode?.id) ?? null;
    const key = nameNode ? nameNode.text : ROUTE_PARAMS[position++];
    if (key) args.set(key, evalPhp(valueNode));
  }
  return args;
}

function isRecord(v: PhpResult | undefined): v is { [key: string]: PhpValue } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stringMap(v: PhpResult | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
  return out;
}

function scalarMap(v: PhpResult | undefined): Record<string, RouteValue> {
  const out: Record<string, RouteValue> = {};
  if (isRecord(v)) {
    for (const [k, x] of Object.entries(v)) if (x === null || typeof x !== 'object') out[k] = x;
  }
  return out;
}

function methodList(v: PhpResult | undefined): string[] {
  if (typeof v === 'string') return v.split('|').filter(Boolean).map((m) => m.toUpperCase());
  if (Array.isArray(v)) return v.filter((m): m is string => typeof m === 'string').map((m) => m.toUpperCase());
  return [];
}

function envAllows(v: PhpResult | undefined, env: string): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v === env;
  if (Array.isArray(v)) return v.length === 0 || v.includes(env);
  return true; // valeur inconnue : on garde
}

/** Chemin : chaîne, ou tableau locale → chemin ; undefined si non évaluable. */
function routePath(v: PhpResult | undefined): string | Record<string, string> | undefined {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (isRecord(v)) return stringMap(v);
  return undefined;
}

function location(path: string, node: Node): SourceLocation {
  return { path, line: node.startPosition.row, character: node.startPosition.column };
}

function namespaceOf(classNode: Node, root: Node): string {
  // namespace Foo { class … } : ancêtre direct
  for (let p = classNode.parent; p; p = p.parent) {
    if (p.type === 'namespace_definition') return p.childForFieldName('name')?.text ?? '';
  }
  // namespace Foo; … class … : dernière déclaration qui précède la classe
  let ns = '';
  for (const child of root.namedChildren) {
    if (!child || child.startIndex > classNode.startIndex) break;
    if (child.type === 'namespace_definition') ns = child.childForFieldName('name')?.text ?? '';
  }
  return ns;
}

/** Élément décoré par un attribut : attribute → attribute_group → attribute_list → déclaration. */
function ownerOf(attr: Node): Node | null {
  return attr.parent?.parent?.parent ?? null;
}

interface ClassRoutes {
  node: Node;
  classAttrs: Node[];
  methodAttrs: Map<number, Node[]>; // id du method_declaration → attributs
}

/**
 * Routes déclarées par attributs dans un fichier PHP (texte fourni : fonctionne aussi sur un
 * document non enregistré). Les classes abstraites et les valeurs non littérales sont ignorées.
 */
export function parseAttributeRoutes(
  parsers: Parsers,
  file: string,
  text: string,
  imp: RouteImportOptions,
  env: string,
): RouteInfo[] {
  const query = parsers.query('php', 'route-attribute');
  if (!query || !text.includes('Route')) return [];
  const tree = parsers.parse('php', text);
  try {
    const classes = new Map<number, ClassRoutes>();
    for (const capture of query.captures(tree.rootNode)) {
      if (capture.name !== 'route') continue;
      const owner = ownerOf(capture.node);
      if (!owner) continue;
      if (owner.type === 'class_declaration') {
        classEntry(classes, owner).classAttrs.push(capture.node);
      } else if (owner.type === 'method_declaration') {
        const cls = owner.parent?.parent; // declaration_list → class_declaration
        if (cls?.type !== 'class_declaration') continue;
        const entry = classEntry(classes, cls);
        const list = entry.methodAttrs.get(owner.id) ?? [];
        list.push(capture.node);
        entry.methodAttrs.set(owner.id, list);
      }
    }
    const routes: RouteInfo[] = [];
    for (const cls of classes.values()) routes.push(...classRoutes(cls, tree.rootNode, file, imp, env));
    return routes;
  } finally {
    tree.delete();
  }
}

function classEntry(map: Map<number, ClassRoutes>, node: Node): ClassRoutes {
  let entry = map.get(node.id);
  if (!entry) {
    entry = { node, classAttrs: [], methodAttrs: new Map() };
    map.set(node.id, entry);
  }
  return entry;
}

function classRoutes(cls: ClassRoutes, root: Node, file: string, imp: RouteImportOptions, env: string): RouteInfo[] {
  const node = cls.node;
  if (node.namedChildren.some((c) => c?.type === 'abstract_modifier')) return [];
  const className = node.childForFieldName('name')?.text;
  if (!className) return [];
  const ns = namespaceOf(node, root);
  const fqcn = ns ? `${ns}\\${className}` : className;

  // getGlobals() : seul le premier #[Route] de la classe compte.
  const globals: Globals = { ...EMPTY_GLOBALS };
  const first = cls.classAttrs[0];
  if (first) {
    const args = routeArgs(first);
    if (!envAllows(args.get('env'), env)) return [];
    const name = args.get('name');
    const path = routePath(args.get('path'));
    if (typeof name === 'string') globals.name = name;
    if (path !== undefined) globals.path = path;
    globals.requirements = stringMap(args.get('requirements'));
    globals.defaults = scalarMap(args.get('defaults'));
    globals.methods = methodList(args.get('methods'));
  }

  const methods = (node.childForFieldName('body')?.namedChildren ?? []).filter(
    (c): c is Node => c !== null && c.type === 'method_declaration',
  );
  const routes: RouteInfo[] = [];
  for (const method of methods) {
    let defaultIndex = 0;
    for (const attr of cls.methodAttrs.get(method.id) ?? []) {
      const built = buildRoutes(attr, globals, fqcn, method, file, imp, env, defaultIndex);
      defaultIndex = built.defaultIndex;
      routes.push(...built.routes);
    }
  }
  // Contrôleur invocable : les #[Route] de la classe décrivent __invoke (globals remis à zéro).
  const invoke = methods.find((m) => m.childForFieldName('name')?.text === '__invoke');
  if (routes.length === 0 && invoke) {
    let defaultIndex = 0;
    for (const attr of cls.classAttrs) {
      const built = buildRoutes(attr, EMPTY_GLOBALS, fqcn, invoke, file, imp, env, defaultIndex);
      defaultIndex = built.defaultIndex;
      routes.push(...built.routes);
    }
  }
  return routes;
}

/** Valeurs par défaut des paramètres de la méthode qui apparaissent dans le chemin. */
function methodParamDefaults(method: Node, paths: string[], explicit: Record<string, RouteValue>): Record<string, RouteValue> {
  const out: Record<string, RouteValue> = {};
  for (const param of method.childForFieldName('parameters')?.namedChildren ?? []) {
    if (!param) continue;
    const defaultNode = param.childForFieldName('default_value');
    const name = param.childForFieldName('name')?.text.replace(/^\$/, '');
    if (!defaultNode || !name || Object.hasOwn(explicit, name)) continue;
    const placeholder = new RegExp(`\\{(?:[^}:<]+:${name}(?:\\.[^}<]+)?|${name})(?:<.*?>)?\\}`);
    if (!paths.some((p) => placeholder.test(p))) continue;
    const value = evalPhp(defaultNode);
    out[name] = value === UNKNOWN || (typeof value === 'object' && value !== null) ? null : value;
  }
  return out;
}

function buildRoutes(
  attr: Node,
  globals: Globals,
  fqcn: string,
  method: Node,
  file: string,
  imp: RouteImportOptions,
  env: string,
  defaultIndex: number,
): { routes: RouteInfo[]; defaultIndex: number } {
  const args = routeArgs(attr);
  const none = { routes: [], defaultIndex };
  if (!envAllows(args.get('env'), env)) return none;
  const methodNameNode = method.childForFieldName('name');
  const methodName = methodNameNode?.text ?? '';
  const explicitName = args.get('name');
  if (explicitName === UNKNOWN || (explicitName !== undefined && explicitName !== null && typeof explicitName !== 'string')) {
    return none;
  }
  const path = routePath(args.get('path'));
  if (path === undefined) return none;

  let index = defaultIndex;
  const baseName = globals.name + (typeof explicitName === 'string' ? explicitName : defaultRouteName(fqcn, methodName, index++));

  // Chemins (éventuellement localisés), préfixe de classe compris.
  const prefix = globals.path;
  const paths: Array<[string | undefined, string]> = [];
  if (typeof path !== 'string') {
    for (const [locale, p] of Object.entries(path)) {
      paths.push([locale, (typeof prefix === 'string' ? prefix : (prefix[locale] ?? '')) + p]);
    }
  } else if (typeof prefix !== 'string') {
    for (const [locale, p] of Object.entries(prefix)) paths.push([locale, p + path]);
  } else {
    paths.push([undefined, prefix + path]);
  }

  const explicitDefaults = { ...globals.defaults, ...scalarMap(args.get('defaults')) };
  const paramDefaults = methodParamDefaults(method, paths.map(([, p]) => p), explicitDefaults);
  const requirements = { ...globals.requirements, ...stringMap(args.get('requirements')) };
  const methods = [...globals.methods, ...methodList(args.get('methods'))];
  const controller = methodName === '__invoke' ? fqcn : `${fqcn}::${methodName}`;
  const declaration = location(file, attr.parent ?? attr);
  const controllerLocation = methodNameNode ? location(file, methodNameNode) : undefined;

  const routes = paths.map(([locale, rawPath]): RouteInfo => {
    const inline = normalizeRoutePath(rawPath);
    const localeDefaults: Record<string, RouteValue> = locale ? { _locale: locale, _canonical_route: imp.namePrefix + baseName } : {};
    return {
      name: imp.namePrefix + baseName + (locale ? `.${locale}` : ''),
      path: applyPrefix(imp.prefix, inline.path, imp.trailingSlashOnRoot),
      methods,
      controller,
      defaults: { ...inline.defaults, ...explicitDefaults, ...paramDefaults, ...localeDefaults },
      requirements: { ...inline.requirements, ...requirements },
      source: 'attribute',
      declaration,
      ...(controllerLocation ? { controllerLocation } : {}),
    };
  });
  return { routes, defaultIndex: index };
}
