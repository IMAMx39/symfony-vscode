import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TemplateIndex, normalizeTemplateName, templateNamespace } from '../../src/index/templateIndex';
import { discoverTemplateRoots } from '../../src/sources/templateRoots';
import { fixtureRoot, fixtureVendor } from '../helpers';

describe('noms logiques', () => {
  it('normalise comme le FilesystemLoader de Twig', () => {
    expect(normalizeTemplateName('home\\index.html.twig')).toBe('home/index.html.twig');
    expect(normalizeTemplateName('home//index.html.twig')).toBe('home/index.html.twig');
    expect(normalizeTemplateName('@Admin//x.twig')).toBe('@Admin/x.twig');
  });

  it('extrait le namespace', () => {
    expect(templateNamespace('base.html.twig')).toBe('');
    expect(templateNamespace('@Admin/x.html.twig')).toBe('Admin');
    expect(templateNamespace('@!Admin/x.html.twig')).toBe('Admin');
    expect(templateNamespace('@Admin')).toBe('Admin');
  });
});

describe('TemplateIndex sur la fixture', () => {
  let index: TemplateIndex;
  beforeAll(async () => {
    index = await TemplateIndex.build((await discoverTemplateRoots(fixtureRoot)).roots);
  });

  it('indexe tous les templates avec leur nom logique', () => {
    // Avec vendor/ s'ajoutent les thèmes de formulaire de twig-bridge et @Doctrine (comme debug:twig).
    const vendorDir = path.join(fixtureRoot, 'vendor') + path.sep;
    const inVendor = (name: string) => index.resolve(name)[0]?.path.startsWith(vendorDir) === true;
    if (fixtureVendor) {
      expect(index.names().filter(inVendor)).toEqual(
        expect.arrayContaining(['form_div_layout.html.twig', 'bootstrap_5_layout.html.twig', '@Doctrine/Collector/db.html.twig']),
      );
    }
    expect(index.names().filter((n) => !inVendor(n))).toEqual([
      'admin/dashboard.html.twig',
      'admin/layout.html.twig',
      'base.html.twig',
      'components/Alert.html.twig',
      'components/Button/Primary.html.twig',
      'components/ProductSearch.html.twig',
      'components/card.html.twig',
      'home/_hero.html.twig',
      'home/about.html.twig',
      'home/assets.html.twig',
      'home/components.html.twig',
      'home/index.html.twig',
      'macros/forms.html.twig',
      'shop/_card.html.twig',
      'shop/show.html.twig',
      '@Admin/dashboard.html.twig',
      '@Admin/layout.html.twig',
    ]);
  });

  it('résout un nom vers le fichier', () => {
    expect(index.resolve('base.html.twig').map((l) => l.path)).toEqual([path.join(fixtureRoot, 'templates/base.html.twig')]);
    expect(index.resolve('@Admin/dashboard.html.twig')[0]?.path).toBe(
      path.join(fixtureRoot, 'templates/admin/dashboard.html.twig'),
    );
    expect(index.resolve('@Admin//dashboard.html.twig')).toHaveLength(1);
    expect(index.resolve('@!Admin/dashboard.html.twig')).toHaveLength(1);
    expect(index.resolve('inexistant.html.twig')).toEqual([]);
  });

  it('connaît les namespaces', () => {
    expect(index.hasNamespace('')).toBe(true);
    expect(index.hasNamespace('Admin')).toBe(true);
    expect(index.hasNamespace('Inconnu')).toBe(false);
  });
});

describe('TemplateIndex : mises à jour incrémentales', () => {
  let tmp: string;
  let index: TemplateIndex;
  beforeEach(async () => {
    tmp = mkdtempSync(path.join(tmpdir(), 'sf-index-'));
    mkdirSync(path.join(tmp, 'templates/bundles/AcmeBundle'), { recursive: true });
    mkdirSync(path.join(tmp, 'vendor/acme/views'), { recursive: true });
    writeFileSync(path.join(tmp, 'templates/a.html.twig'), '');
    writeFileSync(path.join(tmp, 'vendor/acme/views/x.html.twig'), '');
    index = await TemplateIndex.build([
      { dir: path.join(tmp, 'templates/bundles/AcmeBundle'), namespace: 'Acme', origin: 'bundle-override' },
      { dir: path.join(tmp, 'vendor/acme/views'), namespace: 'Acme', origin: 'bundle' },
      { dir: path.join(tmp, 'templates'), namespace: '', origin: 'default' },
    ]);
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('ajoute et retire un fichier', () => {
    const file = path.join(tmp, 'templates/new/b.html.twig');
    expect(index.addFile(file)).toBe(true);
    expect(index.resolve('new/b.html.twig')[0]?.path).toBe(file);
    expect(index.addFile(file)).toBe(false); // déjà présent
    expect(index.removeFile(file)).toBe(true);
    expect(index.has('new/b.html.twig')).toBe(false);
  });

  it('ignore les fichiers hors racines ou non .twig', () => {
    expect(index.addFile(path.join(tmp, 'src/x.html.twig'))).toBe(false);
    expect(index.addFile(path.join(tmp, 'templates/readme.md'))).toBe(false);
  });

  it('une surcharge de bundle passe avant le template du bundle', () => {
    const override = path.join(tmp, 'templates/bundles/AcmeBundle/x.html.twig');
    index.addFile(override);
    expect(index.resolve('@Acme/x.html.twig').map((l) => l.path)).toEqual([
      override,
      path.join(tmp, 'vendor/acme/views/x.html.twig'),
    ]);
    // Le fichier de surcharge est aussi accessible sous le namespace principal.
    expect(index.has('bundles/AcmeBundle/x.html.twig')).toBe(true);
  });

  it('removeDirectory retire tous les templates d’un dossier supprimé', () => {
    index.addFile(path.join(tmp, 'templates/d/1.html.twig'));
    index.addFile(path.join(tmp, 'templates/d/sub/2.html.twig'));
    expect(index.removeDirectory(path.join(tmp, 'templates/d'))).toBe(true);
    expect(index.names().filter((n) => n.startsWith('d/'))).toEqual([]);
  });
});
