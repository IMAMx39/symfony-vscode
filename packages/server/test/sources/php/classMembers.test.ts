import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readComposerInfo } from '../../../src/sources/composer';
import { type ClassMember, ClassMemberReader, STATIC_TYPE } from '../../../src/sources/php/classMembers';
import { fixtureRoot, fixtureVendor, testParsers } from '../../helpers';

let reader: ClassMemberReader;
beforeAll(async () => {
  reader = new ClassMemberReader(await testParsers(), (await readComposerInfo(fixtureRoot)).psr4);
});

const find = (members: ClassMember[] | undefined, kind: ClassMember['kind'], name: string) => members?.find((m) => m.kind === kind && m.name === name);

describe('membres d’une classe lue par PSR-4', () => {
  it('propriétés (visibilité, type), méthodes (type de retour, paramètres), trait utilisé', async () => {
    const members = await reader.members('App\\Entity\\Product');
    expect(find(members, 'property', 'name')).toMatchObject({ visibility: 'private', type: { classes: [] }, typeText: 'string' });
    expect(find(members, 'method', 'getCategory')).toMatchObject({
      visibility: 'public',
      type: { classes: ['App\\Entity\\Category'] },
      typeText: '?Category',
      parameters: '',
      declaredBy: 'App\\Entity\\Product',
    });
    expect(find(members, 'method', 'getPrice')?.type).toEqual({ classes: ['App\\Entity\\Money'] });
    expect(find(members, 'method', 'getCreatedAt')).toMatchObject({ declaredBy: 'App\\Entity\\TimestampableTrait', type: { classes: ['DateTimeImmutable'] } });
    expect(find(members, 'property', 'createdAt')?.declaredBy).toBe('App\\Entity\\TimestampableTrait');
    const location = find(members, 'method', 'getCategory')!.location;
    expect(path.relative(fixtureRoot, location.path).split(path.sep).join('/')).toBe('src/Entity/Product.php');
    expect(location.line).toBe(58);
  });

  it('docblock plus précis que le type déclaré (Collection<int, Product>)', async () => {
    const members = await reader.members('App\\Entity\\Category');
    const products = { classes: ['Doctrine\\Common\\Collections\\Collection'], element: { classes: ['App\\Entity\\Product'] } };
    expect(find(members, 'method', 'getProducts')).toMatchObject({ type: products, typeText: 'Collection<int, Product>' });
    expect(find(members, 'property', 'products')?.type).toEqual(products);
  });

  it('paramètres promus, méthodes avec paramètres', async () => {
    const members = await reader.members('App\\Controller\\ShopController');
    expect(find(members, 'property', 'em')).toMatchObject({ visibility: 'private', type: { classes: ['Doctrine\\ORM\\EntityManagerInterface'] } });
    expect(find(members, 'method', 'show')?.parameters).toBe('Product $product, ProductRepository $products');
    const repository = await reader.members('App\\Repository\\ProductRepository');
    expect(find(repository, 'method', 'findCheapest')?.type).toEqual({ classes: [], element: { classes: ['App\\Entity\\Product'] } });
  });

  it('classe introuvable : undefined', async () => {
    expect(await reader.members('App\\Nope')).toBeUndefined();
  });

  it.skipIf(!fixtureVendor)('vendor/ : interfaces, classes parentes, `static`, paramètres @template ignorés', async () => {
    const collection = await reader.members('Doctrine\\Common\\Collections\\ArrayCollection');
    expect(find(collection, 'method', 'isEmpty')).toBeDefined();
    expect(find(collection, 'method', 'first')).toBeDefined();
    // `first()` renvoie T|false : T est un paramètre de type, pas une classe.
    expect(find(collection, 'method', 'first')?.type?.classes).toEqual([]);
    expect(find(collection, 'method', 'filter')?.type?.classes).toContain(STATIC_TYPE);
    const app = await reader.members('Symfony\\Bridge\\Twig\\AppVariable');
    expect(find(app, 'method', 'getUser')?.type?.classes).toEqual(['Symfony\\Component\\Security\\Core\\User\\UserInterface']);
  });

  it('fichier modifié : la classe est relue', async () => {
    const before = await reader.members('App\\Entity\\Money');
    reader.fileChanged(path.join(fixtureRoot, 'src/Entity/Money.php'));
    const after = await reader.members('App\\Entity\\Money');
    expect(after).not.toBe(before);
    expect(after).toEqual(before);
  });
});
