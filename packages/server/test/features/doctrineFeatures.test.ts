import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { doctrineCompletion } from '../../src/features/doctrineCompletion';
import { doctrineDefinition } from '../../src/features/doctrineDefinition';
import type { DoctrineContext } from '../../src/features/doctrineReferences';
import { readComposerInfo } from '../../src/sources/composer';
import { readDoctrineMappings } from '../../src/sources/doctrine/doctrineConfig';
import { loadEntityIndex } from '../../src/sources/doctrine/entityLoader';
import { RepositoryResolver } from '../../src/sources/doctrine/repositoryResolver';
import { doc, fixtureRoot, testParsers, withCursor } from '../helpers';

let ctx: DoctrineContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const { psr4 } = await readComposerInfo(fixtureRoot);
  const entities = await loadEntityIndex(parsers, psr4, await readDoctrineMappings(fixtureRoot, () => undefined));
  ctx = { parsers, entities, repositories: new RepositoryResolver(parsers, psr4, entities), projectRoot: fixtureRoot };
});

const PRODUCT_FIELDS = ['category', 'createdAt', 'description', 'id', 'name', 'price.amount', 'price.currency', 'updatedAt'];
const CATEGORY_FIELDS = ['id', 'name', 'products'];

/** Code PHP placé dans une méthode de classe (repository de Product par défaut). */
function inClass(body: string, header = 'class ProductRepository extends ServiceEntityRepository'): string {
  return [
    '<?php',
    'namespace App\\Repository;',
    'use App\\Entity\\Category;',
    'use App\\Entity\\Product;',
    'use Doctrine\\Bundle\\DoctrineBundle\\Repository\\ServiceEntityRepository;',
    'use Doctrine\\ORM\\EntityManagerInterface;',
    `${header}`,
    '{',
    '    public function __construct(private readonly ProductRepository $products, private EntityManagerInterface $em) {}',
    '    public function run(ProductRepository $repository, $unknown)',
    '    {',
    `        ${body}`,
    '    }',
    '}',
  ].join('\n');
}

async function complete(code: string): Promise<string[] | null> {
  const { text, position } = withCursor(code);
  const items = await doctrineCompletion(ctx, await doc('src/Repository/X.php', text), position);
  return items ? items.map((i) => i.label as string) : null;
}

describe('critères findBy / findOneBy / count', () => {
  it.each([
    ["return $this->findBy(['|']);", PRODUCT_FIELDS],
    ["return $this->findOneBy(['name' => 'x', '|' => 1]);", PRODUCT_FIELDS],
    ["return $this->findBy([], ['|' => 'ASC']);", PRODUCT_FIELDS],
    ["return $this->findBy(orderBy: ['|' => 'ASC'], criteria: []);", PRODUCT_FIELDS],
    ["return $this->em->getRepository(Category::class)->findOneBy(['|' => 1]);", CATEGORY_FIELDS],
    ["return $this->products->findBy(['|']);", PRODUCT_FIELDS],
    ["return $repository->count(['|']);", PRODUCT_FIELDS],
    ["$repo = $this->em->getRepository(Category::class);\n        return $repo->findBy(['|']);", CATEGORY_FIELDS],
  ])('%s', async (body, expected) => {
    expect(await complete(inClass(body))).toEqual(expected);
  });

  it('repository sans repositoryClass : entité lue dans parent::__construct()', async () => {
    const code = inClass(
      "parent::__construct($registry, Category::class);\n        return $this->findBy(['|']);",
      'class CategoryRepository extends ServiceEntityRepository',
    );
    expect(await complete(code)).toEqual(CATEGORY_FIELDS);
  });

  it('rien hors contexte', async () => {
    for (const body of [
      "return $this->findBy(['name' => '|']);",
      "return $unknown->findBy(['|']);",
      "return $this->findBy(['category' => ['|']]);",
      "return $this->other(['|']);",
    ]) {
      expect(await complete(inClass(body)), body).toBeNull();
    }
  });

  it('détail : type du champ, entité cible des associations', async () => {
    const { text, position } = withCursor(inClass("return $this->findBy(['|']);"));
    const items = (await doctrineCompletion(ctx, await doc('src/Repository/X.php', text), position))!;
    expect(items.find((i) => i.label === 'name')?.detail).toBe('string');
    expect(items.find((i) => i.label === 'category')?.detail).toBe('ManyToOne → Category');
    expect(items.find((i) => i.label === 'price.amount')?.detail).toBe('integer');
  });
});

describe('DQL du QueryBuilder', () => {
  it.each([
    ["return $this->createQueryBuilder('p')->andWhere('p.|');", PRODUCT_FIELDS],
    ["return $this->createQueryBuilder('p')->where('p.name = :n AND p.|');", PRODUCT_FIELDS],
    ["return $this->createQueryBuilder('p')->innerJoin('p.category', 'c')->andWhere('c.|');", CATEGORY_FIELDS],
    ["return $this->createQueryBuilder('p')->orderBy('p.price.|', 'ASC');", ['amount', 'currency']],
    ["return $this->createQueryBuilder('p')->select('p.na|');", PRODUCT_FIELDS],
    ["return $this->createQueryBuilder('p')->where($qb->expr()->eq('p.|', ':v'));", PRODUCT_FIELDS],
    [
      "$qb = $this->em->createQueryBuilder()->select('x')->from(Category::class, 'x');\n        $qb->leftJoin('x.products', 'pr')->where('pr.|');",
      PRODUCT_FIELDS,
    ],
    ["return $repository->createQueryBuilder('r')->andWhere('r.|');", PRODUCT_FIELDS],
  ])('%s', async (body, expected) => {
    expect(await complete(inClass(body))).toEqual(expected);
  });

  it('remplace seulement le segment en cours', async () => {
    const { text, position } = withCursor(inClass("return $this->createQueryBuilder('p')->select('p.na|me');"));
    const items = (await doctrineCompletion(ctx, await doc('src/Repository/X.php', text), position))!;
    const edit = items.find((i) => i.label === 'name')!.textEdit as { range: { start: { character: number }; end: { character: number } } };
    expect(edit.range.end.character - edit.range.start.character).toBe(4);
  });

  it('rien hors contexte', async () => {
    for (const body of [
      "return $this->createQueryBuilder('p')->andWhere('z.|');",
      "return $this->render('p.|');",
      "return $this->createQueryBuilder('p')->setParameter('p.|', 1);",
    ]) {
      expect(await complete(inClass(body)), body).toBeNull();
    }
  });
});

describe('définition', () => {
  async function define(code: string) {
    const { text, position } = withCursor(code);
    return doctrineDefinition(ctx, await doc('src/Repository/X.php', text), position);
  }
  const product = path.join(fixtureRoot, 'src/Entity/Product.php');

  it('clé de critère → propriété', async () => {
    const links = (await define(inClass("return $this->findBy(['na|me' => 'x']);")))!;
    expect(links.map((l) => [decodeURIComponent(l.targetUri).endsWith('src/Entity/Product.php'), l.targetRange.start.line])).toEqual([[true, 19]]);
  });

  it('champ DQL (association, trait, embarqué)', async () => {
    expect((await define(inClass("return $this->createQueryBuilder('p')->andWhere('p.cate|gory = :c');")))![0]!.targetRange.start.line).toBe(29);
    const created = (await define(inClass("return $this->createQueryBuilder('p')->orderBy('p.created|At');")))![0]!;
    expect(decodeURIComponent(created.targetUri)).toMatch(/TimestampableTrait\.php$/);
    expect((await define(inClass("return $this->createQueryBuilder('p')->orderBy('p.price.am|ount');")))![0]!.targetUri).toMatch(/Money\.php$/);
    expect(product).toBeTruthy();
  });

  it('champ inconnu : rien', async () => {
    expect(await define(inClass("return $this->findBy(['no|pe' => 1]);"))).toBeNull();
  });
});

describe('DQL de createQuery() (jalon 10)', () => {
  const ENTITIES = ['App\\Entity\\Category', 'App\\Entity\\Product'];

  it.each([
    ["return $this->em->createQuery('SELECT p FROM App\\Entity\\Product p WHERE p.|');", PRODUCT_FIELDS],
    ["return $this->em->createQuery('SELECT p, c FROM App\\Entity\\Product p JOIN p.category c WHERE c.|');", CATEGORY_FIELDS],
    ["return $this->em->createQuery('SELECT c FROM App\\Entity\\Category AS c ORDER BY c.|');", CATEGORY_FIELDS],
    ["return $this->em->createQuery(\"SELECT p FROM App\\Entity\\Product p WHERE p.price.|\");", ['amount', 'currency']],
    ["return $this->em->createQuery('SELECT p FROM '.Product::class.' p WHERE p.|');", PRODUCT_FIELDS],
    ["return $this->getEntityManager()->createQuery('UPDATE App\\Entity\\Product p SET p.|');", PRODUCT_FIELDS],
    ["return $this->em->createQuery('DELETE FROM App\\Entity\\Category c WHERE c.|');", CATEGORY_FIELDS],
    ["$query->setDQL('SELECT p FROM App\\Entity\\Product p WHERE p.|');", PRODUCT_FIELDS],
  ])('champs : %s', async (body, expected) => {
    expect(await complete(inClass(body))).toEqual(expected);
  });

  it.each([
    "return $this->em->createQuery('SELECT p FROM |');",
    "return $this->em->createQuery('SELECT p FROM App\\Entity\\Pro|');",
    "return $this->em->createQuery('SELECT p FROM App\\Entity\\Product p JOIN | x WITH x.id = p.id');",
    "return $this->em->createQuery('UPDATE |');",
    "return $this->em->createQuery('DELETE FROM |');",
  ])('entités : %s', async (body) => {
    expect(await complete(inClass(body))).toEqual(ENTITIES);
  });

  it('entité : remplace le nom déjà tapé ; échappe les \\ dans une chaîne "…"', async () => {
    const single = withCursor(inClass("return $this->em->createQuery('SELECT p FROM App\\Entity\\Pro|');"));
    const item = (await doctrineCompletion(ctx, await doc('src/Repository/X.php', single.text), single.position))!.find((i) => i.label === 'App\\Entity\\Product')!;
    expect(item.textEdit).toMatchObject({ newText: 'App\\Entity\\Product', range: { end: { character: single.position.character } } });
    const double = withCursor(inClass('return $this->em->createQuery("SELECT p FROM |");'));
    const escaped = (await doctrineCompletion(ctx, await doc('src/Repository/X.php', double.text), double.position))!.find((i) => i.label === 'App\\Entity\\Product')!;
    expect(escaped.textEdit).toMatchObject({ newText: 'App\\\\Entity\\\\Product' });
  });

  it('rien hors contexte', async () => {
    for (const body of [
      "return $this->em->createQuery('SELECT p FROM App\\Entity\\Product p WHERE z.|');",
      "return $this->em->createQuery('SELECT p FROM App\\Entity\\Product p WHERE p.name = :|');",
      "return $this->render('SELECT p FROM |');",
    ]) {
      expect(await complete(inClass(body)), body).toBeNull();
    }
  });

  it('définition : champ et entité', async () => {
    const define = async (body: string) => {
      const { text, position } = withCursor(inClass(body));
      return (await doctrineDefinition(ctx, await doc('src/Repository/X.php', text), position))?.map((l) => [
        decodeURIComponent(l.targetUri).replace(/^.*\/src\//, 'src/'),
        l.targetRange.start.line,
      ]);
    };
    expect(await define("return $this->em->createQuery('SELECT p FROM App\\Entity\\Product p WHERE p.na|me = 1');")).toEqual([['src/Entity/Product.php', 19]]);
    expect(await define("return $this->em->createQuery('SELECT p FROM App\\Entity\\Pro|duct p');")).toEqual([['src/Entity/Product.php', 9]]);
    expect(await define("return $this->em->createQuery('SELECT p FROM App\\Entity\\Nope|x p');")).toBeUndefined();
  });
});
