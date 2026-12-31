// Lecture légère d'un contrôleur Stimulus (JavaScript ou TypeScript), sans analyseur complet :
// `static targets / values / classes / outlets` et méthodes de la classe, avec leur position.
// Commentaires, chaînes et expressions régulières sont masqués avant de compter les accolades.
// Les membres hérités d'une autre classe du projet ne sont pas suivis.

import { positionAt } from '../../parsing/twigScan';

export interface StimulusMember {
  name: string;
  line: number;
  character: number;
}

export interface StimulusValue extends StimulusMember {
  /** `String`, `Number`, `Boolean`, `Array` ou `Object`. */
  type?: string;
  default?: string;
}

export interface StimulusSource {
  targets: StimulusMember[];
  values: StimulusValue[];
  classes: StimulusMember[];
  outlets: StimulusMember[];
  /** Méthodes utilisables comme actions (ni privées, ni accesseurs, ni rappels de Stimulus). */
  methods: StimulusMember[];
}

const LIFECYCLE = /^(?:constructor|initialize|connect|disconnect|\w+(?:TargetConnected|TargetDisconnected|OutletConnected|OutletDisconnected|ValueChanged))$/;
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'super', 'new', 'typeof', 'await']);
const OPEN = '([{';
const CLOSE = ')]}';

/** Même longueur que le texte : contenu des chaînes, commentaires et regex remplacé par des espaces. */
function mask(text: string): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let previous = ''; // dernier caractère significatif : distingue une regex d'une division
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      const to = end < 0 ? text.length : end;
      blank(i, to);
      i = to - 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const to = end < 0 ? text.length : end + 2;
      blank(i, to);
      i = to - 1;
    } else if (c === '"' || c === "'" || c === '`' || (c === '/' && (previous === '' || '(,=:[!&|?{};+'.includes(previous)))) {
      let j = i + 1;
      let inClass = false;
      for (; j < text.length; j++) {
        const d = text[j]!;
        if (d === '\\') j++;
        else if (c === '/' && d === '[') inClass = true;
        else if (c === '/' && d === ']') inClass = false;
        else if (d === c && !inClass) break;
        else if (d === '\n' && c !== '`') break; // chaîne non fermée (frappe en cours)
      }
      blank(i + 1, j);
      i = j;
      previous = c;
    } else if (!/\s/.test(c)) previous = c;
  }
  return out.join('');
}

/** Index du délimiteur qui ferme celui de `open` (ou fin du texte). */
function closingIndex(masked: string, open: number): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (OPEN.includes(masked[i]!)) depth++;
    else if (CLOSE.includes(masked[i]!) && --depth === 0) return i;
  }
  return masked.length;
}

export function parseStimulusSource(text: string): StimulusSource {
  const source: StimulusSource = { targets: [], values: [], classes: [], outlets: [], methods: [] };
  const masked = mask(text);
  const member = (name: string, offset: number): StimulusMember => ({ name, ...positionAt(text, offset) });

  const classHead = /\bclass\b[^{]*\{/.exec(masked);
  if (!classHead) return source;
  const bodyStart = classHead.index + classHead[0].length;
  const bodyEnd = closingIndex(masked, bodyStart - 1);

  // Membres de premier niveau du corps de la classe.
  const re = /((?:(?:static|async|get|set|public|private|protected|override|readonly|declare)\s+|\*\s*)*)(#?[\w$]+)\s*/y;
  for (let i = bodyStart; i < bodyEnd; ) {
    const c = masked[i]!;
    if (OPEN.includes(c)) {
      i = closingIndex(masked, i) + 1;
      continue;
    }
    re.lastIndex = i;
    const m = /[\w$#*]/.test(c) ? re.exec(masked) : null;
    if (!m) {
      i++;
      continue;
    }
    const modifiers = m[1]!;
    const name = m[2]!;
    const nameOffset = m.index + modifiers.length;
    let next = m.index + m[0].length;
    const isStatic = /\bstatic\b/.test(modifiers);
    const accessor = /\b(?:get|set)\b/.test(modifiers);

    if (isStatic && /^(?:targets|values|classes|outlets)$/.test(name)) {
      // `static targets = […]` (annotation de type éventuelle), ou `static get targets() { return […]; }`.
      const marker = accessor ? masked.indexOf('return', next) + 'return'.length : masked.indexOf('=', next) + 1;
      const open = marker > 0 ? marker + masked.slice(marker).search(/\S/) : -1;
      if (open > next && open < bodyEnd && '[{'.includes(masked[open]!)) {
        const close = closingIndex(masked, open);
        if (name === 'values') source.values = readValues(text, masked, open + 1, close, member);
        else source[name as 'targets' | 'classes' | 'outlets'] = readStrings(text, open, close, masked, member);
        i = accessor ? closingIndex(masked, masked.indexOf('{', next)) + 1 : close + 1;
        continue;
      }
    }

    // Méthode `name(…) {` (génériques TypeScript compris) ou champ fléché `name = (…) =>`.
    if (masked[next] === '<') next = masked.indexOf('(', next);
    const isMethod = next >= 0 && masked[next] === '(';
    const isArrow = /^(?::[^=;]*)?=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=;{]*)?=>/.test(masked.slice(Math.max(next, 0), next + 300));
    if ((isMethod || isArrow) && !isStatic && !accessor && !/\b(?:private|protected)\b/.test(modifiers) && !name.startsWith('#') && !KEYWORDS.has(name) && !LIFECYCLE.test(name)) {
      if (!source.methods.some((x) => x.name === name)) source.methods.push(member(name, nameOffset));
    }
    if (isMethod) {
      // Paramètres, type de retour, puis corps (absent pour une surcharge TypeScript).
      next = closingIndex(masked, next) + 1;
      const end = masked.slice(next).search(/[{;]/);
      i = end < 0 ? bodyEnd : masked[next + end] === '{' ? closingIndex(masked, next + end) + 1 : next + end + 1;
    } else i = skipField(masked, Math.max(next, m.index + m[0].length), bodyEnd);
  }
  return source;
}

/** Fin d'un champ : `;`, ou fin de ligne hors délimiteurs quand la valeur est complète. */
function skipField(masked: string, from: number, end: number): number {
  for (let i = from; i < end; i++) {
    const c = masked[i]!;
    if (OPEN.includes(c)) i = closingIndex(masked, i);
    else if (c === ';') return i + 1;
    else if (c === '\n' && !/[=>,&|+?:]\s*$/.test(masked.slice(from, i)) && !/^\s*[.=?:&|+]/.test(masked.slice(i + 1, i + 200))) return i + 1;
  }
  return end;
}

function readStrings(text: string, open: number, close: number, masked: string, member: (name: string, offset: number) => StimulusMember): StimulusMember[] {
  const out: StimulusMember[] = [];
  for (let i = open + 1; i < close; i++) {
    const quote = masked[i]!;
    if (quote !== '"' && quote !== "'" && quote !== '`') continue;
    const end = masked.indexOf(quote, i + 1);
    if (end < 0 || end > close) break;
    out.push(member(text.slice(i + 1, end), i + 1));
    i = end;
  }
  return out;
}

/** `{ url: String, count: { type: Number, default: 1 } }`. */
function readValues(text: string, masked: string, from: number, close: number, member: (name: string, offset: number) => StimulusMember): StimulusValue[] {
  const out: StimulusValue[] = [];
  const re = /(["']?)([\w$]+|\s+)\1\s*:\s*/y;
  for (let i = from; i < close; ) {
    if (/[\s,]/.test(masked[i]!)) {
      i++;
      continue;
    }
    re.lastIndex = i;
    const m = re.exec(masked);
    if (!m) break;
    const offset = i + m[1]!.length;
    const name = text.slice(offset, offset + m[2]!.length);
    const start = i + m[0].length;
    let end = start;
    while (end < close && masked[end] !== ',') end = OPEN.includes(masked[end]!) ? closingIndex(masked, end) + 1 : end + 1;
    const value: StimulusValue = member(name, offset);
    if (masked[start] === '{') {
      const inner = text.slice(start + 1, end).replace(/\}\s*$/, '');
      const type = /\btype\s*:\s*(\w+)/.exec(inner)?.[1];
      const fallback = /\bdefault\s*:\s*([\s\S]+?)\s*(?:,\s*type\s*:[\s\S]*|,\s*)?$/.exec(inner)?.[1];
      if (type) value.type = type;
      if (fallback) value.default = fallback;
    } else {
      const type = /^\w+/.exec(masked.slice(start, end))?.[0];
      if (type) value.type = type;
    }
    out.push(value);
    i = end;
  }
  return out;
}
