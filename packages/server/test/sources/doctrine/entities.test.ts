import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EntityIndex } from '../../../src/index/entityIndex';
import { readComposerInfo } from '../../../src/sources/composer';
import { readDoctrineMappings } from '../../../src/sources/doctrine/doctrineConfig';
import { loadEntityIndex } from '../../../src/sources/doctrine/entityLoader';
import { parseMappedClasses } from '../../../src/sources/doctrine/entityParser';
import { fileScope, resolveClassName } from '../../../src/sources/php/phpNames';
import { fixtureRoot, testParsers } from '../../helpers';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-doctrine-'));
  tmpDirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

describe('phpNames', () => {
  it('namespace, use (alias, groupes) et noms qualifiés', async () => {
    const parsers = await testParsers();
    const tree = parsers.parse(
      'php',
      '<?php namespace App\\Entity; use Doctrine\\ORM\\Mapping as ORM; use A\\{B, C as D}; use function strlen; class X {}',
    );
    try {
      const scope = fileScope(tree.rootNode);
      expect(scope.namespace).toBe('App\\Entity');
      expect(resolveClassName(scope, 'ORM\\Column')).toBe('Doctrine\\ORM\\Mapping\\Column');
      expect(resolveClassName(scope, 'orm\\Id')).toBe('Doctrine\\ORM\\Mapping\\Id');
      expect(resolveClassName(scope, 'B')).toBe('A\\B');
      expect(resolveClassName(scope, 'D')).toBe('A\\C');
      expect(resolveClassName(scope, 'Product')).toBe('App\\Entity\\Product');
      expect(resolveClassName(scope, '\\Foo\\Bar')).toBe('Foo\\Bar');
      expect(resolveClassName(scope, 'strlen')).toBe('App\\Entity\\strlen');
    } finally {
      tree.delete();
    }
  });
});

describe('readDoctrineMappings', () => {
  it('fixture : mapping App par attributs', async () => {
    expect(await readDoctrineMappings(fixtureRoot, () => undefined)).toEqual([
      { dir: path.join(fixtureRoot, 'src/Entity'), prefix: 'App\\Entity' },
    ]);
  });

  it('entity_managers multiples ; mappings non « attribute » ignorés ; défaut src/Entity', async () => {
    const root = project({
      'config/packages/doctrine.yaml': [
        'doctrine:',
        '  orm:',
        '    entity_managers:',
        '      default:',
        '        mappings:',
        '          Main: { type: attribute, dir: "%kernel.project_dir%/src/Main", prefix: App\\Main }',
        '          Legacy: { type: xml, dir: "%kernel.project_dir%/config/doctrine", prefix: App\\Legacy }',
        '      other:',
        '        mappings:',
        '          Other: { dir: "%kernel.project_dir%/src/Other", prefix: App\\Other }',
      ].join('\n'),
    });
    expect(await readDoctrineMappings(root, () => undefined)).toEqual([
      { dir: path.join(root, 'src/Main'), prefix: 'App\\Main' },
      { dir: path.join(root, 'src/Other'), prefix: 'App\\Other' },
    ]);
    const empty = project({ 'composer.json': '{}' });
    expect(await readDoctrineMappings(empty, () => undefined)).toEqual([{ dir: path.join(empty, 'src/Entity'), prefix: 'App\\Entity' }]);
  });
});

describe('parseMappedClasses', () => {
  it('Product : entité, repository, trait, champs et associations', async () => {
    const file = path.join(fixtureRoot, 'src/Entity/Product.php');
    const [product] = parseMappedClasses(await testParsers(), file, readFileSync(file, 'utf8'));
    expect(product).toMatchObject({
      fqcn: 'App\\Entity\\Product',
      kind: 'entity',
      repositoryClass: 'App\\Repository\\ProductRepository',
      traits: ['App\\Entity\\TimestampableTrait'],
      location: { path: file, line: 9, character: 6 },
    });
    expect(product!.fields.map((f) => [f.name, f.kind, f.type ?? null, f.target ?? null, f.location.line])).toEqual([
      ['id', 'id', 'int', null, 16],
      ['name', 'field', 'string', null, 19],
      ['description', 'field', 'text', null, 22],
      ['price', 'embedded', null, 'App\\Entity\\Money', 25],
      ['category', 'association', 'ManyToOne', 'App\\Entity\\Category', 29],
    ]);
  });

  it('noms importés sans alias, embeddable, trait, propriétés promues', async () => {
    const parsers = await testParsers();
    const money = path.join(fixtureRoot, 'src/Entity/Money.php');
    expect(parseMappedClasses(parsers, money, readFileSync(money, 'utf8'))[0]).toMatchObject({
      kind: 'embeddable',
      fields: [{ name: 'amount', type: 'integer' }, { name: 'currency', type: 'string' }],
    });
    const trait = path.join(fixtureRoot, 'src/Entity/TimestampableTrait.php');
    expect(parseMappedClasses(parsers, trait, readFileSync(trait, 'utf8'))[0]).toMatchObject({
      kind: 'trait',
      fields: [{ name: 'createdAt' }, { name: 'updatedAt' }],
    });
    const promoted = parseMappedClasses(
      parsers,
      'X.php',
      '<?php namespace A; use Doctrine\\ORM\\Mapping as ORM; #[ORM\\Entity] class X extends Base { public function __construct(#[ORM\\Column] private string $code) {} }',
    );
    expect(promoted[0]).toMatchObject({ kind: 'entity', parent: 'A\\Base', fields: [{ name: 'code', kind: 'field' }] });
  });

  it('classe sans attribut Doctrine : kind none', async () => {
    const classes = parseMappedClasses(await testParsers(), 'X.php', '<?php class X { private int $a; }');
    expect(classes[0]?.kind).toBe('none');
  });
});

describe('loadEntityIndex (fixture)', () => {
  let index: EntityIndex;
  beforeAll(async () => {
    const parsers = await testParsers();
    const composer = await readComposerInfo(fixtureRoot);
    index = await loadEntityIndex(parsers, composer.psr4, await readDoctrineMappings(fixtureRoot, () => undefined));
  });

  it('entités (ni embeddables ni traits), comme doctrine:mapping:info', () => {
    expect(index.entities()).toEqual(['App\\Entity\\Category', 'App\\Entity\\Product']);
  });

  it('champs effectifs : trait inclus, embarqués dépliés (price.amount), comme doctrine:mapping:describe', () => {
    expect(index.entity('App\\Entity\\Product')!.fields.map((f) => f.name)).toEqual([
      'category',
      'createdAt',
      'description',
      'id',
      'name',
      'price.amount',
      'price.currency',
      'updatedAt',
    ]);
    expect(index.entity('App\\Entity\\Category')!.fields.map((f) => f.name)).toEqual(['id', 'name', 'products']);
    expect(index.field('App\\Entity\\Category', 'products')).toMatchObject({ kind: 'association', target: 'App\\Entity\\Product' });
    expect(index.field('App\\Entity\\Product', 'createdAt')?.location.path).toBe(path.join(fixtureRoot, 'src/Entity/TimestampableTrait.php'));
  });

  it('repository → entité (repositoryClass)', () => {
    expect(index.entityForRepository('App\\Repository\\ProductRepository')).toBe('App\\Entity\\Product');
    expect(index.entityForRepository('App\\Repository\\Nope')).toBeUndefined();
  });

  it('héritage : champs de la superclasse mappée', async () => {
    const root = project({
      'src/Entity/Base.php': '<?php namespace App\\Entity; use Doctrine\\ORM\\Mapping as ORM; #[ORM\\MappedSuperclass] abstract class Base { #[ORM\\Id, ORM\\Column] protected int $id; }',
      'src/Entity/Post.php': '<?php namespace App\\Entity; use Doctrine\\ORM\\Mapping as ORM; #[ORM\\Entity] class Post extends Base { #[ORM\\Column] private string $title; }',
    });
    const idx = await loadEntityIndex(await testParsers(), [{ prefix: 'App\\', dirs: [path.join(root, 'src')] }], [
      { dir: path.join(root, 'src/Entity'), prefix: 'App\\Entity' },
    ]);
    expect(idx.entities()).toEqual(['App\\Entity\\Post']);
    expect(idx.entity('App\\Entity\\Post')!.fields.map((f) => f.name)).toEqual(['id', 'title']);
  });
});
