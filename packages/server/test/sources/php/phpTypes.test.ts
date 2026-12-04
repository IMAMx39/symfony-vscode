import { describe, expect, it } from 'vitest';
import { docTagType, docTemplates, parseDocType } from '../../../src/sources/php/phpTypes';

const resolve = (name: string) => (name === 'T' ? undefined : name.startsWith('\\') ? name.slice(1) : `App\\${name}`);
const product = { classes: ['App\\Product'] };

describe('types PHP (déclarés et docblocks)', () => {
  it.each([
    ['Product', product],
    ['?Product', product],
    ['Product|null', product],
    ['null|Product|false', product],
    ['int', { classes: [] }],
    ['array{a: Product}', { classes: [] }],
    ['(A&B)|null', { classes: ['App\\A', 'App\\B'] }],
    ['Product[]', { classes: [], element: product }],
    ['?Product[]', { classes: [], element: product }],
    ['list<Product>', { classes: [], element: product }],
    ['array<int, Product>', { classes: [], element: product }],
    ['iterable<string, Product>', { classes: [], element: product }],
    ['Collection<int, Product>', { classes: ['App\\Collection'], element: product }],
    ['\\Doctrine\\Common\\Collections\\Collection<int, \\App\\Entity\\Product>|null', {
      classes: ['Doctrine\\Common\\Collections\\Collection'],
      element: { classes: ['App\\Entity\\Product'] },
    }],
    ['T|null', { classes: [] }],
    ['array<T>', { classes: [] }],
  ])('%s', (text, expected) => {
    expect(parseDocType(text, resolve)).toEqual(expected);
  });

  it('balises de docblock : @return, @var, @param ; variantes phpstan/psalm prioritaires', () => {
    expect(docTagType('/** @return Collection<int, Product> */', 'return')).toBe('Collection<int, Product>');
    expect(docTagType('/**\n * Résumé.\n *\n * @return Product[] liste\n */', 'return')).toBe('Product[]');
    expect(docTagType('/** @return array @phpstan-return list<Product> */', 'return')).toBe('list<Product>');
    expect(docTagType('/** @var Product $p */', 'var', '$p')).toBe('Product');
    expect(docTagType('/** @var Product $p */', 'var', '$q')).toBeUndefined();
    expect(docTagType('/**\n * @param int $a\n * @param Product[] $items\n */', 'param', '$items')).toBe('Product[]');
    expect(docTagType('// @return Product', 'return')).toBeUndefined();
  });

  it('paramètres de type génériques (@template)', () => {
    expect(docTemplates('/**\n * @template T of object\n * @template-covariant TKey\n * @phpstan-template V\n */')).toEqual(['T', 'TKey', 'V']);
  });
});
