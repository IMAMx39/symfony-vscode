// « Symfony: Go to route from URL » : routes qui correspondent à une URL (ou un chemin), dans
// l'ordre de l'index (celui de debug:router, donc du matcher de Symfony, quand la console a tourné).
// Les chemins sont compilés comme `RouteCompiler` : séparateurs, exigences, paramètres facultatifs
// en fin de chemin, `{!x}` jamais facultatif. Ni hôte, ni schéma, ni `condition` (non indexés).

import type { RouteInfo } from '../index/routeIndex';

const SEPARATORS = '/,;.:-_~+*=@|';
const VARIABLE = /\{(!)?([\w\u0080-￿]+)\}/g;
const HTTP_METHODS = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|PURGE|TRACE|CONNECT)\s+(.+)$/i;

export interface ParsedUrl {
  /** Chemin décodé (`rawurldecode`), sans requête ni fragment ni contrôleur frontal. */
  path: string;
  method?: string;
}

function decode(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

/**
 * URL complète (`https://x/blog?a=1`), hôte sans schéma (`localhost:8000/blog`), chemin (`/blog`,
 * `blog/x`), éventuellement précédé d'une méthode (`POST /contact`). Undefined si ce n'est pas une
 * URL HTTP.
 */
export function parseUrlInput(input: string): ParsedUrl | undefined {
  let text = input.trim();
  let method: string | undefined;
  const m = HTTP_METHODS.exec(text);
  if (m) {
    method = m[1]!.toUpperCase();
    text = m[2]!.trim();
  }
  if (!text) return undefined;
  let raw: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      raw = new URL(text).pathname;
    } catch {
      return undefined;
    }
  } else if (text.startsWith('/')) {
    raw = text;
  } else {
    const host = /^[^/?#]*/.exec(text)![0];
    if (/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?$/i.test(host) || /^[\w.-]+:\d+$/.test(host)) raw = text.slice(host.length) || '/';
    else if (text.includes(':')) return undefined; // autre schéma (mailto:…)
    else raw = `/${text}`;
  }
  let path = decode(raw.replace(/[?#].*$/, '')) || '/';
  if (path === '/index.php') path = '/';
  else if (path.startsWith('/index.php/')) path = path.slice('/index.php'.length);
  return method ? { path, method } : { path };
}

function quote(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** Exigence sans ancres (`Route::sanitizeRequirement`). */
function sanitizeRequirement(regex: string): string {
  let r = regex;
  if (r.startsWith('^')) r = r.slice(1);
  else if (r.startsWith('\\A')) r = r.slice(2);
  if (r.endsWith('$') && !r.endsWith('\\$')) r = r.slice(0, -1);
  else if (r.endsWith('\\z')) r = r.slice(0, -2);
  return r;
}

/** Premier caractère statique qui suit (variables retirées), s'il est un séparateur. */
function nextSeparator(following: string): string {
  const stripped = following.replace(VARIABLE, '');
  const first = stripped[0] ?? '';
  return first && SEPARATORS.includes(first) ? first : '';
}

type Token = { kind: 'text'; text: string } | { kind: 'variable'; prefix: string; regex: string; name: string; important: boolean };

interface CompiledRoute {
  regex: RegExp;
  /** Groupe nommé `p<i>` → nom du paramètre. */
  names: string[];
}

function tokenize(route: Pick<RouteInfo, 'path' | 'requirements'>): Token[] {
  const pattern = route.path;
  const tokens: Token[] = [];
  let pos = 0;
  for (const m of pattern.matchAll(VARIABLE)) {
    const preceding = pattern.slice(pos, m.index);
    pos = m.index + m[0].length;
    const precedingChar = [...preceding].pop() ?? '';
    const isSeparator = precedingChar !== '' && SEPARATORS.includes(precedingChar);
    if (isSeparator && preceding !== precedingChar) tokens.push({ kind: 'text', text: preceding.slice(0, -precedingChar.length) });
    else if (!isSeparator && preceding !== '') tokens.push({ kind: 'text', text: preceding });
    const name = m[2]!;
    const requirement = route.requirements[name];
    let regex: string;
    if (requirement === undefined) {
      const next = nextSeparator(pattern.slice(pos));
      regex = `[^${quote('/')}${next !== '/' && next !== '' ? quote(next) : ''}]+`;
    } else {
      regex = sanitizeRequirement(requirement);
    }
    tokens.push({ kind: 'variable', prefix: isSeparator ? precedingChar : '', regex, name, important: m[1] === '!' });
  }
  if (pos < pattern.length) tokens.push({ kind: 'text', text: pattern.slice(pos) });
  return tokens;
}

function compile(route: RouteInfo): CompiledRoute | undefined {
  const tokens = tokenize(route);
  let firstOptional = Number.MAX_SAFE_INTEGER;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (t.kind === 'variable' && !t.important && Object.hasOwn(route.defaults, t.name)) firstOptional = i;
    else break;
  }
  const names: string[] = [];
  let source = '';
  tokens.forEach((t, i) => {
    if (t.kind === 'text') {
      source += quote(t.text);
      return;
    }
    const group = `(?<p${names.length}>(?:${t.regex}))`;
    names.push(t.name);
    if (i === 0 && firstOptional === 0) {
      // Seul jeton, variable facultative : le séparateur reste obligatoire.
      source += `${quote(t.prefix)}${group}?`;
      return;
    }
    let part = `${quote(t.prefix)}${group}`;
    if (i >= firstOptional) {
      part = `(?:${part}`;
      if (i === tokens.length - 1) part += ')?'.repeat(tokens.length - firstOptional - (firstOptional === 0 ? 1 : 0));
    }
    source += part;
  });
  for (const flags of ['su', 's']) {
    try {
      return { regex: new RegExp(`^${source}$`, flags), names };
    } catch {
      // exigence propre à PCRE, ou invalide sans le drapeau `u` : essai suivant
    }
  }
  return undefined;
}

const compiled = new WeakMap<RouteInfo, CompiledRoute | null>();

function compiledRoute(route: RouteInfo): CompiledRoute | undefined {
  let c = compiled.get(route);
  if (c === undefined) {
    c = compile(route) ?? null;
    compiled.set(route, c);
  }
  return c ?? undefined;
}

/** Expression régulière du chemin de la route ; undefined si une exigence n'est pas compilable. */
export function compileRoutePath(route: RouteInfo): RegExp | undefined {
  return compiledRoute(route)?.regex;
}

export interface UrlMatch {
  route: RouteInfo;
  /** Paramètres présents dans l'URL (les facultatifs absents ne figurent pas). */
  params: Record<string, string>;
  /** La méthode demandée est acceptée (toujours vrai sans méthode). */
  methodAllowed: boolean;
  /** Correspond à une barre oblique finale près : Symfony redirige (GET/HEAD). */
  redirect: boolean;
}

function allows(route: RouteInfo, method: string | undefined): boolean {
  if (!method || route.methods.length === 0) return true;
  return route.methods.includes(method) || (method === 'HEAD' && route.methods.includes('GET'));
}

function exec(c: CompiledRoute, path: string): Record<string, string> | undefined {
  const m = c.regex.exec(path);
  if (!m) return undefined;
  const params: Record<string, string> = {};
  c.names.forEach((name, i) => {
    const value = m.groups?.[`p${i}`];
    if (value !== undefined) params[name] = value;
  });
  return params;
}

/** Routes dont le chemin correspond, dans l'ordre de `routes`. */
export function matchUrl(routes: readonly RouteInfo[], url: ParsedUrl): UrlMatch[] {
  const toggled = url.path === '/' ? undefined : url.path.endsWith('/') ? url.path.slice(0, -1) : `${url.path}/`;
  const canRedirect = toggled !== undefined && (!url.method || url.method === 'GET' || url.method === 'HEAD');
  const matches: UrlMatch[] = [];
  for (const route of routes) {
    const c = compiledRoute(route);
    if (!c) continue;
    let params = exec(c, url.path);
    let redirect = false;
    if (!params && canRedirect) {
      params = exec(c, toggled!);
      redirect = params !== undefined;
    }
    if (params) matches.push({ route, params, methodAllowed: allows(route, url.method), redirect });
  }
  return matches;
}
