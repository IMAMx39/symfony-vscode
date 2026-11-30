import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractUsages } from '../../src/features/usages';
import { isUsageFile, listUsageFiles } from '../../src/sources/usages/usageFiles';
import { doc, fixtureRoot, testParsers } from '../helpers';

async function usagesOf(fileName: string, text: string) {
  return extractUsages(await testParsers(), await doc(fileName, text)).map((u) => ({
    kind: u.kind,
    name: u.name,
    ...(u.domain !== undefined ? { domain: u.domain } : {}),
    line: u.range.start.line,
    character: u.range.start.character,
  }));
}

describe('extraction des usages', () => {
  it('PHP : templates, routes, traductions, services et paramètres', async () => {
    const usages = await usagesOf(
      'src/Controller/X.php',
      `<?php
class X {
  public function __construct(#[Autowire(service: 'app.mailer')] $m, #[Autowire('%app.locale%')] $l) {}
  #[Template('home/about.html.twig')]
  public function a() {
    $this->render('home\\\\index.html.twig');
    $this->redirectToRoute('app_home');
    $this->translator->trans('home.title', [], 'admin');
    $uuid->generate('pas_une_route');
    $this->render("x/{$dyn}.html.twig");
    return $this->getParameter('kernel.project_dir');
  }
}`,
    );
    expect(usages).toEqual([
      { kind: 'service', name: 'app.mailer', line: 2, character: 51 },
      { kind: 'parameter', name: 'app.locale', line: 2, character: 82 },
      { kind: 'template', name: 'home/about.html.twig', line: 3, character: 14 },
      { kind: 'template', name: 'home/index.html.twig', line: 5, character: 19 },
      { kind: 'route', name: 'app_home', line: 6, character: 28 },
      { kind: 'translation', name: 'home.title', domain: 'admin', line: 7, character: 30 },
      { kind: 'parameter', name: 'kernel.project_dir', line: 10, character: 32 },
    ]);
  });

  it('Twig : templates, routes et clés (domaine par défaut du template, domaine inconnu)', async () => {
    const usages = await usagesOf(
      'templates/x.html.twig',
      `{% extends 'base.html.twig' %}
{% trans_default_domain 'admin' %}
{{ path('app_home') }} {{ 'dashboard.title'|trans }} {{ 'x'|trans({}, dom) }}
{{ include('home/_hero.html.twig') }}`,
    );
    expect(usages).toEqual([
      { kind: 'template', name: 'base.html.twig', line: 0, character: 12 },
      { kind: 'route', name: 'app_home', line: 2, character: 9 },
      { kind: 'translation', name: 'dashboard.title', domain: 'admin', line: 2, character: 27 },
      { kind: 'translation', name: 'x', line: 2, character: 57 },
      { kind: 'template', name: 'home/_hero.html.twig', line: 3, character: 12 },
    ]);
  });

  it('YAML : services (@id, alias:) et paramètres', async () => {
    const usages = await usagesOf(
      'config/services.yaml',
      `services:
    app.mailer:
        alias: App\\Service\\Mailer
    App\\Service\\Greeter:
        arguments: ['@app.mailer', '%app.locale%', '@?logger', '%kernel.project_dir%/var']`,
    );
    expect(usages).toEqual([
      { kind: 'service', name: 'App\\Service\\Mailer', line: 2, character: 15 },
      { kind: 'service', name: 'app.mailer', line: 4, character: 22 },
      { kind: 'parameter', name: 'app.locale', line: 4, character: 37 },
      { kind: 'service', name: 'logger', line: 4, character: 54 },
      { kind: 'parameter', name: 'kernel.project_dir', line: 4, character: 65 },
    ]);
  });
});

describe('fichiers lus pour les usages', () => {
  it('PHP et Twig du projet, YAML de config/ ; ni vendor, ni var, ni public, ni translations', async () => {
    const files = (await listUsageFiles(fixtureRoot)).map((f) => path.relative(fixtureRoot, f).split(path.sep).join('/'));
    expect(files).toContain('src/Controller/BlogController.php');
    expect(files).toContain('templates/base.html.twig');
    expect(files).toContain('config/services.yaml');
    expect(files).toContain('config/routes/legacy.yaml');
    expect(files.filter((f) => /^(vendor|var|public|translations)\//.test(f))).toEqual([]);
    expect(files).toEqual([...files].sort());
  });

  it('isUsageFile', () => {
    const f = (rel: string) => isUsageFile(fixtureRoot, path.join(fixtureRoot, rel));
    expect(f('src/A.php')).toBe(true);
    expect(f('tests/ATest.php')).toBe(true);
    expect(f('templates/a.html.twig')).toBe(true);
    expect(f('config/packages/twig.yaml')).toBe(true);
    expect(f('config/packages/twig.yml')).toBe(true);
    expect(f('docker-compose.yaml')).toBe(false);
    expect(f('translations/messages.fr.yaml')).toBe(false);
    expect(f('vendor/x/A.php')).toBe(false);
    expect(f('var/cache/dev/A.php')).toBe(false);
    expect(f('assets/node_modules/x/a.twig')).toBe(false);
    expect(f('.github/a.php')).toBe(false);
    expect(f('src/A.js')).toBe(false);
    expect(isUsageFile(fixtureRoot, path.join(fixtureRoot, '../autre/A.php'))).toBe(false);
  });
});
