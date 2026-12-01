// Jalon 10 : variables d'environnement, rôles, assets / Stimulus et événements.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CompletionItem, LocationLink } from 'vscode-languageserver';
import { assetCompletion, assetDefinition } from '../../src/features/assets';
import { envCompletion, envDefinition } from '../../src/features/envVariables';
import { eventCompletion, eventDefinition } from '../../src/features/events';
import { roleCompletion, roleDefinition } from '../../src/features/securityRoles';
import type { SymfonyContext } from '../../src/features/symfonyContext';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { uriToPath } from '../../src/project/uri';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, fixtureVendor, serverRoot, testParsers, withCursor } from '../helpers';

let ctx: SymfonyContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
  project.services = ServiceIndex.merge({
    container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')),
    staticData: await loadStaticServices(fixtureRoot),
  });
  await project.rebuildContexts(parsers);
  ctx = project.symfonyContext(parsers);
});

type Provider<T> = (ctx: SymfonyContext, d: Awaited<ReturnType<typeof doc>>, p: { line: number; character: number }) => Promise<T | null>;

/** Marqueur de curseur `|`, ou `‸` quand le texte contient un vrai `|` (filtres Twig, regex YAML). */
function cursor(textWithCursor: string) {
  if (!textWithCursor.includes('‸')) return withCursor(textWithCursor);
  const { position } = withCursor(textWithCursor.replaceAll('|', '¦').replace('‸', '|'));
  return { text: textWithCursor.replace('‸', ''), position };
}

async function items(provide: Provider<CompletionItem[]>, fileName: string, textWithCursor: string): Promise<CompletionItem[] | null> {
  const { text, position } = cursor(textWithCursor);
  return provide(ctx, await doc(fileName, text), position);
}

async function labels(provide: Provider<CompletionItem[]>, fileName: string, textWithCursor: string): Promise<string[] | null> {
  return (await items(provide, fileName, textWithCursor))?.map((i) => i.label) ?? null;
}

function where(links: LocationLink[] | null): string[] | null {
  return (
    links?.map((l) => {
      const rel = path.relative(fixtureRoot, uriToPath(l.targetUri)).split(path.sep).join('/');
      return `${rel}:${l.targetSelectionRange.start.line}:${l.targetSelectionRange.start.character}`;
    }) ?? null
  );
}

async function define(provide: Provider<LocationLink[]>, fileName: string, textWithCursor: string): Promise<string[] | null> {
  const { text, position } = cursor(textWithCursor);
  return where(await provide(ctx, await doc(fileName, text), position));
}

/** `fichier:ligne:colonne` de la première occurrence de `needle` dans un fichier de la fixture. */
function locate(rel: string, needle: string, offset = 0): string {
  const lines = readFileSync(path.join(fixtureRoot, rel), 'utf8').split(/\r?\n/);
  const line = lines.findIndex((l) => l.includes(needle));
  if (line < 0) throw new Error(`${needle} absent de ${rel}`);
  return `${rel}:${line}:${lines[line]!.indexOf(needle) + offset}`;
}

const PHP = (body: string) => `<?php\nnamespace App\\Controller;\n\nclass X\n{\n    ${body}\n}\n`;

describe('%env(…)%', () => {
  const yaml = 'config/packages/x.yaml';

  it('YAML : variables des fichiers .env, puis processeurs', async () => {
    const found = (await items(envCompletion, yaml, "framework:\n    secret: '%env(|)%'"))!;
    const names = found.map((i) => i.label);
    expect(names.slice(0, 3)).toEqual(['APP_ENV', 'APP_SECRET', 'DATABASE_URL']);
    expect(names).toEqual(expect.arrayContaining(['MAILER_DSN', 'SHOP_CURRENCY', 'SHOP_NAME', 'FEATURE_FLAGS', 'resolve:', 'int:', 'default:']));
    expect(names.indexOf('SHOP_NAME')).toBeLessThan(names.indexOf('resolve:'));
    const shop = found.find((i) => i.label === 'SHOP_NAME')!;
    expect(shop.detail).toBe('Boutique de démo');
    expect(shop.textEdit).toMatchObject({ newText: 'SHOP_NAME' });
  });

  it('après des processeurs, chaîne non fermée, PHP', async () => {
    const afterProcessor = (await items(envCompletion, yaml, "x:\n    y: '%env(resolve:DATA|BASE)%'"))!;
    expect(afterProcessor.map((i) => i.label)).toContain('DATABASE_URL');
    expect(afterProcessor[0]!.textEdit).toMatchObject({ range: { start: { line: 1, character: 21 }, end: { line: 1, character: 29 }} });
    expect(await labels(envCompletion, yaml, "x:\n    y: '%env(SHOP_|")).toEqual(expect.arrayContaining(['SHOP_NAME', 'SHOP_CURRENCY']));
    for (const body of ["#[Autowire('%env(|)%')] private string $a;", "public function f() { return $_ENV['|']; }", "public function f() { return $_SERVER['|']; }"]) {
      expect(await labels(envCompletion, 'src/Controller/X.php', PHP(body)), body).toContain('SHOP_NAME');
    }
    expect(await labels(envCompletion, 'config/services.php', "<?php\nreturn static function ($c) { $c->parameters()->set('x', env('|')); };")).toContain('APP_SECRET');
  });

  it('rien hors de %env(…)%', async () => {
    expect(await items(envCompletion, yaml, "x:\n    y: '%kernel.|%'")).toBeNull();
    expect(await items(envCompletion, yaml, "x:\n    y: 'env(|)'")).toBeNull();
    expect(await items(envCompletion, 'src/Controller/X.php', PHP("public function f() { return 'SHOP_|'; }"))).toBeNull();
  });

  it('définition : déclarations dans les fichiers .env', async () => {
    expect(await define(envDefinition, yaml, "x:\n    y: '%env(int:SHOP_NA|ME)%'")).toEqual([locate('.env', 'SHOP_NAME=')]);
    expect(await define(envDefinition, 'src/Controller/X.php', PHP("public function f() { return $_ENV['MAILER|_DSN']; }"))).toEqual([locate('.env.dev', 'MAILER_DSN=')]);
    expect(await define(envDefinition, yaml, "x:\n    y: '%env(UNKN|OWN)%'")).toBeNull();
  });
});

describe('rôles', () => {
  const twig = 'templates/x.html.twig';

  it('Twig : is_granted(), chaîne non fermée', async () => {
    const found = (await items(roleCompletion, twig, "{% if is_granted('|') %}{% endif %}"))!;
    const names = found.map((i) => i.label);
    expect(names).toEqual(expect.arrayContaining(['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_USER', 'ROLE_SUPER_ADMIN', 'POST_EDIT', 'IS_AUTHENTICATED_FULLY', 'PUBLIC_ACCESS']));
    expect(names.indexOf('ROLE_ADMIN')).toBeLessThan(names.indexOf('IS_AUTHENTICATED_FULLY'));
    expect(found.find((i) => i.label === 'ROLE_ADMIN')?.detail).toBe('→ ROLE_EDITOR, ROLE_AUDITOR');
    expect(found.find((i) => i.label === 'POST_EDIT')?.detail).toBe('voter PostVoter');
    expect(await labels(roleCompletion, twig, "{{ is_granted('ROLE_|")).toContain('ROLE_ADMIN');
    expect(await labels(roleCompletion, twig, "{{ is_granted_for_user(user, '|') }}")).toContain('ROLE_ADMIN');
  });

  it('PHP : #[IsGranted], isGranted(), denyAccessUnlessGranted()', async () => {
    for (const body of [
      "#[IsGranted('|')] public function a() {}",
      "#[IsGranted(attribute: '|')] public function a() {}",
      "public function a() { $this->denyAccessUnlessGranted('|'); }",
      "public function a() { return $this->security->isGranted('|'); }",
      "public function a() { $this->denyAccessUnlessGranted('ROLE_|",
    ]) {
      expect(await labels(roleCompletion, 'src/Controller/X.php', PHP(body)), body).toContain('ROLE_ADMIN');
    }
  });

  it('YAML de security : roles: et role_hierarchy', async () => {
    const yaml = 'config/packages/security.yaml';
    expect(await labels(roleCompletion, yaml, 'security:\n    access_control:\n        - { path: ^/x, roles: ROLE_| }')).toContain('ROLE_EDITOR');
    expect(await labels(roleCompletion, yaml, 'security:\n    access_control:\n        - { path: ^/x, roles: [ROLE_USER, |] }')).toContain('ROLE_EDITOR');
    expect(await labels(roleCompletion, yaml, 'security:\n    role_hierarchy:\n        ROLE_X: [ROLE_USER, ROLE_|]')).toContain('ROLE_EDITOR');
    expect(await items(roleCompletion, yaml, 'security:\n    firewalls:\n        main: ROLE_|')).toBeNull();
    expect(await items(roleCompletion, 'config/packages/framework.yaml', 'framework:\n    roles: ROLE_|')).toBeNull();
  });

  it('rien hors contexte', async () => {
    expect(await items(roleCompletion, twig, "{{ path('|') }}")).toBeNull();
    expect(await items(roleCompletion, 'src/Controller/X.php', PHP("public function a() { $this->render('|'); }"))).toBeNull();
  });

  it('définition : role_hierarchy, voter', async () => {
    expect(await define(roleDefinition, twig, "{% if is_granted('ROLE_AD|MIN') %}{% endif %}")).toEqual([
      locate('config/packages/security.yaml', 'ROLE_ADMIN:'),
    ]);
    expect(await define(roleDefinition, 'src/Controller/X.php', PHP("#[IsGranted('POST_ED|IT')] public function a() {}"))).toEqual([
      locate('src/Security/Voter/PostVoter.php', 'EDIT ='),
    ]);
    expect(await define(roleDefinition, twig, "{{ is_granted('ROLE_NOPE|') }}")).toBeNull();
  });
});

describe('assets et Stimulus', () => {
  const twig = 'templates/x.html.twig';

  it('asset() : public/ et AssetMapper', async () => {
    const found = (await items(assetCompletion, twig, "<img src=\"{{ asset('|') }}\">"))!;
    expect(found.map((i) => i.label)).toEqual(expect.arrayContaining(['images/logo.svg', 'images/banner.svg', 'robots.txt', 'styles/app.css', 'app.js']));
    expect(found.find((i) => i.label === 'images/logo.svg')?.detail).toBe('assets/images/logo.svg');
    expect(found.find((i) => i.label === 'robots.txt')?.detail).toBe('public/robots.txt');
    const partial = (await items(assetCompletion, twig, "{{ asset('images/lo|go') }}"))!;
    expect(partial[0]!.textEdit).toMatchObject({ range: { start: { line: 0, character: 10 }, end: { line: 0, character: 21 } } });
    expect(await labels(assetCompletion, twig, "{{ asset('ima|")).toContain('images/logo.svg');
  });

  it('contrôleurs Stimulus : fonctions, filtres, data-controller', async () => {
    const expected = ['admin--user-list', 'hello'];
    expect(await labels(assetCompletion, twig, "<div {{ stimulus_controller('|') }}>")).toEqual(expected);
    expect(await labels(assetCompletion, twig, "<b {{ stimulus_action('|', 'greet') }}>")).toEqual(expected);
    expect(await labels(assetCompletion, twig, "<b {{ stimulus_target('|', 'name') }}>")).toEqual(expected);
    expect(await labels(assetCompletion, twig, "<b {{ stimulus_controller('hello')|stimulus_controller('‸') }}>")).toEqual(expected);
    expect(await labels(assetCompletion, twig, '<ul data-controller="hello |"></ul>')).toEqual(expected);
    expect(await labels(assetCompletion, twig, '<ul data-controller="|')).toEqual(expected);
    expect(await labels(assetCompletion, twig, "{{ stimulus_controller('|")).toEqual(expected);
  });

  it('rien hors contexte', async () => {
    expect(await items(assetCompletion, twig, "{{ path('|') }}")).toBeNull();
    expect(await items(assetCompletion, twig, '<ul data-action="|"></ul>')).toBeNull();
    expect(await items(assetCompletion, twig, "{{ stimulus_action('hello', '|') }}")).toBeNull();
  });

  it('définition : fichier de l’asset ou du contrôleur', async () => {
    expect(await define(assetDefinition, twig, "{{ asset('images/lo|go.svg') }}")).toEqual(['assets/images/logo.svg:0:0']);
    expect(await define(assetDefinition, twig, "{{ asset('robo|ts.txt') }}")).toEqual(['public/robots.txt:0:0']);
    expect(await define(assetDefinition, twig, "<div {{ stimulus_controller('hel|lo') }}>")).toEqual(['assets/controllers/hello_controller.js:0:0']);
    expect(await define(assetDefinition, twig, '<ul data-controller="hello admin--user|-list">')).toEqual([
      'assets/controllers/admin/user_list_controller.js:0:0',
    ]);
    expect(await define(assetDefinition, twig, "{{ asset('nope|.png') }}")).toBeNull();
  });
});

describe('événements', () => {
  const php = 'src/EventListener/X.php';

  it('#[AsEventListener] : événements du conteneur, des classes *Events et du projet', async () => {
    const found = (await items(eventCompletion, php, PHP("#[AsEventListener(event: '|')] public function on(): void {}")))!;
    const names = found.map((i) => i.label);
    expect(names).toEqual(expect.arrayContaining(['kernel.request', 'kernel.exception', 'kernel.response', 'console.command', 'shop.order_placed']));
    expect(names.indexOf('kernel.request')).toBeLessThan(names.findIndex((n) => n.includes('\\')));
    expect(found.find((i) => i.label === 'kernel.request')?.detail).toBe('RequestEvent');
    expect(found.find((i) => i.label === 'shop.order_placed')?.detail).toBe('OrderPlacedEvent');
    expect(await labels(eventCompletion, php, PHP("#[AsEventListener('kernel.|')] public function on(): void {}"))).toContain('kernel.request');
    expect(await labels(eventCompletion, php, PHP("#[AsEventListener(event: 'kernel.|"))).toContain('kernel.request');
  });

  it('getSubscribedEvents(), addListener(), dispatch(), tags YAML', async () => {
    const subscriber = PHP("public static function getSubscribedEvents(): array\n    {\n        return ['|' => 'onX'];\n    }");
    expect(await labels(eventCompletion, php, subscriber)).toContain('kernel.request');
    expect(await labels(eventCompletion, php, PHP("public function a() { $this->dispatcher->addListener('|', fn () => null); }"))).toContain('kernel.request');
    expect(await labels(eventCompletion, php, PHP("public function a() { $this->dispatcher->dispatch($e, '|'); }"))).toContain('shop.order_placed');
    const yaml = 'config/services.yaml';
    expect(await labels(eventCompletion, yaml, "services:\n    App\\X:\n        tags:\n            - { name: kernel.event_listener, event: '|' }")).toContain('kernel.request');
    expect(await labels(eventCompletion, yaml, 'services:\n    App\\X:\n        tags:\n            - name: kernel.event_listener\n              event: kernel.|')).toContain('kernel.request');
  });

  it('rien hors contexte', async () => {
    expect(await items(eventCompletion, php, PHP("public static function getSubscribedEvents(): array\n    {\n        return ['kernel.request' => '|'];\n    }"))).toBeNull();
    expect(await items(eventCompletion, php, PHP("public function a() { return ['|' => 1]; }"))).toBeNull();
    expect(await items(eventCompletion, php, PHP("#[AsEventListener(method: '|')] public function on(): void {}"))).toBeNull();
  });

  it('définition : constante de la classe *Events', async () => {
    expect(await define(eventDefinition, php, PHP("#[AsEventListener('shop.order_pla|ced')] public function on(): void {}"))).toEqual([
      locate('src/Event/ShopEvents.php', 'ORDER_PLACED ='),
    ]);
    const kernel = await define(eventDefinition, php, PHP("#[AsEventListener('kernel.requ|est')] public function on(): void {}"));
    if (fixtureVendor) expect(kernel).toEqual([locate('vendor/symfony/http-kernel/KernelEvents.php', 'REQUEST =')]);
    else expect(kernel).toBeNull();
  });
});
