import { beforeAll, describe, expect, it } from 'vitest';
import { doctrineDiagnostics } from '../../src/features/doctrineDiagnostics';
import type { DoctrineContext } from '../../src/features/doctrineReferences';
import { readComposerInfo } from '../../src/sources/composer';
import { readDoctrineMappings } from '../../src/sources/doctrine/doctrineConfig';
import { loadEntityIndex } from '../../src/sources/doctrine/entityLoader';
import { RepositoryResolver } from '../../src/sources/doctrine/repositoryResolver';
import { doc, fixtureRoot, testParsers } from '../helpers';

let ctx: DoctrineContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const { psr4 } = await readComposerInfo(fixtureRoot);
  const entities = await loadEntityIndex(parsers, psr4, await readDoctrineMappings(fixtureRoot, () => undefined));
  ctx = { parsers, entities, repositories: new RepositoryResolver(parsers, psr4, entities), projectRoot: fixtureRoot };
});

/** Corps placé à la ligne 11 d'une méthode du repository de Product. */
function inRepository(...body: string[]): string {
  return [
    '<?php',
    'namespace App\\Repository;',
    'use App\\Entity\\Category;',
    'use App\\Entity\\Product;',
    'use Doctrine\\Bundle\\DoctrineBundle\\Repository\\ServiceEntityRepository;',
    'use Doctrine\\ORM\\EntityManagerInterface;',
    'class ProductRepository extends ServiceEntityRepository',
    '{',
    '    public function __construct(private EntityManagerInterface $em) {}',
    '    public function run($unknown)',
    '    {',
    ...body.map((l) => `        ${l}`),
    '    }',
    '}',
  ].join('\n');
}

async function diagnose(code: string) {
  return (await doctrineDiagnostics(ctx, await doc('src/Repository/X.php', code))).map((d) => [
    d.range.start.line,
    d.range.start.character,
    d.message,
  ]);
}

describe('diagnostic : champ Doctrine inconnu', () => {
  it('critères et tri de findBy / findOneBy / count', async () => {
    expect(
      await diagnose(
        inRepository(
          "$this->findBy(['nme' => 'x', 'name' => 'y'], ['prix' => 'ASC']);",
          "$this->em->getRepository(Category::class)->findOneBy(['label' => 1]);",
          "$this->count(['price.amount' => 3, 'category' => null]);",
        ),
      ),
    ).toEqual([
      [11, 24, 'Champ inconnu pour l’entité Product : « nme »'],
      [11, 55, 'Champ inconnu pour l’entité Product : « prix »'],
      [12, 63, 'Champ inconnu pour l’entité Category : « label »'],
    ]);
  });

  it('DQL du QueryBuilder : alias de createQueryBuilder, from et des jointures', async () => {
    expect(
      await diagnose(
        inRepository(
          "$qb = $this->createQueryBuilder('p')",
          "    ->join('p.category', 'c')",
          "    ->andWhere('p.nme LIKE :q AND c.name = :n')",
          "    ->orderBy('p.price.amont', 'DESC')",
          "    ->addOrderBy('c.label');",
          "$this->em->createQueryBuilder()->select('x')->from(Category::class, 'x')->where('x.titre = 1');",
        ),
      ),
    ).toEqual([
      [13, 26, 'Champ inconnu pour l’entité Product : « nme »'],
      [14, 25, 'Champ inconnu pour l’entité Product : « price.amont »'],
      [15, 28, 'Champ inconnu pour l’entité Category : « label »'],
      [16, 91, 'Champ inconnu pour l’entité Category : « titre »'],
    ]);
  });

  it('rien : champs valides, entité inconnue, alias inconnu, paramètre, chaîne dynamique, parcours d’association, embarqué', async () => {
    expect(
      await diagnose(
        inRepository(
          "$unknown->findBy(['nope' => 1]);",
          "$qb = $this->createQueryBuilder('p')",
          "    ->andWhere('p.name = :p.x AND z.nope = 1')",
          '    ->andWhere("p.$field = 1")',
          "    ->andWhere('p.category.name = 1')",
          "    ->andWhere('p.price IS NOT NULL')",
          "    ->andWhere(\"p.description LIKE 'a.b%'\")",
          "    ->select('COUNT(p.id)');",
        ),
      ),
    ).toEqual([]);
  });
});

describe('diagnostic : champ Doctrine inconnu dans createQuery() (jalon 10)', () => {
  it('alias déclarés dans le DQL (FROM, JOIN), entité en toutes lettres ou ::class', async () => {
    const code = inRepository(
      "return $this->em->createQuery('SELECT p, c FROM App\\Entity\\Product p JOIN p.category c WHERE p.nom = 1 AND c.label = 2 AND p.price.amount > 0');",
      "return $this->em->createQuery('SELECT p FROM '.Product::class.' p ORDER BY p.prix');",
    );
    expect((await diagnose(code)).map((d) => [d[0], d[2]])).toEqual([
      [11, 'Champ inconnu pour l’entité Product : « nom »'],
      [11, 'Champ inconnu pour l’entité Category : « label »'],
      [12, 'Champ inconnu pour l’entité Product : « prix »'],
    ]);
  });
});
