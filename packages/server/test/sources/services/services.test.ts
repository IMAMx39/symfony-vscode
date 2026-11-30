import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../src/project/settings';
import { findContainerXml, readContainerXml } from '../../../src/sources/services/containerXml';
import { loadStaticServices } from '../../../src/sources/services/staticServices';
import { fixtureRoot, serverRoot } from '../../helpers';

const frozenXml = path.join(serverRoot, 'test/data/container.xml');

function write(root: string, rel: string, content: string): string {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

describe('readContainerXml (lecture en streaming)', () => {
  it('lit services, alias, tags et paramètres', async () => {
    const dump = await readContainerXml(frozenXml);
    expect(dump.services.get('app.mailer')).toMatchObject({ id: 'app.mailer', alias: 'App\\Service\\Mailer', public: true });
    expect(dump.services.get('App\\Controller\\BlogController')).toMatchObject({
      class: 'App\\Controller\\BlogController',
      public: true,
      abstract: false,
      source: 'container',
    });
    expect(dump.services.get('App\\Controller\\BlogController')?.tags).toContain('controller.service_arguments');
    expect(dump.services.get('router')?.alias).toBe('router.default');
    expect(dump.parameters.get('app.default_locale')?.value).toBe('fr');
    expect(dump.parameters.get('kernel.project_dir')?.value).toBe('/app');
  });

  it('paramètres de type collection', async () => {
    const bundles = (await readContainerXml(frozenXml)).parameters.get('kernel.bundles')?.value;
    expect(bundles).toMatchObject({ FrameworkBundle: 'Symfony\\Bundle\\FrameworkBundle\\FrameworkBundle' });
  });

  it('ignore les services inlinés (imbriqués dans des arguments)', async () => {
    const dump = await readContainerXml(frozenXml);
    for (const def of dump.services.values()) expect(def.id).not.toBe('');
  });

  it('fichier invalide : erreur explicite', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'sf-xml-'));
    try {
      const file = write(tmp, 'c.xml', '<container><services><service id="a"');
      await expect(readContainerXml(file)).rejects.toThrow(/c\.xml/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('findContainerXml', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'sf-findxml-'));
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('détecte var/cache/dev/*DebugContainer.xml', async () => {
    const xml = write(tmp, 'var/cache/dev/App_KernelDevDebugContainer.xml', '<container/>');
    expect(await findContainerXml(tmp, DEFAULT_SETTINGS)).toBe(xml);
  });

  it('respecte symfony.containerXmlPath (relatif au projet)', async () => {
    const xml = write(tmp, 'custom/c.xml', '<container/>');
    expect(await findContainerXml(tmp, { ...DEFAULT_SETTINGS, containerXmlPath: 'custom/c.xml' })).toBe(xml);
  });

  it('undefined si le cache est absent', async () => {
    expect(await findContainerXml(tmp, DEFAULT_SETTINGS)).toBeUndefined();
  });

  it.skipIf(!existsSync(path.join(fixtureRoot, 'var/cache/dev')))('fixture (après fixture:setup)', async () => {
    expect(await findContainerXml(fixtureRoot, DEFAULT_SETTINGS)).toMatch(/App_KernelDevDebugContainer\.xml$/);
  });
});

describe('loadStaticServices (sans cache)', () => {
  it('fixture : services du prototype App\\, alias, paramètres avec leur déclaration', async () => {
    const data = await loadStaticServices(fixtureRoot);
    const ids = [...data.services.keys()];
    expect(ids).toEqual(
      expect.arrayContaining([
        'App\\Service\\Mailer',
        'App\\Service\\Greeter',
        'App\\Service\\Newsletter',
        'App\\Controller\\BlogController',
        'app.mailer',
      ]),
    );
    expect(ids).not.toContain('App\\Kernel'); // exclu
    expect(data.services.get('App\\Service\\Mailer')).toMatchObject({ class: 'App\\Service\\Mailer', source: 'resource' });
    expect(data.services.get('app.mailer')).toMatchObject({
      alias: 'App\\Service\\Mailer',
      public: true,
      source: 'yaml',
      declaration: { path: path.join(fixtureRoot, 'config/services.yaml'), line: 16, character: 4 },
    });
    expect(data.parameters.get('app.default_locale')).toMatchObject({
      value: 'fr',
      declaration: { path: path.join(fixtureRoot, 'config/services.yaml'), line: 1, character: 4 },
    });
    // Paramètres du noyau, connus sans cache.
    expect(data.parameters.get('kernel.project_dir')?.value).toBe(fixtureRoot);
    expect(data.parameters.get('kernel.environment')?.value).toBe('dev');
  });

  describe('projet temporaire', () => {
    let tmp: string;
    beforeEach(() => {
      tmp = mkdtempSync(path.join(tmpdir(), 'sf-services-'));
      write(tmp, 'src/Foo/A.php', '<?php');
      write(tmp, 'src/Foo/B.php', '<?php');
      write(tmp, 'src/Entity/E.php', '<?php');
      write(tmp, 'src/Kernel.php', '<?php');
    });
    afterEach(() => rmSync(tmp, { recursive: true, force: true }));

    it('exclusions avec accolades, alias « @ », imports, when@dev, services_dev.yaml, config/packages', async () => {
      write(
        tmp,
        'config/services.yaml',
        `imports:
    - { resource: extra/more.yaml }
parameters:
    a.param: [1, 2]
services:
    _defaults: { autowire: true }
    App\\:
        resource: '../src/'
        exclude: '../src/{Entity,Kernel.php}'
    my.alias: '@App\\Foo\\A'
    my.service:
        class: App\\Foo\\B
    Some\\Vendor\\Thing: ~
when@dev:
    services:
        dev.only: { class: App\\Foo\\A }
when@prod:
    services:
        prod.only: { class: App\\Foo\\A }
`,
      );
      write(tmp, 'config/extra/more.yaml', 'parameters:\n    imported.param: yes\n');
      write(tmp, 'config/services_dev.yaml', 'parameters:\n    dev.param: 1\n');
      write(tmp, 'config/packages/app.yaml', 'parameters:\n    pkg.param: "x"\nwhen@dev:\n    parameters:\n        pkg.dev: true\n');
      const data = await loadStaticServices(tmp);
      expect([...data.services.keys()].sort()).toEqual([
        'App\\Foo\\A',
        'App\\Foo\\B',
        'Some\\Vendor\\Thing',
        'dev.only',
        'my.alias',
        'my.service',
      ]);
      expect(data.services.get('my.alias')?.alias).toBe('App\\Foo\\A');
      expect(data.services.get('my.service')?.class).toBe('App\\Foo\\B');
      expect(data.services.get('Some\\Vendor\\Thing')?.class).toBe('Some\\Vendor\\Thing');
      for (const p of ['a.param', 'imported.param', 'dev.param', 'pkg.param', 'pkg.dev']) {
        expect(data.parameters.has(p), p).toBe(true);
      }
      expect(data.parameters.get('a.param')?.value).toEqual([1, 2]);
    });

    it('YAML invalide : ignoré sans lever', async () => {
      write(tmp, 'config/services.yaml', 'services: [ : :');
      const data = await loadStaticServices(tmp);
      expect(data.services.size).toBe(0);
    });
  });
});
