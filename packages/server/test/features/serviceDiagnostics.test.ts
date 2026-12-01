import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serviceDiagnostics } from '../../src/features/serviceDiagnostics';
import type { ServiceContext } from '../../src/features/serviceReferences';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { parseRemovedIds, readRemovedIds } from '../../src/sources/services/removedIds';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, serverRoot, testParsers } from '../helpers';

const removedPhp = readFileSync(path.join(serverRoot, 'test/data/removed-ids.php'), 'utf8');

describe('services retirés du conteneur (removed-ids.php)', () => {
  it('parseRemovedIds : ID entre apostrophes, échappements PHP', () => {
    const ids = parseRemovedIds("<?php\n\nnamespace ContainerX;\n\nreturn [\n    'App\\\\Service\\\\Greeter' => true,\n    'l\\'id' => true,\n    '.abstract.x' => true,\n];\n");
    expect([...ids]).toEqual(['App\\Service\\Greeter', "l'id", '.abstract.x']);
    const frozen = parseRemovedIds(removedPhp);
    expect(frozen.size).toBe(428);
    expect(frozen.has('App\\Service\\Greeter')).toBe(true);
    expect(frozen.has('Doctrine\\DBAL\\Connection')).toBe(true);
  });

  describe('readRemovedIds : dossier du conteneur désigné par le fichier PHP voisin du XML', () => {
    let tmp: string;
    beforeAll(() => {
      tmp = mkdtempSync(path.join(tmpdir(), 'sf-removed-'));
      mkdirSync(path.join(tmp, 'ContainerAbc'));
      mkdirSync(path.join(tmp, 'ContainerOld'));
      writeFileSync(path.join(tmp, 'App_KernelDevDebugContainer.xml'), '<container/>');
      writeFileSync(
        path.join(tmp, 'App_KernelDevDebugContainer.php'),
        "<?php\n} elseif (!include __DIR__.'/ContainerAbc/App_KernelDevDebugContainer.php') {\n",
      );
      writeFileSync(path.join(tmp, 'ContainerAbc/removed-ids.php'), "<?php return ['a.b' => true];");
      writeFileSync(path.join(tmp, 'ContainerOld/removed-ids.php'), "<?php return ['old' => true];");
    });
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));

    it('lit le conteneur courant ; vide si introuvable', async () => {
      expect([...(await readRemovedIds(path.join(tmp, 'App_KernelDevDebugContainer.xml')))]).toEqual(['a.b']);
      expect((await readRemovedIds(path.join(tmp, 'autre.xml'))).size).toBe(0);
    });
  });
});

describe('diagnostic : service ou paramètre inconnu (YAML)', () => {
  let ctx: ServiceContext;
  let withoutContainer: ServiceContext;
  beforeAll(async () => {
    const parsers = await testParsers();
    const staticData = await loadStaticServices(fixtureRoot);
    const base = { parsers, projectRoot: fixtureRoot, locateClass: async () => undefined };
    ctx = {
      ...base,
      services: ServiceIndex.merge({
        container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
        staticData,
        removedIds: parseRemovedIds(removedPhp),
      }),
    };
    withoutContainer = { ...base, services: ServiceIndex.merge({ staticData }) };
  });

  async function diagnose(text: string, c = ctx, fileName = 'config/packages/x.yaml') {
    return serviceDiagnostics(c, await doc(fileName, text)).map((d) => [d.range.start.line, d.range.start.character, d.code, d.message]);
  }

  it('signale les ID et paramètres absents du conteneur', async () => {
    expect(
      await diagnose(`services:
    App\\Foo:
        arguments: ['@app.mailr', '%app.default_locale%', '%app.nope%']
        alias: nope.service`),
    ).toEqual([
      [2, 22, 'service-not-found', 'Service inconnu : « app.mailr »'],
      [2, 60, 'parameter-not-found', 'Paramètre inconnu : « app.nope »'],
      [3, 15, 'service-not-found', 'Service inconnu : « nope.service »'],
    ]);
  });

  it('connus : XML, config statique, services retirés (inlinés), alias ; ignorés : @?, decorates, %env()%, %%', async () => {
    expect(
      await diagnose(`services:
    App\\Foo:
        arguments:
            - '@app.mailer'
            - '@App\\Service\\Greeter'
            - '@Doctrine\\DBAL\\Connection'
            - '@router'
            - '@?absent.optional'
            - '%kernel.project_dir%/var'
            - '%env(APP_SECRET)%'
            - '100%%'
            - '%.build.param%'
        decorates: absent.decorated`),
    ).toEqual([]);
  });

  it('ni chemin de bundle (@XBundle/…), ni alias: hors d’une section services: (mapping Doctrine)', async () => {
    expect(
      await diagnose(
        "controllers:\n    resource: '@FrameworkBundle/Resources/config/routing/errors.php'\n",
        ctx,
        'config/routes/framework.yaml',
      ),
    ).toEqual([]);
    expect(
      await diagnose(`doctrine:
    orm:
        mappings:
            App:
                type: attribute
                alias: App
when@dev:
    services:
        app.x:
            alias: nope.dev`),
    ).toEqual([[9, 19, 'service-not-found', 'Service inconnu : « nope.dev »']]);
  });

  it('sans XML du conteneur, hors config/ ou hors YAML : rien', async () => {
    expect(await diagnose("a: '@app.mailr'", withoutContainer)).toEqual([]);
    expect(await diagnose("a: '@app.mailr'", ctx, 'docker/x.yaml')).toEqual([]);
    expect(serviceDiagnostics(ctx, await doc('src/X.php', "<?php #[Autowire(service: 'nope')] class A {}"))).toEqual([]);
  });
});
