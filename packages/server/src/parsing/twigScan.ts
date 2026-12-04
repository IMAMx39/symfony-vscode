// Analyse lexicale du Twig autour du curseur, pour la complétion : le code en cours de frappe est
// souvent incomplet (`{{ user|`, `{% if x is `), et tree-sitter n'y produit que des nœuds ERROR.
// Le texte est parcouru depuis le début : contenu, puis directives `{{ }}`, `{% %}`, `{# #}` dont
// les chaînes et les parenthèses sont suivies (un `}}` qui ferme deux hashes ne termine pas la
// directive).

import type { Position, Range } from 'vscode-languageserver';

export type TwigCursorContext =
  /** Nom de filtre après `|`. */
  | { kind: 'filter'; prefix: string; range: Range }
  /** Nom de test après `is` / `is not`. */
  | { kind: 'test'; prefix: string; range: Range }
  /** Début d'opérande : fonction ou variable. `tag` : balise de la directive `{% %}`. */
  | { kind: 'expression'; prefix: string; range: Range; tag: string | undefined }
  /** Nom de bloc dans `{% block | %}`. */
  | { kind: 'block'; prefix: string; range: Range }
  /**
   * Attribut après `.` : `chain` = expression qui précède (variable, attributs, filtres `|f`),
   * ex. `product.category.` → ['product', 'category'] ; `items|first.` → ['items', '|first'].
   */
  | { kind: 'member'; chain: string[]; prefix: string; range: Range }
  /** Dans une directive, mais ailleurs (attribut d'une expression complexe, clé de hash, chaîne, commentaire…). */
  | { kind: 'none' };

interface Token {
  type: 'name' | 'string' | 'number' | 'punct';
  text: string;
  start: number;
  end: number;
}

/** Mots-clés après lesquels une expression commence (les autres noms sont des opérandes). */
const EXPRESSION_KEYWORDS = new Set([
  'and', 'or', 'not', 'in', 'is', 'with', 'if', 'else', 'elseif', 'matches', 'starts', 'ends', 'has', 'some', 'every',
  'xor', 'b-and', 'b-or', 'b-xor', 'return',
]);

/** Balises dont les arguments ne sont pas des expressions à compléter (noms qu'elles déclarent…). */
const NO_EXPRESSION_TAGS = new Set(['block', 'endblock', 'macro', 'from', 'import', 'use', 'props', 'trans_default_domain']);

const NAME_START = /[A-Za-z_\u0080-￿]/;
const NAME_PART = /[\w\u0080-￿]/;

/** Offset (UTF-16) d'une position dans le texte ; les fins de ligne `\r\n` comptent pour deux. */
export function offsetAt(text: string, position: Position): number {
  let offset = 0;
  for (let line = 0; line < position.line; line++) {
    const nl = text.indexOf('\n', offset);
    if (nl < 0) return text.length;
    offset = nl + 1;
  }
  const lineEnd = text.indexOf('\n', offset);
  const max = (lineEnd < 0 ? text.length : lineEnd) - offset;
  return offset + Math.min(position.character, Math.max(max, 0));
}

export function positionAt(text: string, offset: number): Position {
  let line = 0;
  let lineStart = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, character: offset - lineStart };
}

/** Fin d'une chaîne commençant à `start` (index après le guillemet fermant), ou -1 si non fermée. */
function stringEnd(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === quote) return i + 1;
  }
  return -1;
}

/**
 * Contexte de complétion à l'offset : undefined hors directive Twig (contenu HTML).
 */
export function twigCursorContext(text: string, offset: number): TwigCursorContext | undefined {
  const opener = /\{[{%#]/g;
  let pos = 0;
  for (;;) {
    opener.lastIndex = pos;
    const m = opener.exec(text);
    if (!m || m.index >= offset) return undefined; // le curseur est dans du contenu
    const kind = m[0];
    // Contrôle des espaces : `{{-`, `{%~`.
    const start = m.index + 2 + (text[m.index + 2] === '-' || text[m.index + 2] === '~' ? 1 : 0);
    if (kind === '{#') {
      const end = text.indexOf('#}', start);
      if (end < 0 || end + 2 > offset) return { kind: 'none' };
      pos = end + 2;
      continue;
    }
    const scan = scanDirective(text, start, kind === '{{' ? '}}' : '%}', offset);
    if (scan.inString) return { kind: 'none' };
    if (scan.atCursor) return classify(kind, scan.tokens, scan.stack, text, offset);
    pos = scan.end;
  }
}

interface DirectiveScan {
  tokens: Token[];
  stack: string[];
  /** Le curseur est dans cette directive (avant sa fin). */
  atCursor: boolean;
  /** Index après la fin de la directive. */
  end: number;
  /** Curseur dans une chaîne. */
  inString?: boolean;
}

function scanDirective(text: string, start: number, closer: string, offset: number): DirectiveScan {
  const tokens: Token[] = [];
  const stack: string[] = [];
  let i = start;
  while (i < text.length) {
    if (i >= offset) return { tokens, stack, atCursor: true, end: i };
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (stack.length === 0 && text.startsWith(closer, i)) return { tokens, stack, atCursor: false, end: i + 2 };
    if (c === "'" || c === '"') {
      const end = stringEnd(text, i);
      if (end < 0 || end > offset) return { tokens, stack, atCursor: true, end: text.length, inString: true };
      tokens.push({ type: 'string', text: text.slice(i, end), start: i, end });
      i = end;
      continue;
    }
    if (NAME_START.test(c)) {
      let j = i + 1;
      while (j < text.length && NAME_PART.test(text[j]!)) j++;
      tokens.push({ type: 'name', text: text.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (/\d/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[\d_]/.test(text[j]!)) j++;
      // `1.5` mais pas `1..5` (intervalle)
      if (text[j] === '.' && /\d/.test(text[j + 1] ?? '')) for (j++; j < text.length && /[\d_]/.test(text[j]!); j++);
      tokens.push({ type: 'number', text: text.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') stack.push(c);
    else if (c === ')' || c === ']' || c === '}') stack.pop();
    tokens.push({ type: 'punct', text: c, start: i, end: i + 1 });
    i++;
  }
  return { tokens, stack, atCursor: i >= offset, end: i };
}

function classify(directive: string, allTokens: Token[], stack: string[], text: string, offset: number): TwigCursorContext {
  // Le dernier jeton touche le curseur : c'est le mot en cours de frappe (s'il s'agit d'un nom).
  const last = allTokens.at(-1);
  const touching = last !== undefined && last.start < offset && last.end >= offset;
  if (touching && last.type === 'number') return { kind: 'none' };
  let tokens = allTokens;
  let prefixStart = offset;
  if (touching && last.type === 'name') {
    tokens = allTokens.slice(0, -1);
    prefixStart = last.start;
  }
  // Fin du mot après le curseur (complétion au milieu d'un nom).
  let prefixEnd = offset;
  while (prefixEnd < text.length && NAME_PART.test(text[prefixEnd]!)) prefixEnd++;
  const prefix = text.slice(prefixStart, offset);
  const range = (): Range => ({ start: positionAt(text, prefixStart), end: positionAt(text, prefixEnd) });

  if (stack.length > 0 && openedHashAwaitsKey(tokens, stack)) return { kind: 'none' };
  const prev = tokens.at(-1);
  const prevPrev = tokens.at(-2);
  if (prev?.text === '.' && prev.type === 'punct') {
    const chain = chainBefore(tokens, tokens.length - 1);
    return chain ? { kind: 'member', chain, prefix, range: range() } : { kind: 'none' };
  }
  if (prev?.text === '|' && prev.type === 'punct') return { kind: 'filter', prefix, range: range() };
  if (prev?.type === 'name' && (prev.text === 'is' || (prev.text === 'not' && prevPrev?.text === 'is'))) {
    return { kind: 'test', prefix, range: range() };
  }

  let tag: string | undefined;
  if (directive === '{%') {
    const first = tokens[0];
    if (!first) return { kind: 'none' }; // nom de balise
    if (first.type !== 'name') return { kind: 'none' };
    tag = first.text;
    if (tag === 'block' && tokens.length === 1) return { kind: 'block', prefix, range: range() };
    if (NO_EXPRESSION_TAGS.has(tag)) return { kind: 'none' };
    // Noms déclarés : `{% set x = …`, `{% for k, v in …`.
    if (tag === 'set' && !tokens.some((t) => t.text === '=')) return { kind: 'none' };
    if (tag === 'for' && !tokens.some((t) => t.type === 'name' && t.text === 'in')) return { kind: 'none' };
    if (prev === first) return { kind: 'expression', prefix, range: range(), tag };
  }
  if (prev?.type === 'name' && prev.text === 'as') return { kind: 'none' };
  // Après un opérande (`{{ x |`), on tape un opérateur, pas une expression.
  if (prev && isOperand(prev)) return { kind: 'none' };
  return { kind: 'expression', prefix, range: range(), tag };
}

/**
 * Chaîne d'attributs terminée juste avant le jeton `end` (un `.`) : `a.b(…).c|f` →
 * ['a', 'b', 'c', '|f'] ; undefined si sa tête n'est pas une variable (appel de fonction,
 * littéral, sous-expression, indice `[…]`).
 */
function chainBefore(tokens: Token[], end: number): string[] | undefined {
  const segments: string[] = [];
  let i = end - 1;
  for (;;) {
    let called = false;
    if (tokens[i]?.text === ')' && tokens[i]!.type === 'punct') {
      // Arguments d'un appel : jusqu'à la parenthèse ouvrante correspondante.
      let depth = 0;
      for (; i >= 0; i--) {
        const t = tokens[i]!;
        if (t.type !== 'punct') continue;
        if (t.text === ')') depth++;
        else if (t.text === '(' && --depth === 0) break;
      }
      i--;
      called = true;
    }
    const name = tokens[i];
    if (name?.type !== 'name') return undefined;
    const before = tokens[i - 1];
    if (before?.type === 'punct' && before.text === '.') {
      segments.push(name.text);
      i -= 2;
      continue;
    }
    if (before?.type === 'punct' && before.text === '|') {
      segments.push(`|${name.text}`);
      i -= 2;
      // L'opérande du filtre se termine par un nom ou une parenthèse : on continue.
      continue;
    }
    if (called || EXPRESSION_KEYWORDS.has(name.text)) return undefined;
    segments.push(name.text);
    return segments.reverse();
  }
}

/**
 * Chaîne d'attributs d'une expression Twig complète (`product.category`, `items|first`,
 * `a.getB(1)`) ; undefined pour toute autre expression.
 */
export function parseChain(expression: string): string[] | undefined {
  const text = expression.trim();
  if (text === '') return undefined;
  const scan = scanDirective(`${text} }}`, 0, '}}', Number.MAX_SAFE_INTEGER);
  const tokens = scan.tokens;
  if (scan.stack.length > 0 || tokens.length === 0) return undefined;
  // Fin de l'expression = position d'un `.` fictif après le dernier jeton.
  const chain = chainBefore([...tokens, { type: 'punct', text: '.', start: text.length, end: text.length }], tokens.length);
  if (!chain) return undefined;
  // Tous les jetons doivent appartenir à la chaîne (pas d'opérateur ni de hash).
  const consumed = tokens.filter((t) => t.type === 'name').length;
  const names = chain.length + countCallNames(tokens);
  return consumed === names ? chain : undefined;
}

/** Noms dans les arguments d'appels (`a.b(c)` : c), qui ne font pas partie de la chaîne. */
function countCallNames(tokens: Token[]): number {
  let depth = 0;
  let n = 0;
  for (const t of tokens) {
    if (t.type === 'punct' && (t.text === '(' || t.text === '[' || t.text === '{')) depth++;
    else if (t.type === 'punct' && (t.text === ')' || t.text === ']' || t.text === '}')) depth--;
    else if (t.type === 'name' && depth > 0) n++;
  }
  return n;
}

function isOperand(token: Token): boolean {
  if (token.type === 'string' || token.type === 'number') return true;
  if (token.type === 'name') return !EXPRESSION_KEYWORDS.has(token.text);
  return token.text === ')' || token.text === ']' || token.text === '}';
}

/** Le curseur est à une position de clé dans un hash : juste après `{` ou `,` du hash ouvert. */
function openedHashAwaitsKey(tokens: Token[], stack: string[]): boolean {
  if (stack.at(-1) !== '{') return false;
  const prev = tokens.at(-1);
  return prev?.type === 'punct' && (prev.text === '{' || prev.text === ',');
}
