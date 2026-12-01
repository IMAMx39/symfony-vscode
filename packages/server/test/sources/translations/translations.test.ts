import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ParameterValue } from '../../../src/index/serviceIndex';
import {
  parseCatalogueFileName,
  parseXliffCatalogue,
  parseYamlCatalogue,
  readCatalogueFile,
} from '../../../src/sources/translations/catalogues';
import { readTranslationConfig } from '../../../src/sources/translations/translationConfig';
import { discoverTranslationDirs, loadCatalogueFiles } from '../../../src/sources/translations/translationFiles';
import { fixtureRoot, fixtureVendor } from '../../helpers';

const fixtureParams = (name: string): ParameterValue | undefined => (name === 'app.default_locale' ? 'fr' : undefined);

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-trans-'));
  tmpDirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

describe('parseCatalogueFileName', () => {
  it('domaine.locale.format', () => {
    expect(parseCatalogueFileName('messages.fr.yaml')).toEqual({ domain: 'messages', locale: 'fr', format: 'yaml' });
    expect(parseCatalogueFileName('validators.pt_BR.xlf')).toEqual({ domain: 'validators', locale: 'pt_BR', format: 'xliff' });
    expect(parseCatalogueFileName('admin.en.xliff')).toEqual({ domain: 'admin', locale: 'en', format: 'xliff' });
    expect(parseCatalogueFileName('app.de.yml')).toEqual({ domain: 'app', locale: 'de', format: 'yaml' });
    expect(parseCatalogueFileName('app.de.json')).toEqual({ domain: 'app', locale: 'de', format: 'json' });
  });

  it('le domaine peut contenir des points ; le suffixe ICU est retiré', () => {
    expect(parseCatalogueFileName('a.b.fr.yaml')).toEqual({ domain: 'a.b', locale: 'fr', format: 'yaml' });
    expect(parseCatalogueFileName('messages+intl-icu.fr.yaml')).toEqual({ domain: 'messages', locale: 'fr', format: 'yaml' });
  });

  it('ignore les autres fichiers et les formats non pris en charge', () => {
    expect(parseCatalogueFileName('README.md')).toBeUndefined();
    expect(parseCatalogueFileName('messages.yaml')).toBeUndefined();
    expect(parseCatalogueFileName('messages.fr.php')).toBeUndefined();
    expect(parseCatalogueFileName('.fr.yaml')).toBeUndefined();
  });
});

describe('parseYamlCatalogue', () => {
  it('aplatit les clés imbriquées avec des points (ArrayLoader::flatten), positions des clés', () => {
    const text = "a:\n  b: x\n  c:\n    d: 1\ne.f: ~\n'Hello %name%': 'Salut %name%'\nlist: [x, y]\n";
    expect(parseYamlCatalogue(text)).toEqual([
      { key: 'a.b', value: 'x', line: 1, character: 2 },
      { key: 'a.c.d', value: '1', line: 3, character: 4 },
      { key: 'e.f', value: '', line: 4, character: 0 },
      { key: 'Hello %name%', value: 'Salut %name%', line: 5, character: 0 },
      { key: 'list.0', value: 'x', line: 6, character: 7 },
      { key: 'list.1', value: 'y', line: 6, character: 10 },
    ]);
  });

  it('fichier vide ou invalide : aucune entrée, sans lever', () => {
    expect(parseYamlCatalogue('')).toEqual([]);
    expect(parseYamlCatalogue('a: [unterminated')).toEqual([]);
    expect(parseYamlCatalogue('- just\n- a list\n')).toEqual([]);
  });
});

describe('parseXliffCatalogue', () => {
  it('XLIFF 1.2 : resname, sinon <source> ; valeur = <target>, sinon <source>', () => {
    const text = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2" version="1.2">',
      '  <file source-language="en" datatype="plaintext" original="file.ext">',
      '    <body>',
      '      <trans-unit id="1" resname="a.b"><source>A B</source><target>Valeur</target></trans-unit>',
      '      <trans-unit id="2">',
      '        <source>c.d</source>',
      '        <target><![CDATA[<b>gras</b>]]></target>',
      '      </trans-unit>',
      '      <trans-unit id="3"><source>source only</source></trans-unit>',
      '      <trans-unit id="4" resname=""><source>empty.resname</source><target>x</target></trans-unit>',
      '      <trans-unit id="5"><target>no source</target></trans-unit>',
      '      <trans-unit id="6" resname="todo"><source>todo</source><target state="needs-translation">todo</target></trans-unit>',
      '    </body>',
      '  </file>',
      '</xliff>',
    ].join('\n');
    expect(parseXliffCatalogue(text)).toEqual([
      { key: 'a.b', value: 'Valeur', line: 4, character: 6 },
      { key: 'c.d', value: '<b>gras</b>', line: 5, character: 6 },
      { key: 'source only', value: 'source only', line: 9, character: 6 },
      { key: 'empty.resname', value: 'x', line: 10, character: 6 },
    ]);
  });

  it('XLIFF 2.0 : attribut name du <unit>, sinon <source> du segment', () => {
    const text = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="fr">',
      '  <file id="f">',
      '    <unit id="u1" name="x.y">',
      '      <segment><source>X Y</source><target>Ix Igrec</target></segment>',
      '    </unit>',
      '    <unit id="u2"><segment><source>z</source></segment></unit>',
      '  </file>',
      '</xliff>',
    ].join('\n');
    expect(parseXliffCatalogue(text)).toEqual([
      { key: 'x.y', value: 'Ix Igrec', line: 3, character: 4 },
      { key: 'z', value: 'z', line: 6, character: 4 },
    ]);
  });

  it('XML invalide : aucune entrée, sans lever', () => {
    expect(parseXliffCatalogue('<xliff><file><trans-unit')).toEqual([]);
    expect(parseXliffCatalogue('pas du xml')).toEqual([]);
  });
});

describe('readCatalogueFile (fixture)', () => {
  it('lit un catalogue YAML ICU, avec domaine et locale tirés du nom', async () => {
    const file = path.join(fixtureRoot, 'translations/messages+intl-icu.fr.yaml');
    const cat = await readCatalogueFile(file);
    expect(cat).toMatchObject({ path: file, domain: 'messages', locale: 'fr', format: 'yaml' });
    expect(cat?.entries.map((e) => e.key)).toEqual(['cart.items']);
  });

  it('fichier absent : undefined', async () => {
    expect(await readCatalogueFile(path.join(fixtureRoot, 'translations/nope.fr.yaml'))).toBeUndefined();
  });
});

describe('readTranslationConfig', () => {
  it('fixture : locale par défaut résolue via le paramètre, fallbacks, default_path', async () => {
    const config = await readTranslationConfig(fixtureRoot, fixtureParams);
    expect(config).toEqual({
      defaultLocale: 'fr',
      fallbacks: ['en'],
      defaultPath: path.join(fixtureRoot, 'translations'),
      paths: [],
    });
  });

  it('paramètre inconnu : locale par défaut non déterminée', async () => {
    const config = await readTranslationConfig(fixtureRoot, () => undefined);
    expect(config.defaultLocale).toBeUndefined();
  });

  it('%kernel.project_dir% vaut toujours la racine locale (et non celle du conteneur Docker)', async () => {
    const config = await readTranslationConfig(fixtureRoot, (n) => (n === 'kernel.project_dir' ? '/app' : 'fr'));
    expect(config.defaultPath).toBe(path.join(fixtureRoot, 'translations'));
  });

  it('valeurs par défaut sans configuration', async () => {
    const root = project({ 'composer.json': '{}' });
    expect(await readTranslationConfig(root, () => undefined)).toEqual({
      defaultLocale: undefined,
      fallbacks: [],
      defaultPath: path.join(root, 'translations'),
      paths: [],
    });
  });

  it('fusionne config/packages, packages/<env> et when@<env> (listes cumulées) ; paths relatifs au projet', async () => {
    const root = project({
      'config/packages/framework.yaml': 'framework:\n  default_locale: de\n',
      'config/packages/translation.yaml': [
        'framework:',
        '  translator:',
        '    default_path: i18n',
        '    paths: ["%kernel.project_dir%/extra", other]',
        '    fallbacks: [en]',
        'when@dev:',
        '  framework:',
        '    translator:',
        '      fallbacks: [es]',
        'when@prod:',
        '  framework:',
        '    default_locale: it',
      ].join('\n'),
      'config/packages/dev/translation.yaml': 'framework:\n  default_locale: nl\n',
    });
    expect(await readTranslationConfig(root, () => undefined)).toEqual({
      defaultLocale: 'nl',
      fallbacks: ['en', 'es'],
      defaultPath: path.join(root, 'i18n'),
      paths: [path.join(root, 'extra'), path.join(root, 'other')],
    });
  });
});

describe('discoverTranslationDirs / loadCatalogueFiles', () => {
  it('fixture : catalogues de translations/ (récursif), dans l’ordre des noms', async () => {
    const config = await readTranslationConfig(fixtureRoot, fixtureParams);
    const dirs = await discoverTranslationDirs(fixtureRoot, config);
    // Avec vendor/ : catalogues de symfony/form et symfony/security-core (composants), limités à fr et en.
    const formDir = path.join(fixtureRoot, 'vendor/symfony/form/Resources/translations');
    const securityDir = path.join(fixtureRoot, 'vendor/symfony/security-core/Resources/translations');
    expect(dirs).toEqual([
      ...(fixtureVendor
        ? [
            { dir: formDir, origin: 'component' },
            { dir: securityDir, origin: 'component' },
          ]
        : []),
      { dir: path.join(fixtureRoot, 'translations'), origin: 'default' },
    ]);

    const files = await loadCatalogueFiles(dirs, { defaultLocale: 'fr', fallbacks: ['en'] });
    const rel = (f: { path: string; domain: string; locale: string }) =>
      `${path.relative(fixtureRoot, f.path).replaceAll('\\', '/')} ${f.domain} ${f.locale}`;
    if (fixtureVendor) {
      expect(files.filter((f) => f.path.startsWith(formDir)).map(rel)).toEqual([
        'vendor/symfony/form/Resources/translations/validators.en.xlf validators en',
        'vendor/symfony/form/Resources/translations/validators.fr.xlf validators fr',
      ]);
    }
    expect(files.filter((f) => !f.path.startsWith(formDir) && !f.path.startsWith(securityDir)).map(rel)).toEqual([
      'translations/admin.en.yaml admin en',
      'translations/admin.fr.xlf admin fr',
      'translations/emails/emails.fr.yaml emails fr',
      'translations/messages+intl-icu.fr.yaml messages fr',
      'translations/messages.en.xlf messages en',
      'translations/messages.fr.yaml messages fr',
    ]);
  });

  it('ordre Symfony : composants, bundles, translator.paths, puis default_path ; vendor limité aux locales utiles', async () => {
    const root = project({
      'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'Acme\\DemoBundle\\': 'lib/demo/' } } }),
      'config/bundles.php': "<?php return [Acme\\DemoBundle\\AcmeDemoBundle::class => ['all' => true]];",
      'lib/demo/AcmeDemoBundle.php': '<?php',
      'lib/demo/Resources/translations/acme.fr.yaml': 'a: A',
      'lib/demo/Resources/translations/acme.en.yaml': 'a: A',
      'lib/demo/Resources/translations/acme.de.yaml': 'a: A',
      'vendor/composer/installed.json': JSON.stringify({ packages: [{ name: 'symfony/validator' }] }),
      'vendor/symfony/validator/Resources/translations/validators.fr.xlf': '<xliff/>',
      'vendor/symfony/validator/Resources/translations/validators.ja.xlf': '<xliff/>',
      'extra/extra.de.yaml': 'b: B',
      'translations/messages.de.yaml': 'c: C',
    });
    const config = {
      defaultLocale: 'fr',
      fallbacks: ['en'],
      defaultPath: path.join(root, 'translations'),
      paths: [path.join(root, 'extra'), path.join(root, 'missing')],
    };
    const dirs = await discoverTranslationDirs(root, config);
    expect(dirs).toEqual([
      { dir: path.join(root, 'vendor/symfony/validator/Resources/translations'), origin: 'component' },
      { dir: path.join(root, 'lib/demo/Resources/translations'), origin: 'bundle' },
      { dir: path.join(root, 'extra'), origin: 'path' },
      { dir: path.join(root, 'translations'), origin: 'default' },
    ]);

    const files = await loadCatalogueFiles(dirs, { defaultLocale: 'fr', fallbacks: ['en'] });
    expect(files.map((f) => path.relative(root, f.path).replaceAll('\\', '/'))).toEqual([
      'vendor/symfony/validator/Resources/translations/validators.fr.xlf',
      'lib/demo/Resources/translations/acme.en.yaml',
      'lib/demo/Resources/translations/acme.fr.yaml',
      'extra/extra.de.yaml',
      'translations/messages.de.yaml',
    ]);
  });
});
