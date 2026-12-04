// Jalon 13 : qui peut accéder à cette page ? (pare-feux, access_control, #[IsGranted]) et survol des rôles.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CodeLens, Location, MarkupContent } from 'vscode-languageserver';
import { type AccessContext, accessRuleFor, firewallFor, samplePath, securityCodeLenses } from '../../src/features/securityAccess';
import { roleHover } from '../../src/features/securityRoles';
import type { SymfonyContext } from '../../src/features/symfonyContext';
import { RouteIndex, type RouteInfo } from '../../src/index/routeIndex';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { uriToPath } from '../../src/project/uri';
import { parseDebugRouterJson } from '../../src/sources/routing/consoleRoutes';
import { loadStaticRoutes } from '../../src/sources/routing/staticRoutes';
import { parseSecurityConfig, readSecurityConfig, reachableRoles, rolesGranting } from '../../src/sources/security/securityConfig';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

const SECURITY_YAML = path.join(fixtureRoot, 'config/packages/security.yaml');

let ctx: AccessContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const staticRoutes = await loadStaticRoutes(fixtureRoot, parsers);
  ctx = {
    routes: RouteIndex.merge({
      staticRoutes: [...staticRoutes.byFile.values()].flat(),
      staticComplete: staticRoutes.complete,
      console: parseDebugRouterJson(readFileSync(path.join(serverRoot, 'test/data/debug-router.json'), 'utf8')),
    }),
    security: await readSecurityConfig(fixtureRoot),
  };
});

function route(p: string, extra: Partial<RouteInfo> = {}): RouteInfo {
  return { name: p, path: p, methods: [], defaults: {}, requirements: {}, source: 'attribute', ...extra };
}

const rel = (l: Location) => [path.relative(fixtureRoot, uriToPath(l.uri)).split(path.sep).join('/'), l.range.start.line];

function summary(lenses: CodeLens[]): Array<[number, string]> {
  return lenses.map((l) => [l.range.start.line, l.command!.title]);
}

async function lensesOf(file: string, text = readFileSync(path.join(fixtureRoot, file), 'utf8'), context = ctx) {
  return securityCodeLenses(context, await doc(file, text));
}

describe('configuration de la sécurité', () => {
  it('pare-feux, access_control et role_hierarchy de la fixture', () => {
    const config = ctx.security;
    expect(config.firewalls.map((f) => [f.name, f.pattern, f.securityEnabled, f.location.line])).toEqual([
      ['dev', '^/(_profiler|_wdt|assets|build)/', false, 6],
      ['main', undefined, true, 9],
    ]);
    expect(config.accessControl.map((r) => [r.path, r.roles, r.location.line])).toEqual([
      ['^/admin', ['ROLE_ADMIN'], 19],
      ['^/blog/\\d+/edit', ['ROLE_EDITOR', 'IS_AUTHENTICATED_FULLY'], 20],
      ['^/', ['PUBLIC_ACCESS'], 21],
    ]);
    expect(config.hierarchy.get('ROLE_ADMIN')).toEqual(['ROLE_EDITOR', 'ROLE_AUDITOR']);
  });

  it('hiérarchie des rôles dans les deux sens', () => {
    const { hierarchy } = ctx.security;
    expect(reachableRoles(hierarchy, 'ROLE_ADMIN')).toEqual(['ROLE_EDITOR', 'ROLE_USER', 'ROLE_AUDITOR']);
    expect(rolesGranting(hierarchy, 'ROLE_EDITOR')).toEqual(['ROLE_ADMIN', 'ROLE_SUPER_ADMIN']);
    expect(rolesGranting(hierarchy, 'ROLE_SUPER_ADMIN')).toEqual([]);
  });

  it('when@dev et config/packages/dev/ : pare-feux fusionnés par nom, access_control remplacé', () => {
    const config = parseSecurityConfig([
      { file: '/p/config/packages/security.yaml', text: 'security:\n  firewalls:\n    main: { lazy: true }\n  access_control:\n    - { path: ^/a, roles: ROLE_A }\nwhen@dev:\n  security:\n    firewalls:\n      main: { pattern: ^/x }\nwhen@prod:\n  security:\n    firewalls:\n      prod_only: ~\n' },
      { file: '/p/config/packages/dev/security.yaml', text: 'security:\n  access_control:\n    - { path: ^/b, roles: ROLE_B }\n' },
    ]);
    expect(config.firewalls.map((f) => [f.name, f.pattern])).toEqual([['main', '^/x']]);
    expect(config.accessControl.map((r) => r.path)).toEqual(['^/b']);
  });
});

describe('correspondance pare-feu et access_control', () => {
  const config = parseSecurityConfig([
    {
      file: '/p/config/packages/security.yaml',
      text: [
        'security:',
        '  firewalls:',
        '    dev: { pattern: ^/(_profiler|_wdt)/, security: false }',
        '    api: { pattern: ^/api, host: api\\.example\\.com }',
        '    main: { pattern: ^/(?!internal) }',
        '  access_control:',
        '    - { path: ^/contact, methods: [POST], roles: ROLE_USER }',
        '    - { path: ^/blog, ips: [127.0.0.1], roles: ROLE_ADMIN }',
        '    - { path: ^/admin, roles: ROLE_ADMIN }',
        '    - { path: /shop, roles: ROLE_SHOP }',
      ].join('\n'),
    },
  ]);

  it.each([
    ['/_profiler/x', 'dev', false],
    ['/api/users', 'api', true],
    ['/blog', 'main', false],
    ['/internal/x', undefined, false],
  ])('pare-feu de %s', (p, name, conditional) => {
    const found = firewallFor(config, p);
    expect([found.firewall?.name, found.conditional]).toEqual([name, conditional]);
  });

  it.each([
    ['/contact', ['GET', 'POST'], '^/contact', 'POST seulement'],
    ['/contact', ['GET'], undefined, undefined],
    ['/blog/x', [], '^/blog', 'sous condition : ips'],
    ['/admin/users', [], '^/admin', undefined],
    // Comme Symfony, le motif n'est pas ancré : `/shop` correspond à `/fr/shop/1`.
    ['/fr/shop/1', ['GET'], '/shop', undefined],
  ])('règle de %s %j', (p, methods, expected, note) => {
    const found = accessRuleFor(config, p, methods);
    expect([found.rule?.path, found.note]).toEqual([expected, note]);
  });

  it.each([
    [route('/blog/{id}/edit', { requirements: { id: '\\d+' } }), '/blog/1/edit'],
    [route('/blog/{slug}'), '/blog/x'],
    [route('/blog/page/{page}', { defaults: { page: 1 } }), '/blog/page/1'],
    [route('/{_locale}/about', { requirements: { _locale: 'fr|en' } }), '/fr/about'],
    [route('/code/{code}', { requirements: { code: '[A-Z]{3}' } }), '/code/AAA'],
  ])('chemin d’exemple de %s', (r, expected) => {
    expect(samplePath(r)).toBe(expected);
  });
});

describe('CodeLens « qui peut accéder »', () => {
  it('access_control et #[IsGranted] identiques : un seul rôle, règles cliquables', async () => {
    const lenses = await lensesOf('src/Controller/Admin/DashboardController.php');
    expect(summary(lenses)).toEqual([[11, '🔒 ROLE_ADMIN · pare-feu main']]);
    const locations = lenses[0]!.command!.arguments![2] as Location[];
    expect(locations.map(rel)).toEqual([
      ['config/packages/security.yaml', 9],
      ['config/packages/security.yaml', 19],
      ['src/Controller/Admin/DashboardController.php', 13],
    ]);
  });

  it('règle à plusieurs rôles (l’un d’eux suffit), routes publiques', async () => {
    const lenses = await lensesOf('src/Controller/BlogController.php');
    expect(summary(lenses)).toEqual([
      [13, '🔓 public · pare-feu main'],
      [19, '🔓 public · pare-feu main'],
      [25, '🔓 public · pare-feu main'],
      [32, '🔒 ROLE_EDITOR ou IS_AUTHENTICATED_FULLY · pare-feu main'],
      [38, '🔓 public · pare-feu main'],
    ]);
  });

  it('#[IsGranted] de la classe et denyAccessUnlessGranted() dans la méthode s’ajoutent', async () => {
    const text = [
      '<?php',
      'namespace App\\Controller;',
      'use Symfony\\Component\\Security\\Http\\Attribute\\IsGranted as Granted;',
      "#[Route('/contact', name: 'app_contact', methods: ['GET', 'POST'])]",
      "#[Granted('ROLE_USER')]",
      'final class ContactController extends AbstractController',
      '{',
      '    public function __invoke(): Response',
      '    {',
      "        $this->denyAccessUnlessGranted('ROLE_EDITOR');",
      "        $this->denyAccessUnlessGranted('ROLE_USER');",
      '        return new Response();',
      '    }',
      '}',
    ].join('\n');
    const lenses = await lensesOf('src/Controller/ContactController.php', text);
    expect(summary(lenses)).toEqual([[7, '🔒 ROLE_USER et ROLE_EDITOR · pare-feu main']]);
    expect((lenses[0]!.command!.arguments![2] as Location[]).map(rel).slice(2)).toEqual([
      ['src/Controller/ContactController.php', 4],
      ['src/Controller/ContactController.php', 9],
      ['src/Controller/ContactController.php', 10],
    ]);
  });

  it('expression et attribut d’un voter', async () => {
    const text = [
      '<?php',
      'namespace App\\Controller;',
      'use Symfony\\Component\\ExpressionLanguage\\Expression;',
      'use Symfony\\Component\\Security\\Http\\Attribute\\IsGranted;',
      "#[Route('/contact', name: 'app_contact')]",
      'final class ContactController',
      '{',
      "    #[IsGranted(new Expression('user.isVip()'))]",
      "    #[IsGranted(attribute: 'POST_EDIT', subject: 'post')]",
      '    public function __invoke() {}',
      '}',
    ].join('\n');
    expect(summary(await lensesOf('src/Controller/ContactController.php', text))).toEqual([
      [7, '🔒 expression et POST_EDIT · pare-feu main'],
    ]);
  });

  it('pare-feu sans sécurité, hors pare-feu', async () => {
    const disabled = parseSecurityConfig([{ file: SECURITY_YAML, text: 'security:\n  firewalls:\n    dev: { pattern: ^/admin, security: false }\n' }]);
    expect(summary(await lensesOf('src/Controller/Admin/DashboardController.php', undefined, { ...ctx, security: disabled }))).toEqual([
      [11, '🔓 sécurité désactivée (pare-feu dev) · ⚠ ROLE_ADMIN exigé sans utilisateur connecté'],
    ]);
    const none = parseSecurityConfig([{ file: SECURITY_YAML, text: 'security:\n  firewalls:\n    api: { pattern: ^/api }\n' }]);
    expect(summary(await lensesOf('src/Controller/BlogController.php', undefined, { ...ctx, security: none }))[0]).toEqual([13, '🔓 hors de tout pare-feu']);
  });

  it('sans configuration de la sécurité : aucun CodeLens', async () => {
    const empty = parseSecurityConfig([]);
    expect(await lensesOf('src/Controller/BlogController.php', undefined, { ...ctx, security: empty })).toEqual([]);
  });
});

describe('survol d’un rôle', () => {
  let symfony: SymfonyContext;
  beforeAll(async () => {
    const parsers = await testParsers();
    const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
    project.services = ServiceIndex.merge({ staticData: await loadStaticServices(fixtureRoot) });
    await project.rebuildContexts(parsers);
    symfony = project.symfonyContext(parsers);
  });

  async function hoverText(file: string, code: string): Promise<string | undefined> {
    const { text, position } = withCursor(code);
    const hover = await roleHover(symfony, await doc(file, text), position);
    return (hover?.contents as MarkupContent | undefined)?.value;
  }

  it('rôles inclus et rôles qui l’accordent', async () => {
    const value = await hoverText('src/X.php', "<?php\n#[IsGranted('ROLE_EDI|TOR')]\nfunction a() {}");
    expect(value).toContain('**ROLE_EDITOR**');
    expect(value).toContain('Inclut : `ROLE_USER`');
    expect(value).toContain('Accordé aussi à : `ROLE_ADMIN`, `ROLE_SUPER_ADMIN`');
  });

  it('Twig et security.yaml ; attribut spécial ; voter', async () => {
    expect(await hoverText('templates/x.html.twig', "{{ is_granted('ROLE_SUPER|_ADMIN') }}")).toContain(
      'Inclut : `ROLE_ADMIN`, `ROLE_EDITOR`, `ROLE_USER`, `ROLE_AUDITOR`, `ROLE_ALLOWED_TO_SWITCH`',
    );
    expect(await hoverText('config/packages/security.yaml', 'security:\n    access_control:\n        - { path: ^/x, roles: ROLE_US|ER }')).toContain(
      'Accordé aussi à : `ROLE_EDITOR`, `ROLE_ADMIN`, `ROLE_SUPER_ADMIN`',
    );
    expect(await hoverText('src/X.php', "<?php $this->isGranted('PUBLIC_|ACCESS');")).toContain('accès public');
    expect(await hoverText('src/X.php', "<?php $this->isGranted('POST_|EDIT');")).toContain('Voter : `App\\Security\\Voter\\PostVoter`');
    expect(await hoverText('src/X.php', "<?php $this->isGranted('INCON|NU');")).toBeUndefined();
  });
});
