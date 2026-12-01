import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { formCompletion } from '../../src/features/formCompletion';
import { formDefinition } from '../../src/features/formDefinition';
import type { FormContext } from '../../src/features/formReferences';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { readComposerInfo } from '../../src/sources/composer';
import { FormTypeResolver, formExtensionClasses } from '../../src/sources/forms/formTypes';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, fixtureVendor, serverRoot, testParsers, withCursor } from '../helpers';

/** Options de chaque type selon `debug:form` (npm run fixture:setup). */
const oracle = JSON.parse(readFileSync(path.join(serverRoot, 'test/data/debug-form.json'), 'utf8')) as Record<string, string[]>;

let ctx: FormContext;
let services: ServiceIndex;
beforeAll(async () => {
  const parsers = await testParsers();
  services = ServiceIndex.merge({
    container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
    staticData: await loadStaticServices(fixtureRoot),
  });
  const { psr4 } = await readComposerInfo(fixtureRoot);
  ctx = { parsers, forms: new FormTypeResolver(parsers, psr4, formExtensionClasses(services)), projectRoot: fixtureRoot };
});

describe('FormTypeResolver', () => {
  it('extensions de type : services tagués form.type_extension', () => {
    expect(formExtensionClasses(services)).toEqual(
      expect.arrayContaining(['Symfony\\Component\\Form\\Extension\\Core\\Type\\TransformationFailureExtension']),
    );
  });

  it.skipIf(!fixtureVendor)('oracle : options de chaque type identiques à debug:form (sources vendor)', async () => {
    for (const [type, expected] of Object.entries(oracle)) {
      const options = await ctx.forms.options(type);
      expect(options?.map((o) => o.name), type).toEqual(expected);
    }
  });

  it('types du projet : options propres, parent, et origine de chaque option', async () => {
    const options = (await ctx.forms.options('App\\Form\\PriceType'))!;
    expect(options.map((o) => o.name)).toEqual(oracle['App\\Form\\PriceType']);
    expect(options.find((o) => o.name === 'show_vat')).toMatchObject({
      declaredBy: 'App\\Form\\PriceType',
      location: { path: path.join(fixtureRoot, 'src/Form/PriceType.php'), line: 14 },
    });
    expect(options.find((o) => o.name === 'max_price')?.location?.line).toBe(16);
  });

  it('sans vendor/ : table figée des types natifs', async () => {
    const resolver = new FormTypeResolver(await testParsers(), [], []);
    const text = 'Symfony\\Component\\Form\\Extension\\Core\\Type\\TextType';
    expect((await resolver.options(text))?.map((o) => o.name)).toEqual(oracle[text]);
    expect(await resolver.options('App\\Form\\Unknown')).toBeUndefined();
  });
});

const PROLOGUE = [
  '<?php',
  'namespace App\\Form;',
  'use App\\Entity\\Category;',
  'use Symfony\\Bridge\\Doctrine\\Form\\Type\\EntityType;',
  'use Symfony\\Component\\Form\\Extension\\Core\\Type\\TextType;',
  '',
].join('\n');

async function complete(body: string): Promise<string[] | null> {
  const { text, position } = withCursor(PROLOGUE + body);
  const items = await formCompletion(ctx, await doc('src/Form/X.php', text), position);
  return items ? items.map((i) => i.label as string) : null;
}

describe('complétion des options', () => {
  const textType = oracle['Symfony\\Component\\Form\\Extension\\Core\\Type\\TextType']!;
  const formType = oracle['Symfony\\Component\\Form\\Extension\\Core\\Type\\FormType']!;

  it.each([
    ["$builder->add('name', TextType::class, ['|']);", textType],
    ["$builder->add('name', TextType::class, ['label' => 'x', '|' => true]);", textType],
    ["$builder->add('c', EntityType::class, ['|']);", oracle['Symfony\\Bridge\\Doctrine\\Form\\Type\\EntityType']!],
    ["$builder->add('p', PriceType::class, ['|']);", oracle['App\\Form\\PriceType']!],
    ["$builder->add('x', null, ['|']);", formType],
    ["$builder->add('x', options: ['|'], type: TextType::class);", textType],
    ["$this->createForm(ProductType::class, $p, ['|']);", oracle['App\\Form\\ProductType']!],
    ["$factory->create(TextType::class, null, ['|']);", textType],
    ["$builder->create('n', TextType::class, ['|']);", textType],
    ["$factory->createNamed('n', TextType::class, null, ['|']);", textType],
    ["$this->createFormBuilder($data, ['|']);", formType],
    ["$builder->add('n', '\\\\Symfony\\\\Component\\\\Form\\\\Extension\\\\Core\\\\Type\\\\TextType', ['|']);", textType],
  ])('%s', async (body, expected) => {
    expect(await complete(body)).toEqual(expected);
  });

  it('rien hors contexte', async () => {
    for (const body of [
      "$builder->add('name', TextType::class, ['label' => '|']);",
      "$builder->add('name', TextType::class, ['attr' => ['|']]);",
      "$builder->add('|', TextType::class);",
      "$list->add('x', 'y', ['|']);",
      "$builder->add('x', Unknown::class, ['|']);",
    ]) {
      expect(await complete(body), body).toBeNull();
    }
  });

  it('détail : type qui déclare l’option', async () => {
    const { text, position } = withCursor(`${PROLOGUE}$builder->add('p', PriceType::class, ['|']);`);
    const items = (await formCompletion(ctx, await doc('src/Form/X.php', text), position))!;
    expect(items.find((i) => i.label === 'show_vat')?.detail).toBe('PriceType');
    // Sans vendor/, la table de repli ne dit pas quel type déclare l'option.
    expect(items.find((i) => i.label === 'label')?.detail).toBe(fixtureVendor ? 'FormType' : '');
  });
});

describe('définition', () => {
  it('option → sa déclaration dans configureOptions()', async () => {
    const { text, position } = withCursor(`${PROLOGUE}$builder->add('p', PriceType::class, ['show_v|at' => true]);`);
    const links = (await formDefinition(ctx, await doc('src/Form/X.php', text), position))!;
    expect(links).toHaveLength(1);
    expect(decodeURIComponent(links[0]!.targetUri)).toMatch(/src\/Form\/PriceType\.php$/);
    expect(links[0]!.targetRange.start.line).toBe(14);
  });
});

describe('noms de champs d’après data_class (jalon 10)', () => {
  function formType(buildForm: string, defaults = "$resolver->setDefaults(['data_class' => Product::class]);"): string {
    return [
      '<?php',
      'namespace App\\Form;',
      'use App\\Entity\\Product;',
      'use Symfony\\Component\\Form\\AbstractType;',
      'use Symfony\\Component\\Form\\Extension\\Core\\Type\\TextType;',
      'final class XType extends AbstractType',
      '{',
      '    public function buildForm(FormBuilderInterface $builder, array $options): void',
      '    {',
      `        ${buildForm}`,
      '    }',
      '    public function configureOptions(OptionsResolver $resolver): void',
      '    {',
      `        ${defaults}`,
      '    }',
      '}',
    ].join('\n');
  }

  async function fields(code: string): Promise<string[] | null> {
    const { text, position } = withCursor(code);
    const items = await formCompletion(ctx, await doc('src/Form/XType.php', text), position);
    return items ? items.map((i) => i.label as string) : null;
  }

  it('propriétés de l’entité (traits compris), sans les champs déjà ajoutés', async () => {
    expect(await fields(formType("$builder->add('name')->add('|');"))).toEqual(['category', 'createdAt', 'description', 'id', 'notMapped', 'price', 'updatedAt']);
    expect(await fields(formType("$builder->add('|', TextType::class, ['required' => false]);"))).toContain('name');
  });

  it('DTO : propriétés (toutes visibilités), paramètres promus ; setDefault()', async () => {
    const expected = ['email', 'message', 'newsletter', 'subject'];
    expect(await fields(formType("$builder->add('|');", "$resolver->setDefaults(['data_class' => ContactData::class]);"))).toEqual(expected);
    expect(await fields(formType("$builder->add('|');", "$resolver->setDefault('data_class', ContactData::class);"))).toEqual(expected);
  });

  it('rien sans data_class lisible', async () => {
    expect(await fields(formType("$builder->add('|');", "$resolver->setDefaults(['csrf_protection' => false]);"))).toBeNull();
    expect(await fields(formType("$builder->add('|');", "$resolver->setDefaults(['data_class' => Unknown::class]);"))).toBeNull();
    expect(await fields(formType("$builder->add('x', '|');"))).toBeNull();
  });

  it('définition : champ → propriété', async () => {
    const define = async (code: string) => {
      const { text, position } = withCursor(code);
      return (await formDefinition(ctx, await doc('src/Form/XType.php', text), position))?.map((l) => [
        decodeURIComponent(l.targetUri).replace(/^.*\/src\//, 'src/'),
        l.targetSelectionRange.start.line,
        l.targetSelectionRange.start.character,
      ]);
    };
    const contact = "$resolver->setDefaults(['data_class' => ContactData::class]);";
    expect(await define(formType("$builder->add('subj|ect');", contact))).toEqual([['src/Form/ContactData.php', 7, 18]]);
    expect(await define(formType("$builder->add('news|letter');", contact))).toEqual([['src/Form/ContactData.php', 10, 44]]);
    expect(await define(formType("$builder->add('created|At');"))).toEqual([['src/Entity/TimestampableTrait.php', expect.any(Number), expect.any(Number)]]);
    expect(await define(formType("$builder->add('no|pe');", contact))).toBeUndefined();
  });
});
