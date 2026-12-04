import { describe, expect, it } from 'vitest';
import { UnserializeError, phpList, phpUnserialize } from '../../src/sources/php/unserialize';

describe('phpUnserialize', () => {
  it.each([
    ['N;', null],
    ['b:1;', true],
    ['b:0;', false],
    ['i:-42;', -42],
    ['d:1.5;', 1.5],
    ['s:3:"abc";', 'abc'],
    ['s:0:"";', ''],
  ])('%s', (input, expected) => {
    expect(phpUnserialize(input)).toBe(expected);
  });

  it('longueurs en octets (UTF-8)', () => {
    // « é » et « → » : 2 et 3 octets.
    expect(phpUnserialize('s:7:"é → ";')).toBe('é → ');
  });

  it('chaîne contenant des guillemets et des points-virgules', () => {
    expect(phpUnserialize('s:8:"a";"b";c";')).toBe('a";"b";c');
  });

  it('tableaux imbriqués (clés entières et chaînes, ordre conservé)', () => {
    const value = phpUnserialize('a:2:{i:0;a:2:{s:4:"file";s:5:"/a/b ";s:4:"line";i:3;}i:1;a:1:{s:5:"trace";a:0:{}}}');
    expect(value).toEqual({ 0: { file: '/a/b ', line: 3 }, 1: { trace: {} } });
    expect(phpList(value).length).toBe(2);
  });

  it.each([['O:8:"stdClass":0:{}'], ['s:10:"abc";'], ['a:1:{i:0;'], ['x']])('format refusé %s', (input) => {
    expect(() => phpUnserialize(input)).toThrow(UnserializeError);
  });
});
