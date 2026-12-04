import { describe, expect, it } from 'vitest';
import { offsetAt, parseChain, positionAt, twigCursorContext } from '../../src/parsing/twigScan';

/** Contexte au marqueur `|` du texte (le marqueur est retiré ; `¦` représente un vrai `|`). */
function at(textWithCursor: string) {
  const offset = textWithCursor.indexOf('‸');
  const text = textWithCursor.replace('‸', '');
  const c = twigCursorContext(text, offset);
  if (!c || c.kind === 'none') return c?.kind;
  const start = offsetAt(text, c.range.start);
  const end = offsetAt(text, c.range.end);
  return [c.kind, c.prefix, text.slice(start, end), ...(c.kind === 'expression' && c.tag ? [c.tag] : [])];
}

describe('twigCursorContext', () => {
  it('hors directive : undefined ; commentaire et chaîne : none', () => {
    expect(at('<p>‸</p>')).toBeUndefined();
    expect(at('{{ x }} ‸')).toBeUndefined();
    expect(at('{# {{ x‸ #}')).toBe('none');
    expect(at("{{ 'abc‸' }}")).toBe('none');
    expect(at("{{ include('a‸")).toBe('none');
  });

  it('filtre après |, avec ou sans préfixe, y compris au milieu du mot', () => {
    expect(at('{{ name|‸ }}')).toEqual(['filter', '', '']);
    expect(at('{{ name|up‸ }}')).toEqual(['filter', 'up', 'up']);
    expect(at('{{ name|up‸per }}')).toEqual(['filter', 'up', 'upper']);
    expect(at("{{ 'k'|trans|lo‸")).toEqual(['filter', 'lo', 'lo']);
    expect(at('{% for p in products|so‸ %}')).toEqual(['filter', 'so', 'so']);
  });

  it('test après is / is not', () => {
    expect(at('{% if x is ‸ %}')).toEqual(['test', '', '']);
    expect(at('{% if x is not def‸ %}')).toEqual(['test', 'def', 'def']);
    expect(at('{{ x is same‸ }}')).toEqual(['test', 'same', 'same']);
  });

  it('expression : début d’opérande (fonction ou variable)', () => {
    expect(at('{{ ‸ }}')).toEqual(['expression', '', '']);
    expect(at('{{ ti‸ }}')).toEqual(['expression', 'ti', 'ti']);
    expect(at('{{ a ~ b‸ }}')).toEqual(['expression', 'b', 'b']);
    expect(at('{{ path(‸) }}')).toEqual(['expression', '', '']);
    expect(at("{{ path('x', {slug: s‸}) }}")).toEqual(['expression', 's', 's']);
    expect(at('{% if us‸ %}')).toEqual(['expression', 'us', 'us', 'if']);
    expect(at('{% if a and b‸ %}')).toEqual(['expression', 'b', 'b', 'if']);
    expect(at('{% set x = y‸ %}')).toEqual(['expression', 'y', 'y', 'set']);
    expect(at('{% for p in pro‸ %}')).toEqual(['expression', 'pro', 'pro', 'for']);
    expect(at("{% include 'x' with {a: v‸} %}")).toEqual(['expression', 'v', 'v', 'include']);
  });

  it('none : attribut, clé de hash, opérateur attendu, noms déclarés, nom de balise', () => {
    expect(at('{{ path("x").na‸ }}')).toBe('none');
    expect(at('{{ 1.‸ }}')).toBe('none');
    expect(at('{{ items[0].‸ }}')).toBe('none');
    expect(at("{{ path('x', {sl‸}) }}")).toBe('none');
    expect(at('{{ {a: 1, b‸: 2} }}')).toBe('none');
    expect(at('{{ x i‸ }}')).toBe('none');
    expect(at('{{ 12‸ }}')).toBe('none');
    expect(at('{% set ti‸ %}')).toBe('none');
    expect(at('{% for it‸ in items %}')).toBe('none');
    expect(at('{% if‸ %}')).toBe('none');
    expect(at("{% import 'm.html.twig' as fo‸ %}")).toBe('none');
    expect(at('{% macro row(la‸) %}')).toBe('none');
  });

  it('nom de bloc dans {% block %}', () => {
    expect(at('{% block ‸ %}')).toEqual(['block', '', '']);
    expect(at('{%- block ti‸tle -%}')).toEqual(['block', 'ti', 'title']);
    expect(at('{% block title ‸ %}')).toBe('none');
  });

  it('les directives précédentes sont ignorées, même avec des hashes imbriqués (}})', () => {
    expect(at("{{ include('x', {a: {b: 1}}) }}<p>‸</p>")).toBeUndefined();
    expect(at("{{ include('x', {a: {b: 1}}) ~ t‸ }}")).toEqual(['expression', 't', 't']);
    expect(at("{% set s = '%}' %}{{ s|‸ }}")).toEqual(['filter', '', '']);
    expect(at('{# {{ #}{{ x|e‸ }}')).toEqual(['filter', 'e', 'e']);
  });

  it('positions : CRLF et lignes multiples', () => {
    const text = 'a\r\n{{ x|\r\nup }}';
    expect(positionAt(text, offsetAt(text, { line: 2, character: 2 }))).toEqual({ line: 2, character: 2 });
    expect(at('<div>\r\n  {{ x|lo‸ }}\r\n</div>')).toEqual(['filter', 'lo', 'lo']);
  });
});

describe('attribut après `.` : chaîne qui précède', () => {
  const member = (textWithCursor: string) => {
    const offset = textWithCursor.indexOf('‸');
    const c = twigCursorContext(textWithCursor.replace('‸', ''), offset);
    return c?.kind === 'member' ? [c.chain, c.prefix] : c?.kind;
  };

  it('variable, attributs, appels, filtres', () => {
    expect(member('{{ user.na‸ }}')).toEqual([['user'], 'na']);
    expect(member('{{ product.category.‸ }}')).toEqual([['product', 'category'], '']);
    expect(member("{{ a.b(1, 'x').c.‸ }}")).toEqual([['a', 'b', 'c'], '']);
    expect(member('{{ items¦first.‸ }}'.replace('¦', '|'))).toEqual([['items', '|first'], '']);
    expect(member('{{ items¦slice(1, 2)¦first.na‸ }}'.replaceAll('¦', '|'))).toEqual([['items', '|slice', '|first'], 'na']);
    expect(member('{% if a and b.‸ %}')).toEqual([['b'], '']);
    expect(member('{% for p in category.products.‸ %}')).toEqual([['category', 'products'], '']);
  });

  it('parseChain : expression complète', () => {
    expect(parseChain('product.category')).toEqual(['product', 'category']);
    expect(parseChain(' items|first ')).toEqual(['items', '|first']);
    expect(parseChain("a.getB(c, 'd').e")).toEqual(['a', 'getB', 'e']);
    expect(parseChain('items|default(other)')).toEqual(['items', '|default']);
    expect(parseChain('a ~ b')).toBeUndefined();
    expect(parseChain('a and b')).toBeUndefined();
    expect(parseChain("'x'")).toBeUndefined();
    expect(parseChain('[a, b]')).toBeUndefined();
    expect(parseChain('foo(a).b')).toBeUndefined();
  });
});
