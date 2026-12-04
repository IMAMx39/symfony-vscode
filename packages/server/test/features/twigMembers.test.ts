import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CompletionItem, LocationLink, MarkupContent } from 'vscode-languageserver';
import { twigCompletion } from '../../src/features/twigCompletion';
import type { TwigContext } from '../../src/features/twigContext';
import { twigDefinition } from '../../src/features/twigDefinition';
import { twigHover } from '../../src/features/twigMembers';
import { resolveValue } from '../../src/features/twigTypes';
import { extractUsages, loadUsageIndex } from '../../src/features/usages';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { uriToPath } from '../../src/project/uri';
import { readComposerInfo } from '../../src/sources/composer';
import { readDoctrineMappings } from '../../src/sources/doctrine/doctrineConfig';
import { loadEntityIndex } from '../../src/sources/doctrine/entityLoader';
import { RepositoryResolver } from '../../src/sources/doctrine/repositoryResolver';
import { ClassMemberReader } from '../../src/sources/php/classMembers';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, fixtureVendor, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: TwigContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
  project.services = ServiceIndex.merge({
    container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
    staticData: await loadStaticServices(fixtureRoot),
  });
  await project.rebuildTemplates();
  await project.rebuildTwig(parsers);
  const { psr4 } = await readComposerInfo(fixtureRoot);
  const entities = await loadEntityIndex(parsers, psr4, await readDoctrineMappings(fixtureRoot, () => undefined));
  ctx = {
    parsers,
    projectRoot: fixtureRoot,
    templates: project.templates,
    usages: (await loadUsageIndex(parsers, fixtureRoot)).index,
    callables: project.callables,
    components: project.components,
    globals: project.twigGlobals,
    readText: (file) => readFile(file, 'utf8'),
    types: { members: new ClassMemberReader(parsers, psr4), entities, repositories: new RepositoryResolver(parsers, psr4, entities) },
  };
});

const SHOW = 'templates/shop/show.html.twig';

/** Texte du template de la fixture, avec `insert` (marqueur de curseur `‸`) avant `{% endblock %}`. */
function showWith(insert: string, file = SHOW): { text: string; offset: number } {
  const original = readFileSync(path.join(fixtureRoot, file), 'utf8');
  const marker = file === SHOW ? '{% endblock %}' : '</div>';
  const text = original.replace(marker, `${insert}${marker}`);
  return { text: text.replace('‸', ''), offset: text.indexOf('‸') };
}

async function at(insert: string, file = SHOW) {
  const { text, offset } = showWith(insert, file);
  const before = text.slice(0, offset).split('\n');
  return { document: await doc(file, text), position: { line: before.length - 1, character: before.at(-1)!.length } };
}

async function complete(insert: string, file = SHOW): Promise<CompletionItem[] | null> {
  const { document, position } = await at(insert, file);
  return twigCompletion(ctx, document, position);
}

const labels = async (insert: string, file = SHOW) => (await complete(insert, file))?.map((i) => i.label).sort() ?? null;

const PRODUCT = ['available', 'category', 'createdAt', 'description', 'hasDescription', 'id', 'name', 'price'];
const CATEGORY = ['name', 'products'];

describe('complétion des propriétés après `.`', () => {
  it('variable transmise par render() (paramètre typé) : getters, is/has, trait', async () => {
    expect(await labels('{{ product.‸ }}')).toEqual(PRODUCT);
    const item = (await complete('{{ product.‸ }}'))!.find((i) => i.label === 'category')!;
    expect(item).toMatchObject({ detail: '?Category', labelDetails: { description: 'Product' } });
    expect(item.textEdit).toMatchObject({ newText: 'category' });
  });

  it('préfixe en cours de frappe remplacé', async () => {
    const items = (await complete('{{ product.cat‸ }}'))!;
    const item = items.find((i) => i.label === 'category')!;
    const { text } = showWith('{{ product.cat‸ }}');
    const line = text.split('\n')[item.textEdit && 'range' in item.textEdit ? item.textEdit.range.start.line : 0]!;
    expect(line.slice((item.textEdit as { range: { start: { character: number } } }).range.start.character)).toMatch(/^cat }}/);
  });

  it('chaînes de propriétés : type de retour des getters, embarqué', async () => {
    expect(await labels('{{ product.category.‸ }}')).toEqual(CATEGORY);
    expect(await labels('{{ product.getCategory().‸ }}')).toEqual(CATEGORY);
    expect(await labels('{{ product.price.‸ }}')).toEqual(['amount', 'currency']);
  });

  it('types déduits dans le contrôleur : repository, getRepository(), new, @return X[], ?X', async () => {
    expect(await labels('{% for p in related %}{{ p.‸ }}{% endfor %}')).toEqual(PRODUCT);
    expect(await labels('{{ related|first.‸ }}')).toEqual(PRODUCT);
    expect(await labels('{{ cheapest|last.‸ }}')).toEqual(PRODUCT);
    expect(await labels('{{ category.‸ }}')).toEqual(CATEGORY);
    expect(await labels('{{ price.‸ }}')).toEqual(['amount', 'currency']);
    expect(await labels('{{ named.‸ }}')).toEqual(PRODUCT);
  });

  it('variables du template : {% set %}, {% for %}, loop', async () => {
    expect(await labels('{{ cat.‸ }}')).toEqual(CATEGORY);
    expect(await labels('{% for item in related %}{{ item.‸ }}')).toEqual(PRODUCT);
    expect(await labels('{% set first = related|first %}{{ first.category.‸ }}')).toEqual(CATEGORY);
    expect(await labels('{% for p in product.category.products %}{{ p.‸ }}{% endfor %}')).toEqual(PRODUCT);
    expect(await labels('{% for item in related %}{{ loop.‸ }}{% endfor %}')).toEqual(
      ['first', 'index', 'index0', 'last', 'length', 'parent', 'revindex', 'revindex0'],
    );
  });

  it('include … with {…} : variable typée dans le template inclus', async () => {
    expect(await labels('{{ card.‸ }}', 'templates/shop/_card.html.twig')).toEqual(CATEGORY);
  });

  it('composant : this (propriétés publiques, méthodes)', async () => {
    expect(await labels('{{ this.‸ }}', 'templates/components/Alert.html.twig')).toEqual(['iconClass', 'message', 'type']);
  });

  it('type inconnu : rien', async () => {
    expect(await complete('{{ unknown.‸ }}')).toBeNull();
    expect(await complete('{{ product.name.‸ }}')).toBeNull();
    expect(await complete('{{ path("x").‸ }}')).toBeNull();
  });

  it.skipIf(!fixtureVendor)('classes de vendor/ : Collection, app', async () => {
    const products = (await labels('{{ product.category.products.‸ }}'))!;
    expect(products).toEqual(expect.arrayContaining(['empty', 'first', 'values', 'toArray']));
    expect(await labels('{{ app.‸ }}')).toEqual(expect.arrayContaining(['request', 'session', 'user', 'environment']));
  });
});

function where(links: LocationLink[] | null): string[] | null {
  return (
    links?.map((l) => {
      const rel = path.relative(fixtureRoot, uriToPath(l.targetUri)).split(path.sep).join('/');
      return `${rel}:${l.targetSelectionRange.start.line}`;
    }) ?? null
  );
}

describe('survol et définition', () => {
  it('survol d’une propriété : méthode appelée, type, classe', async () => {
    const { document, position } = await at('{{ product.cat‸egory.name }}');
    const hover = await twigHover(ctx, document, position);
    const value = (hover!.contents as MarkupContent).value;
    expect(value).toContain('public function getCategory(): ?Category');
    expect(value).toContain('App\\Entity\\Product');
    expect(hover!.range!.end.character - hover!.range!.start.character).toBe('category'.length);
  });

  it('survol d’une variable typée', async () => {
    const { document, position } = await at('{{ prod‸uct.name }}');
    const value = ((await twigHover(ctx, document, position))!.contents as MarkupContent).value;
    expect(value).toContain('product');
    expect(value).toContain('App\\Entity\\Product');
  });

  it('définition : méthode ou propriété de la classe', async () => {
    const def = async (insert: string, file = SHOW) => {
      const { document, position } = await at(insert, file);
      return where(await twigDefinition(ctx, document, position));
    };
    expect(await def('{{ product.cat‸egory }}')).toEqual(['src/Entity/Product.php:58']);
    expect(await def('{{ product.price.amo‸unt }}')).toEqual(['src/Entity/Money.php:16']);
    expect(await def('{{ this.mess‸age }}', 'templates/components/Alert.html.twig')).toEqual(['src/Twig/Components/Alert.php:10']);
  });
});

describe('types des valeurs transmises (contrôleur)', () => {
  async function passed(body: string): Promise<Record<string, string[] | undefined>> {
    const code = [
      '<?php',
      'namespace App\\Controller;',
      'use App\\Entity\\Category;',
      'use App\\Entity\\Product;',
      'use App\\Repository\\ProductRepository;',
      'class XController',
      '{',
      '    public function __construct(private ProductRepository $repository) {}',
      '    /** @param Product[] $items */',
      '    public function run(array $items, ?Category $maybe, $untyped)',
      '    {',
      `        ${body}`,
      "        return $this->render('x.html.twig', ['a' => $a]);",
      '    }',
      '}',
    ].join('\n');
    const usages = extractUsages(ctx.parsers, await doc('src/Controller/XController.php', code));
    const variables = usages.find((u) => u.kind === 'template')?.variables ?? [];
    const result: Record<string, string[] | undefined> = {};
    for (const v of variables) {
      const type = v.type ? await resolveValue(ctx, v.type) : undefined;
      result[v.name] = type ? [...type.classes, ...(type.element ? type.element.classes.map((c) => `${c}[]`) : [])] : undefined;
    }
    return result;
  }

  it.each([
    ['$a = new Product();', ['App\\Entity\\Product']],
    ['$a = $this->repository->find(1);', ['App\\Entity\\Product']],
    ['$a = $this->repository->findOneBy([]);', ['App\\Entity\\Product']],
    ['$a = $this->repository->findAll();', ['App\\Entity\\Product[]']],
    ['$a = $this->repository->findByName("x");', ['App\\Entity\\Product[]']],
    ['$a = $this->repository->findCheapest("x");', ['App\\Entity\\Product[]']],
    ['foreach ($items as $a) {}', ['App\\Entity\\Product']],
    ['foreach ($items as $k => $a) {}', ['App\\Entity\\Product']],
    ['$a = $maybe;', ['App\\Entity\\Category']],
    ['$a = $maybe?->getProducts();', ['Doctrine\\Common\\Collections\\Collection', 'App\\Entity\\Product[]']],
    ['$a = $untyped ?? new Category();', ['App\\Entity\\Category']],
    ['$b = new Product(); $a = $b->getCategory();', ['App\\Entity\\Category']],
    ['/** @var Product $a */ $a = $untyped;', ['App\\Entity\\Product']],
    ['$a = $items[0];', ['App\\Entity\\Product']],
    ['$a = $untyped;', undefined],
  ])('%s', async (body, expected) => {
    expect((await passed(body)).a).toEqual(expected);
  });
});
