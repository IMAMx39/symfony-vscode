import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTemplateReferences, templateReferenceAt } from '../../src/features/templateReferences';
import { doc, fixtureRoot, testParsers, withCursor } from '../helpers';

/** Nom du template référencé sous le curseur `|`, ou null. */
async function refAt(fileName: string, textWithCursor: string): Promise<string | null> {
  const { text, position } = withCursor(textWithCursor);
  const d = await doc(fileName, text);
  return templateReferenceAt(await testParsers(), d, position)?.name ?? null;
}
const php = (code: string) => refAt('src/X.php', `<?php\n${code}`);
const twig = (code: string) => refAt('templates/x.html.twig', code);

describe('contextes PHP', () => {
  it.each([
    ["$this->render('home/|index.html.twig');", 'home/index.html.twig'],
    ["$this->render('|');", ''],
    ['$this->render("ba|se.html.twig");', 'base.html.twig'],
    ["$this->renderView('a|.twig', []);", 'a.twig'],
    ["$this->renderBlock('a|.twig', 'b');", 'a.twig'],
    ["$this->renderBlockView('a|.twig', 'b');", 'a.twig'],
    ["$this->stream('a|.twig');", 'a.twig'],
    ["$twig->render('a|.twig');", 'a.twig'],
    ["$this?->render('a|.twig');", 'a.twig'],
    ["$this->render(view: 'a|.twig');", 'a.twig'],
    ["(new TemplatedEmail())->htmlTemplate('emails/w|.html.twig');", 'emails/w.html.twig'],
    ["$email->textTemplate('emails/w|.txt.twig');", 'emails/w.txt.twig'],
  ])('%s', async (code, expected) => {
    expect(await php(code)).toBe(expected);
  });

  it.each([
    ["#[Template('home/|about.html.twig')]\nfunction f() {}", 'home/about.html.twig'],
    ["#[Template(template: 'a|.twig')]\nfunction f() {}", 'a.twig'],
    ["#[\\Symfony\\Bridge\\Twig\\Attribute\\Template('a|.twig')]\nfunction f() {}", 'a.twig'],
    ["class C { #[Template('a|.twig')] public function f() {} }", 'a.twig'],
  ])('attribut %s', async (code, expected) => {
    expect(await php(code)).toBe(expected);
  });

  it.each([
    ["$this->render('a.twig', ['x' => 'y|']);"], // pas le premier argument
    ["$this->foo('a|.twig');"], // méthode inconnue
    ["render('a|.twig');"], // fonction, pas méthode
    ["$this->render('a' . $b|);"],
    ["$x = 'a|.twig';"],
    ["#[Route('/a|')]\nfunction f() {}"],
    ["#[Template(vars: ['a|'])]\nfunction f() {}"],
  ])('hors contexte : %s', async (code) => {
    expect(await php(code)).toBeNull();
  });
});

describe('contextes Twig', () => {
  it.each([
    ["{% extends 'ba|se.html.twig' %}", 'base.html.twig'],
    ['{% extends "ba|se.html.twig" %}', 'base.html.twig'],
    ["{% extends '|' %}", ''],
    ["{%- extends 'a|.twig' -%}", 'a.twig'],
    ["{% include 'a|.twig' %}", 'a.twig'],
    ["{% include 'a|.twig' with {x: 'y'} only %}", 'a.twig'],
    ["{% include 'a|.twig' ignore missing %}", 'a.twig'],
    ["{% embed 'a|.twig' %}{% endembed %}", 'a.twig'],
    ["{% import 'a|.twig' as m %}", 'a.twig'],
    ["{% from 'a|.twig' import m %}", 'a.twig'],
    ["{% use 'a|.twig' %}", 'a.twig'],
    ["{% form_theme form 'a|.twig' %}", 'a.twig'],
    ["{{ include('a|.twig') }}", 'a.twig'],
    ["{{ include('a|.twig', {x: 1}) }}", 'a.twig'],
    ["{{ source('a|.twig') }}", 'a.twig'],
    ["{% extends ['a.twig', 'b|.twig'] %}", 'b.twig'],
    ["{% extends c ? 'a|.twig' : 'b.twig' %}", 'a.twig'],
    ["{% if x %}\n  {% include 'a|.twig' %}\n{% endif %}", 'a.twig'],
    ["{# é🎉 #}{% include 'a|.twig' %}", 'a.twig'],
  ])('%s', async (code, expected) => {
    expect(await twig(code)).toBe(expected);
  });

  it.each([
    ["{% include 'a.twig' with {x: 'y|'} %}"],
    ["{{ 'a|.twig' }}"],
    ["{{ path('a|') }}"],
    ["{% block 'a|' %}{% endblock %}"],
    ["{{ include('a.twig', {x: 'y|'}) }}"],
  ])('hors contexte : %s', async (code) => {
    expect(await twig(code)).toBeNull();
  });
});

describe('findTemplateReferences', () => {
  it('renvoie les plages UTF-16 du contenu (sans les guillemets)', async () => {
    const d = await doc('templates/x.html.twig', "{# é🎉 #}{% include 'a.twig' %}");
    const [ref] = findTemplateReferences(await testParsers(), d);
    // « {# é🎉 #}{% include ' » = 21 unités UTF-16 (🎉 en compte 2)
    expect(ref?.range).toEqual({ start: { line: 0, character: 21 }, end: { line: 0, character: 27 } });
  });

  it('marque les noms dynamiques', async () => {
    const parsers = await testParsers();
    const t = await doc('templates/x.html.twig', '{% include "x/#{name}.twig" %}{% include \'x/\' ~ name %}');
    expect(findTemplateReferences(parsers, t).map((r) => r.dynamic)).toEqual([true]);
    const p = await doc('src/X.php', '<?php $this->render("x/$name.twig"); $this->render("x/y.twig");');
    expect(findTemplateReferences(parsers, p).map((r) => [r.name, r.dynamic])).toEqual([
      ['x/$name.twig', true],
      ['x/y.twig', false],
    ]);
  });

  it('trouve toutes les références des fichiers de la fixture', async () => {
    const parsers = await testParsers();
    const read = (rel: string) => readFileSync(path.join(fixtureRoot, rel), 'utf8');
    const names = async (rel: string) =>
      findTemplateReferences(parsers, await doc(rel, read(rel))).map((r) => r.name);

    expect(await names('templates/home/index.html.twig')).toEqual([
      'base.html.twig',
      'macros/forms.html.twig',
      'macros/forms.html.twig',
      'home/_hero.html.twig',
      'components/card.html.twig',
      'home/_hero.html.twig',
    ]);
    expect(await names('src/Controller/HomeController.php')).toEqual([
      'home/index.html.twig',
      'home/about.html.twig',
      'home/_hero.html.twig',
    ]);
    expect(await names('src/Controller/Admin/DashboardController.php')).toEqual(['@Admin/dashboard.html.twig']);
  });
});
