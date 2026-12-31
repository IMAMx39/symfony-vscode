import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverBundles } from '../../src/sources/bundles';
import { discoverTemplateRoots } from '../../src/sources/templateRoots';
import { readTwigConfig } from '../../src/sources/twigConfig';
import { fixtureRoot, fixtureVendor } from '../helpers';

function write(root: string, rel: string, content: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/**
 * Faux projet avec un vendor/ minimal :
 * - AcmeBlogBundle (Resources/views, structure classique)
 * - AcmeShopBundle (AbstractBundle moderne : src/ + templates/ à la racine du paquet)
 * - DevToolsBundle activé seulement en test (ne doit pas apparaître, on vise l'env dev)
 * - symfony/form + twig-bridge installés → thèmes de formulaire dans le namespace principal
 */
function makeProject(root: string): void {
  write(root, 'composer.json', JSON.stringify({ require: { 'symfony/framework-bundle': '7.4.*' }, autoload: { 'psr-4': { 'App\\': 'src/' } } }));
  write(
    root,
    'config/bundles.php',
    `<?php
return [
    Symfony\\Bundle\\FrameworkBundle\\FrameworkBundle::class => ['all' => true],
    Acme\\BlogBundle\\AcmeBlogBundle::class => ['all' => true],
    Acme\\Shop\\AcmeShopBundle::class => ['dev' => true, 'test' => true],
    Acme\\DevTools\\DevToolsBundle::class => ['test' => true],
];
`,
  );
  write(
    root,
    'config/packages/twig.yaml',
    `twig:
    default_path: '%kernel.project_dir%/views'
    paths:
        'shared': ~
        '%kernel.project_dir%/emails': Mail
`,
  );
  write(root, 'views/base.html.twig', '');
  write(root, 'views/bundles/AcmeBlogBundle/post.html.twig', 'override');
  write(root, 'shared/footer.html.twig', '');
  write(root, 'emails/welcome.html.twig', '');

  write(
    root,
    'vendor/composer/installed.json',
    JSON.stringify({
      packages: [
        { name: 'acme/blog-bundle', 'install-path': '../acme/blog-bundle', autoload: { 'psr-4': { 'Acme\\BlogBundle\\': '' } } },
        { name: 'acme/shop', 'install-path': '../acme/shop', autoload: { 'psr-4': { 'Acme\\Shop\\': ['src/'] } } },
        { name: 'acme/dev-tools', 'install-path': '../acme/dev-tools', autoload: { 'psr-4': { 'Acme\\DevTools\\': 'src/' } } },
        { name: 'symfony/form', 'install-path': '../symfony/form', autoload: { 'psr-4': { 'Symfony\\Component\\Form\\': '' } } },
        { name: 'symfony/twig-bridge', 'install-path': '../symfony/twig-bridge', autoload: { 'psr-4': { 'Symfony\\Bridge\\Twig\\': '' } } },
      ],
    }),
  );
  write(root, 'vendor/acme/blog-bundle/AcmeBlogBundle.php', '<?php');
  write(root, 'vendor/acme/blog-bundle/Resources/views/post.html.twig', '');
  write(root, 'vendor/acme/shop/src/AcmeShopBundle.php', '<?php');
  write(root, 'vendor/acme/shop/templates/cart.html.twig', '');
  write(root, 'vendor/acme/dev-tools/src/DevToolsBundle.php', '<?php');
  write(root, 'vendor/acme/dev-tools/templates/x.html.twig', '');
  write(root, 'vendor/symfony/twig-bridge/Resources/views/Form/bootstrap_5_layout.html.twig', '');
}

describe('readTwigConfig', () => {
  it('fixture : default_path implicite et namespace @Admin', async () => {
    const cfg = await readTwigConfig(fixtureRoot);
    expect(cfg.defaultPath).toBe(path.join(fixtureRoot, 'templates'));
    expect(cfg.paths).toEqual([{ dir: path.join(fixtureRoot, 'templates/admin'), namespace: 'Admin' }]);
  });

  it('sans twig.yaml : valeurs par défaut de Symfony', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'sf-twigcfg-'));
    try {
      const cfg = await readTwigConfig(tmp);
      expect(cfg).toEqual({ defaultPath: path.join(tmp, 'templates'), paths: [], globals: [] });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('accepte la forme liste de `paths` et ignore un YAML invalide', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'sf-twigcfg-'));
    try {
      write(tmp, 'config/packages/twig.yaml', "twig:\n    paths: ['a', '%kernel.project_dir%/b']\n");
      expect((await readTwigConfig(tmp)).paths).toEqual([
        { dir: path.join(tmp, 'a'), namespace: '' },
        { dir: path.join(tmp, 'b'), namespace: '' },
      ]);
      write(tmp, 'config/packages/twig.yaml', 'twig: [ : :');
      expect((await readTwigConfig(tmp)).paths).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('discoverBundles', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'sf-bundles-'));
    makeProject(tmp);
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('résout les bundles actifs en dev via PSR-4 (installed.json)', async () => {
    const res = await discoverBundles(tmp);
    expect(res.vendorAvailable).toBe(true);
    expect(res.bundles.map((b) => [b.name, b.dir])).toEqual([
      // FrameworkBundle : paquet absent du faux vendor → ignoré
      ['AcmeBlogBundle', path.join(tmp, 'vendor/acme/blog-bundle')],
      ['AcmeShopBundle', path.join(tmp, 'vendor/acme/shop/src')],
    ]);
    expect(res.installedPackages.has('symfony/form')).toBe(true);
  });

  it('sans vendor/ : aucun bundle, vendorAvailable=false', async () => {
    rmSync(path.join(tmp, 'vendor'), { recursive: true, force: true });
    const res = await discoverBundles(tmp);
    expect(res).toMatchObject({ bundles: [], vendorAvailable: false });
  });
});

describe('discoverTemplateRoots', () => {
  it('fixture : @Admin puis le namespace principal (comme debug:twig)', async () => {
    const { roots } = await discoverTemplateRoots(fixtureRoot);
    // Avec vendor/ : DoctrineBundle, TwigComponentBundle, SecurityBundle et les thèmes de formulaire de twig-bridge (symfony/form installé).
    expect(roots.map((r) => [r.namespace, r.dir])).toEqual([
      ['Admin', path.join(fixtureRoot, 'templates/admin')],
      ...(fixtureVendor
        ? [
            ['Doctrine', path.join(fixtureRoot, 'vendor/doctrine/doctrine-bundle/templates')],
            ['TwigComponent', path.join(fixtureRoot, 'vendor/symfony/ux-twig-component/templates')],
            ['Security', path.join(fixtureRoot, 'vendor/symfony/security-bundle/Resources/views')],
            ['LiveComponent', path.join(fixtureRoot, 'vendor/symfony/ux-live-component/templates')],
          ]
        : []),
      ['', path.join(fixtureRoot, 'templates')],
      ...(fixtureVendor ? [['', path.join(fixtureRoot, 'vendor/symfony/twig-bridge/Resources/views/Form')]] : []),
    ]);
  });

  it('ordre du loader Twig : paths, surcharges de bundles, bundles, default_path, thèmes de formulaire', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'sf-roots-'));
    try {
      makeProject(tmp);
      const { roots, vendorAvailable } = await discoverTemplateRoots(tmp);
      expect(vendorAvailable).toBe(true);
      expect(roots.map((r) => [r.namespace, path.relative(tmp, r.dir).replaceAll('\\', '/'), r.origin])).toEqual([
        ['', 'shared', 'config'],
        ['Mail', 'emails', 'config'],
        ['AcmeBlog', 'views/bundles/AcmeBlogBundle', 'bundle-override'],
        ['AcmeBlog', 'vendor/acme/blog-bundle/Resources/views', 'bundle'],
        ['AcmeShop', 'vendor/acme/shop/templates', 'bundle'],
        ['', 'views', 'default'],
        ['', 'vendor/symfony/twig-bridge/Resources/views/Form', 'form-theme'],
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
