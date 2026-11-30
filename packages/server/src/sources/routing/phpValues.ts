// Évaluation des expressions PHP littérales des attributs (chaînes, nombres, tableaux…).

import type { Node } from 'web-tree-sitter';

export type PhpValue = string | number | boolean | null | PhpValue[] | { [key: string]: PhpValue };

/** Valeur non évaluable statiquement (constante de classe inconnue, appel, variable…). */
export const UNKNOWN: unique symbol = Symbol('unknown');
export type PhpResult = PhpValue | typeof UNKNOWN;

/** Constantes courantes de Symfony utilisées dans les routes. */
const KNOWN_CONSTANTS: Record<string, string> = {
  // Symfony\Component\Routing\Requirement\Requirement
  'Requirement::ASCII_SLUG': '[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*',
  'Requirement::CATCH_ALL': '.+',
  'Requirement::DATE_YMD': '[0-9]{4}-(?:0[1-9]|1[012])-(?:0[1-9]|[12][0-9]|(?<!02-)3[01])',
  'Requirement::DIGITS': '[0-9]+',
  'Requirement::POSITIVE_INT': '[1-9][0-9]*',
  'Requirement::UID_BASE32': '[0-9A-HJKMNP-TV-Z]{26}',
  'Requirement::UID_BASE58': '[1-9A-HJ-NP-Za-km-z]{22}',
  'Requirement::UID_RFC4122': '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',
  'Requirement::ULID': '[0-7][0-9A-HJKMNP-TV-Z]{25}',
  'Requirement::UUID': '[0-9a-f]{8}-[0-9a-f]{4}-[13-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',
};

function unquoteSingle(raw: string): string {
  return raw.replace(/\\(['\\])/g, '$1');
}

function unquoteDouble(raw: string): string {
  const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', v: '\v', e: '\x1b', f: '\f', $: '$', '"': '"', '\\': '\\' };
  return raw.replace(/\\([ntrvef$"\\])/g, (_m, c: string) => escapes[c] ?? c);
}

export function evalPhp(node: Node | null): PhpResult {
  if (!node) return UNKNOWN;
  switch (node.type) {
    case 'string':
      return unquoteSingle(node.text.slice(1, -1));
    case 'encapsed_string': {
      // Interpolation ($x, {$x}) : valeur inconnue.
      const dynamic = node.namedChildren.some((c) => c && c.type !== 'string_content' && c.type !== 'escape_sequence');
      return dynamic ? UNKNOWN : unquoteDouble(node.text.slice(1, -1));
    }
    case 'integer':
      return Number.parseInt(node.text.replaceAll('_', ''), node.text.startsWith('0x') ? 16 : 10);
    case 'float':
      return Number.parseFloat(node.text.replaceAll('_', ''));
    case 'boolean':
      return node.text.toLowerCase() === 'true';
    case 'null':
      return null;
    case 'parenthesized_expression':
      return evalPhp(node.namedChildren[0] ?? null);
    case 'unary_op_expression': {
      const v = evalPhp(node.namedChildren[0] ?? null);
      return typeof v === 'number' && node.text.trim().startsWith('-') ? -v : v;
    }
    case 'binary_expression': {
      // Concaténation de littéraux : '/a'.'/b'
      if (node.childForFieldName('operator')?.text !== '.') return UNKNOWN;
      const left = evalPhp(node.childForFieldName('left'));
      const right = evalPhp(node.childForFieldName('right'));
      return typeof left === 'string' && typeof right === 'string' ? left + right : UNKNOWN;
    }
    case 'class_constant_access_expression': {
      const [cls, constant] = node.namedChildren;
      const short = `${cls?.text.split('\\').pop() ?? ''}::${constant?.text ?? ''}`;
      if (short.startsWith('Request::METHOD_')) return short.slice('Request::METHOD_'.length);
      return KNOWN_CONSTANTS[short] ?? UNKNOWN;
    }
    case 'array_creation_expression':
      return evalArray(node);
    default:
      return UNKNOWN;
  }
}

function evalArray(node: Node): PhpResult {
  const list: PhpValue[] = [];
  const map: Record<string, PhpValue> = {};
  let keyed = false;
  for (const el of node.namedChildren) {
    if (!el || el.type !== 'array_element_initializer') continue;
    const parts = el.namedChildren.filter((c) => c !== null);
    const hasKey = el.children.some((c) => c?.type === '=>');
    if (hasKey) {
      const key = evalPhp(parts[0] ?? null);
      const value = evalPhp(parts[1] ?? null);
      if (key === UNKNOWN || value === UNKNOWN || typeof key === 'object' || key === null) return UNKNOWN;
      keyed = true;
      map[String(key)] = value;
    } else {
      const value = evalPhp(parts[0] ?? null);
      if (value === UNKNOWN) return UNKNOWN;
      map[String(list.length)] = value;
      list.push(value);
    }
  }
  return keyed ? map : list;
}
