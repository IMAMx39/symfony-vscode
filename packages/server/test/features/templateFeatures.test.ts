import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DiagnosticSeverity, type LocationLink } from 'vscode-languageserver';
import { templateCompletion } from '../../src/features/templateCompletion';
import { templateDefinition } from '../../src/features/templateDefinition';
import { templateDiagnostics } from '../../src/features/templateDiagnostics';
import type { TemplateContext } from '../../src/features/templateReferences';
import { TemplateIndex } from '../../src/index/templateIndex';
import { pathToUri } from '../../src/project/uri';
import { discoverTemplateRoots } from '../../src/sources/templateRoots';
import { doc, fixtureRoot, testParsers, withCursor } from '../helpers';

let ctx: TemplateContext;
beforeAll(async () => {
  const { roots, vendorAvailable } = await discoverTemplateRoots(fixtureRoot);
  ctx = {
    parsers: await testParsers(),
    index: await TemplateIndex.build(roots),
    projectRoot: fixtureRoot,
    vendorAvailable,
  };
});

async function complete(fileName: string, textWithCursor: string) {
  const { text, position } = withCursor(textWithCursor);
  return templateCompletion(ctx, await doc(fileName, text), position);
}

describe('complétion des noms de templates', () => {
  it('PHP : propose tous les templates, namespace principal en premier', async () => {
    const items = await complete('src/X.php', "<?php $this->render('|');");
    expect(items?.map((i) => i.label)).toEqual(ctx.index.names());
    const base = items?.find((i) => i.label === 'base.html.twig');
    expect(base?.detail).toBe('templates/base.html.twig');
    expect(base?.textEdit).toEqual({
      newText: 'base.html.twig',
      range: { start: { line: 0, character: 21 }, end: { line: 0, character: 21 } },
    });
    const sort = (label: string) => items?.find((i) => i.label === label)?.sortText ?? '';
    expect(sort('base.html.twig') < sort('@Admin/layout.html.twig')).toBe(true);
  });

  it('remplace tout le contenu de la chaîne, même si le curseur est au milieu', async () => {
    const items = await complete('src/X.php', "<?php $this->render('home/|index');");
    expect(items?.[0]?.textEdit).toMatchObject({
      range: { start: { line: 0, character: 21 }, end: { line: 0, character: 31 } },
    });
  });

  it('Twig : {% extends %}, include(), #[Template]', async () => {
    expect(await complete('templates/x.html.twig', "{% extends '|' %}")).not.toBeNull();
    expect(await complete('templates/x.html.twig', "{{ include('@Ad|') }}")).not.toBeNull();
    expect(await complete('src/X.php', "<?php\n#[Template('|')]\nfunction f() {}")).not.toBeNull();
  });

  it.each([
    ['templates/x.html.twig', "{% extends '|"],
    ['templates/x.html.twig', "{% include 'home/|"],
    ['templates/x.html.twig', "<div>{{ include('|"],
    ['src/X.php', "<?php\n$this->render('home/|"],
    ['src/X.php', "<?php\n#[Template('|"],
  ])('chaîne non fermée (frappe en cours) : %s', async (file, code) => {
    const items = await complete(file, code);
    expect(items?.length).toBe(ctx.index.names().length);
    const { position } = withCursor(code);
    const quote = withCursor(code).text.split('\n')[position.line]!.lastIndexOf("'");
    expect(items?.[0]?.textEdit).toMatchObject({
      range: { start: { line: position.line, character: quote + 1 }, end: position },
    });
  });

  it('hors contexte : null', async () => {
    expect(await complete('src/X.php', "<?php $this->foo('|');")).toBeNull();
    expect(await complete('templates/x.html.twig', "{{ path('|') }}")).toBeNull();
  });
});

describe('aller à la définition', () => {
  async function define(fileName: string, textWithCursor: string): Promise<LocationLink[] | null> {
    const { text, position } = withCursor(textWithCursor);
    return templateDefinition(ctx, await doc(fileName, text), position);
  }

  it('PHP → fichier du template, la chaîne entière est soulignée', async () => {
    const links = await define('src/X.php', "<?php $this->render('home/in|dex.html.twig');");
    expect(links).toHaveLength(1);
    expect(links?.[0]?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'templates/home/index.html.twig')));
    expect(links?.[0]?.originSelectionRange).toEqual({
      start: { line: 0, character: 21 },
      end: { line: 0, character: 41 },
    });
  });

  it('Twig : namespace @Admin', async () => {
    const links = await define('templates/x.html.twig', "{% extends '@Admin/lay|out.html.twig' %}");
    expect(links?.[0]?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'templates/admin/layout.html.twig')));
  });

  it('template inconnu, nom dynamique ou hors contexte : null', async () => {
    expect(await define('src/X.php', "<?php $this->render('nope|.html.twig');")).toBeNull();
    expect(await define('src/X.php', '<?php $this->render("home/$x|.html.twig");')).toBeNull();
    expect(await define('src/X.php', "<?php $x = 'base.html|.twig';")).toBeNull();
  });
});

describe('diagnostics', () => {
  async function diagnose(fileName: string, text: string, override: Partial<TemplateContext> = {}) {
    return templateDiagnostics({ ...ctx, ...override }, await doc(fileName, text));
  }

  it('signale un template inexistant, sur la plage du nom', async () => {
    const diags = await diagnose('templates/x.html.twig', "{% extends 'base.html.twig' %}\n{% include 'nope.html.twig' %}");
    expect(diags).toEqual([
      {
        severity: DiagnosticSeverity.Warning,
        range: { start: { line: 1, character: 12 }, end: { line: 1, character: 26 } },
        message: 'Template introuvable : « nope.html.twig »',
        source: 'symfony',
        code: 'template-not-found',
        data: { template: 'nope.html.twig' },
      },
    ]);
  });

  it('PHP : contrôle tous les contextes de la fixture sans faux positif', async () => {
    const { readFileSync } = await import('node:fs');
    for (const rel of [
      'src/Controller/HomeController.php',
      'src/Controller/Admin/DashboardController.php',
      'templates/home/index.html.twig',
      'templates/admin/dashboard.html.twig',
    ]) {
      expect(await diagnose(rel, readFileSync(path.join(fixtureRoot, rel), 'utf8')), rel).toEqual([]);
    }
  });

  it('ignore les noms dynamiques et, en PHP, les chaînes qui ne finissent pas par .twig', async () => {
    expect(await diagnose('templates/x.html.twig', '{% include "x/#{y}.twig" %}{% include \'x/\' ~ y %}')).toEqual([]);
    expect(await diagnose('src/X.php', "<?php $pdf->render('invoice');")).toEqual([]);
    expect(await diagnose('src/X.php', "<?php $this->render('nope.html.twig');")).toHaveLength(1);
  });

  it('namespace inconnu : signalé seulement si vendor/ a pu être lu', async () => {
    const text = "{% include '@Inconnu/x.html.twig' %}";
    expect(await diagnose('templates/x.html.twig', text, { vendorAvailable: false })).toEqual([]);
    const [d] = await diagnose('templates/x.html.twig', text, { vendorAvailable: true });
    expect(d?.message).toBe('Namespace Twig inconnu : « @Inconnu »');
    expect(d?.code).toBe('template-unknown-namespace');
  });
});
