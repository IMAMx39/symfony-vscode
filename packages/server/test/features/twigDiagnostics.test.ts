// Jalon 17 : diagnostic « filtre, fonction ou test Twig inconnu » (index Twig complet seulement).

import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { twigCallableDiagnostics } from '../../src/features/twigDiagnostics';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { TwigCallableIndex } from '../../src/index/twigCallableIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { declarationsUncertain, extensionParent } from '../../src/sources/twig/twigSources';
import { builtinCallables } from '../../src/sources/twig/twigSources';
import { doc, fixtureRoot, fixtureVendor, serverRoot, testParsers } from '../helpers';

/** Index du cœur (table embarquée) plus les callables du projet de la fixture. */
const callables = TwigCallableIndex.build([
  builtinCallables(),
  [
    { kind: 'filter', name: 'price' },
    { kind: 'function', name: 'greeting' },
    { kind: 'test', name: 'on_sale' },
    { kind: 'function', name: '*_path' },
  ],
]);

async function messages(text: string, complete = true) {
  const d = await doc('templates/x.html.twig', text);
  return twigCallableDiagnostics({ callables, complete }, d).map((x) => {
    const line = text.split('\n')[x.range.start.line]!;
    return [x.code, line.slice(x.range.start.character, x.range.end.character), x.message];
  });
}

describe('filtres, fonctions et tests Twig inconnus', () => {
  it('signale les noms absents de l’index, pas ceux du cœur ni du projet', async () => {
    const text = [
      "{{ title|upper|pricee }}",
      "{{ greeting('a') ~ greting('b') }}",
      '{% if product is on_sale %}{% endif %}',
      '{% if product is not on_sal %}{% endif %}',
      '{% if a is same as(b) or a is defined %}{% endif %}',
      "{% apply lower %}X{% endapply %}",
      "{% for i in range(1, 3) %}{{ parent() }}{{ block('x') }}{% endfor %}",
    ].join('\n');
    expect(await messages(text)).toEqual([
      ['twig-unknown-filter', 'pricee', 'Filtre Twig inconnu : « pricee »'],
      ['twig-unknown-function', 'greting', 'Fonction Twig inconnue : « greting »'],
      ['twig-unknown-test', 'on_sal', 'Test Twig inconnu : « on_sal »'],
    ]);
  });

  it('macros importées, noms à motif (`*_path`) et index incomplet : rien', async () => {
    const text = [
      "{% from 'macros.html.twig' import input, label as lbl %}",
      "{% import 'forms.html.twig' as forms %}{{ forms.input('x') }}",
      "{{ input('a') }}{{ lbl('b') }}{{ label('c') }}",
      "{{ product_path() }}",
    ].join('\n');
    expect(await messages(text)).toEqual([['twig-unknown-function', 'label', 'Fonction Twig inconnue : « label »']]);
    expect(await messages('{{ x|nope }}', false)).toEqual([]);
  });

  it('code incomplet (en cours de frappe) : pas de diagnostic dans les nœuds ERROR', async () => {
    expect(await messages('{{ x|upp')).toEqual([]);
  });
});

describe('complétude de l’index Twig', () => {
  it('déclarations incertaines (nom dynamique) et classe parente à lire', async () => {
    const ok = "<?php class A extends AbstractExtension { function getFilters(): array { return [new TwigFilter('a', 'f')]; } }";
    expect(declarationsUncertain(ok, 1)).toBe(false);
    expect(declarationsUncertain("<?php class A extends AbstractExtension { function getFilters(): array { return [new TwigFilter($n, 'f')]; } }", 0)).toBe(true);
    expect(declarationsUncertain("<?php class A { #[AsTwigFilter('a')] function a() {} }", 1)).toBe(false);
    const parsers = await testParsers();
    expect(extensionParent(parsers, '<?php use Twig\\Extension\\AbstractExtension; class A extends AbstractExtension {}')).toBeUndefined();
    expect(extensionParent(parsers, '<?php namespace App\\Twig; use Twig\\Extension\\ProfilerExtension as Base; class A extends Base {}')).toBe('Twig\\Extension\\ProfilerExtension');
    expect(extensionParent(parsers, '<?php namespace App\\Twig; class A extends BaseExtension {}')).toBe('App\\Twig\\BaseExtension');
  });

  it('ProjectState : incomplet sans conteneur ; complet avec conteneur et vendor/', async () => {
    const parsers = await testParsers();
    const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
    await project.rebuildTwig(parsers);
    expect(project.twigComplete).toBe(false);
    project.services = ServiceIndex.merge({
      container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
      staticData: await loadStaticServices(fixtureRoot),
    });
    await project.rebuildTwig(parsers);
    expect(project.twigComplete).toBe(fixtureVendor);
  });

  it.skipIf(!fixtureVendor)('aucun faux positif dans les templates de la fixture', async () => {
    const parsers = await testParsers();
    const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
    project.services = ServiceIndex.merge({
      container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
      staticData: await loadStaticServices(fixtureRoot),
    });
    await project.rebuildTemplates();
    await project.rebuildTwig(parsers);
    const found: string[] = [];
    for (const name of project.templates.names()) {
      const file = project.templates.resolve(name)[0]!.path;
      if (!file.startsWith(path.join(fixtureRoot, 'templates'))) continue;
      const { readFile } = await import('node:fs/promises');
      const d = await doc(path.relative(fixtureRoot, file), await readFile(file, 'utf8'));
      for (const x of twigCallableDiagnostics({ callables: project.callables, complete: project.twigComplete }, d)) found.push(`${name}: ${x.message}`);
    }
    expect(found).toEqual([]);
  });
});
