import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { assetMapperEnabled, listAssets, listStimulusControllers, stimulusControllerName, uxControllerNames } from '../../src/sources/assets/assets';
import { EnvIndex, loadEnvVariables, parseEnvFile } from '../../src/sources/env/envFiles';
import { EventIndex, builtinEvents, containerEventData, parseEventConstants } from '../../src/sources/events/events';
import { RoleIndex, parseVoterAttributes, readSecurityRoles, roleLiterals } from '../../src/sources/security/roles';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { fixtureRoot, fixtureVendor, serverRoot, testParsers } from '../helpers';

const fixtureFile = (rel: string) => path.join(fixtureRoot, rel);

describe('variables d’environnement', () => {
  it('parseEnvFile : KEY=valeur, export, guillemets, commentaires, positions', () => {
    const vars = parseEnvFile('/app/.env', '# commentaire\nA=1\n\nexport B="deux # pas un commentaire"\nC=\'x\' # fin\n  D=4\nnot valid\nE=\n');
    expect(vars.map((v) => [v.name, v.value, v.location.line, v.location.character])).toEqual([
      ['A', '1', 1, 0],
      ['B', 'deux # pas un commentaire', 3, 7],
      ['C', 'x', 4, 0],
      ['D', '4', 5, 2],
      ['E', '', 7, 0],
    ]);
  });

  it('loadEnvVariables : .env, .env.local, .env.<env> ; dernier fichier chargé = valeur effective', async () => {
    const vars = await loadEnvVariables(fixtureRoot);
    const index = EnvIndex.build(vars, ['env(DEFAULT_ONLY)']);
    expect(index.names()).toEqual(expect.arrayContaining(['APP_ENV', 'APP_SECRET', 'DATABASE_URL', 'MAILER_DSN', 'SHOP_CURRENCY', 'SHOP_NAME', 'FEATURE_FLAGS', 'DEFAULT_ONLY']));
    expect(index.get('SHOP_NAME')?.declarations.map((d) => [path.basename(d.location.path), d.value])).toEqual([['.env', 'Boutique de démo']]);
    expect(index.get('MAILER_DSN')?.declarations[0]?.location.path).toBe(fixtureFile('.env.dev'));
    expect(index.get('DEFAULT_ONLY')).toEqual({ name: 'DEFAULT_ONLY', declarations: [], parameterDefault: true });
  });
});

describe('rôles', () => {
  it('security.yaml : role_hierarchy (clés et valeurs) et access_control', async () => {
    const decls = await readSecurityRoles(fixtureRoot);
    const index = RoleIndex.build(decls);
    expect(index.get('ROLE_ADMIN')).toMatchObject({ kind: 'hierarchy', inherits: ['ROLE_EDITOR', 'ROLE_AUDITOR'] });
    expect(index.get('ROLE_ADMIN')?.location).toEqual({ path: fixtureFile('config/packages/security.yaml'), line: 15, character: 8 });
    expect(index.get('ROLE_AUDITOR')).toMatchObject({ kind: 'inherited' });
    expect(index.get('IS_AUTHENTICATED_FULLY')).toMatchObject({ kind: 'special' });
    expect(index.names()).toEqual(
      expect.arrayContaining(['ROLE_USER', 'ROLE_EDITOR', 'ROLE_ADMIN', 'ROLE_SUPER_ADMIN', 'ROLE_ALLOWED_TO_SWITCH', 'PUBLIC_ACCESS', 'IS_AUTHENTICATED']),
    );
  });

  it('voters (constantes chaîne) et rôles écrits dans le code', async () => {
    const parsers = await testParsers();
    const file = fixtureFile('src/Security/Voter/PostVoter.php');
    expect(parseVoterAttributes(parsers, file, readFileSync(file, 'utf8')).map((d) => [d.name, d.kind, d.voter, d.location?.line])).toEqual([
      ['POST_EDIT', 'voter', 'App\\Security\\Voter\\PostVoter', 10],
      ['POST_PUBLISH', 'voter', 'App\\Security\\Voter\\PostVoter', 11],
    ]);
    expect(roleLiterals('/app/x.php', "if ($this->isGranted('ROLE_REPORTER') || \"ROLE_X\" ) 'NOT_A_ROLE';").map((d) => d.name)).toEqual(['ROLE_REPORTER', 'ROLE_X']);
  });
});

describe('assets', () => {
  it('fichiers de public/ et chemins logiques de l’AssetMapper', async () => {
    // Actif même sans vendor/ : requis dans composer.json (et configuré).
    expect(await assetMapperEnabled(fixtureRoot, new Set())).toBe(true);
    expect(await assetMapperEnabled(path.join(fixtureRoot, 'src'), new Set())).toBe(false);
    const assets = await listAssets(fixtureRoot, true);
    const byPath = Object.fromEntries(assets.map((a) => [a.path, path.relative(fixtureRoot, a.file).split(path.sep).join('/')]));
    expect(byPath).toMatchObject({
      'images/logo.svg': 'assets/images/logo.svg',
      'styles/app.css': 'assets/styles/app.css',
      'app.js': 'assets/app.js',
      'images/banner.svg': 'public/images/banner.svg',
      'robots.txt': 'public/robots.txt',
    });
    expect(byPath['index.php']).toBeUndefined();
    // Sans AssetMapper : public/ seulement.
    expect((await listAssets(fixtureRoot, false)).map((a) => a.path)).not.toContain('styles/app.css');
  });

  it('contrôleurs Stimulus : noms comme StimulusBundle, controllers.json', async () => {
    expect(stimulusControllerName('hello_controller.js')).toBe('hello');
    expect(stimulusControllerName('admin/user_list_controller.ts')).toBe('admin--user-list');
    expect(stimulusControllerName('foo-bar-controller.js')).toBe('foo-bar');
    expect(stimulusControllerName('utils.js')).toBeUndefined();
    expect(
      uxControllerNames({
        controllers: {
          '@symfony/ux-chartjs': { chart: { enabled: true } },
          '@symfony/ux-dropzone': { dropzone: { enabled: false } },
          '@acme/ux_thing': { my_widget: { enabled: true, name: 'acme/widget' } },
        },
      }),
    ).toEqual([
      { name: 'symfony--ux-chartjs--chart', package: '@symfony/ux-chartjs' },
      { name: 'acme--widget', package: '@acme/ux_thing' },
    ]);
    const controllers = await listStimulusControllers(fixtureRoot);
    expect(controllers.map((c) => [c.name, c.file && path.relative(fixtureRoot, c.file).split(path.sep).join('/')])).toEqual([
      ['admin--user-list', 'assets/controllers/admin/user_list_controller.js'],
      ['hello', 'assets/controllers/hello_controller.js'],
    ]);
  });
});

describe('événements', () => {
  it('conteneur : écouteurs de event_dispatcher et alias de classes', async () => {
    const data = await readContainerXml(path.join(serverRoot, 'test/data/container.xml'));
    const services = ServiceIndex.merge({ container: data, staticData: await loadStaticServices(fixtureRoot) });
    const fromContainer = containerEventData(services);
    const request = fromContainer.listeners.filter((l) => l.event === 'kernel.request').map((l) => l.service);
    expect(request).toContain('App\\EventSubscriber\\LocaleSubscriber');
    expect(fromContainer.listeners).toContainEqual({ event: 'kernel.exception', service: 'App\\EventListener\\ExceptionListener', method: 'onException', priority: 10 });
    expect(fromContainer.aliases.get('kernel.request')).toBe('Symfony\\Component\\HttpKernel\\Event\\RequestEvent');
  });

  it('constantes des classes *Events (avec la classe d’événement de @Event)', async () => {
    const parsers = await testParsers();
    const file = fixtureFile('src/Event/ShopEvents.php');
    expect(parseEventConstants(parsers, file, readFileSync(file, 'utf8'))).toEqual([
      {
        name: 'shop.order_placed',
        constant: 'App\\Event\\ShopEvents::ORDER_PLACED',
        eventClass: 'App\\Event\\OrderPlacedEvent',
        location: { path: file, line: 11, character: 17 },
      },
    ]);
  });

  it('table embarquée (sans vendor/) et index fusionné', async () => {
    const builtin = builtinEvents();
    expect(builtin.find((e) => e.name === 'kernel.request')).toMatchObject({
      constant: 'Symfony\\Component\\HttpKernel\\KernelEvents::REQUEST',
      eventClass: 'Symfony\\Component\\HttpKernel\\Event\\RequestEvent',
    });
    expect(builtin.map((e) => e.name)).toEqual(expect.arrayContaining(['console.command', 'form.pre_submit', 'security.interactive_login']));
    const index = EventIndex.build({ constants: builtin, listeners: [{ event: 'shop.x', service: 'a', method: 'b', priority: 0 }], aliases: new Map() });
    expect(index.get('shop.x')?.listeners).toHaveLength(1);
    expect(index.names().indexOf('kernel.request')).toBeGreaterThanOrEqual(0);
  });

  it.skipIf(!fixtureVendor)('vendor/ : les constantes de KernelEvents ont un emplacement', async () => {
    const { readVendorEventConstants } = await import('../../src/sources/events/events');
    const { readComposerInfo } = await import('../../src/sources/composer');
    const constants = await readVendorEventConstants(await testParsers(), (await readComposerInfo(fixtureRoot)).psr4);
    const request = constants.find((c) => c.name === 'kernel.request');
    expect(request?.location?.path).toBe(fixtureFile('vendor/symfony/http-kernel/KernelEvents.php'));
  });
});
