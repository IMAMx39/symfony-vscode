import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CompletionItem, MarkupContent } from 'vscode-languageserver';
import { translationCompletion } from '../../src/features/translationCompletion';
import { translationDefinition } from '../../src/features/translationDefinition';
import { translationDiagnostics } from '../../src/features/translationDiagnostics';
import { translationHover } from '../../src/features/translationHover';
import {
  type TranslationContext,
  findTranslationReferences,
  translationReferenceAt,
} from '../../src/features/translationReferences';
import { TranslationIndex } from '../../src/index/translationIndex';
import { pathToUri, uriToPath } from '../../src/project/uri';
import { readTranslationConfig } from '../../src/sources/translations/translationConfig';
import { discoverTranslationDirs, loadCatalogueFiles } from '../../src/sources/translations/translationFiles';
import { doc, fixtureRoot, fixtureVendor, testParsers, withCursor } from '../helpers';

let ctx: TranslationContext;
beforeAll(async () => {
  const config = await readTranslationConfig(fixtureRoot, (n) => (n === 'app.default_locale' ? 'fr' : undefined));
  const locales = { defaultLocale: config.defaultLocale ?? 'en', fallbacks: config.fallbacks };
  const files = await loadCatalogueFiles(await discoverTranslationDirs(fixtureRoot, config), locales);
  ctx = { parsers: await testParsers(), translations: TranslationIndex.build(files, locales), projectRoot: fixtureRoot };
});

const PHP = 'src/X.php';
const TWIG = 'templates/x.html.twig';

async function at(fileName: string, code: string) {
  const { text, position } = withCursor(code);
  return { d: await doc(fileName, text), position };
}

async function refAt(fileName: string, code: string) {
  const { d, position } = await at(fileName, code);
  const ref = translationReferenceAt(ctx.parsers, d, position);
  if (ref?.dynamic) return 'dynamique';
  return ref ? [ref.kind, ref.name, ref.domain ?? null] : null;
}

describe('références PHP', () => {
  it.each([
    ["$this->translator->trans('home.ti|tle');", ['key', 'home.title', 'messages']],
    ["$t->trans('k|', [], 'admin');", ['key', 'k', 'admin']],
    ["$t->trans('k', [], 'adm|in');", ['domain', 'admin', null]],
    ["$t->trans('k|', domain: 'emails');", ['key', 'k', 'emails']],
    ["$t->trans(domain: 'emails', id: 'k|');", ['key', 'k', 'emails']],
    ["$t?->trans('k|', [], null);", ['key', 'k', 'messages']],
    ["$t->trans('k|', [], $domain);", ['key', 'k', null]],
    ["$t->trans(\"a.{$x}|\");", 'dynamique'],
    ["new TranslatableMessage('contact.suc|cess', ['%name%' => 'x'], 'messages');", ['key', 'contact.success', 'messages']],
    ["new \\Symfony\\Component\\Translation\\TranslatableMessage('k|');", ['key', 'k', 'messages']],
    ["t('cart.ite|ms', ['count' => 2]);", ['key', 'cart.items', 'messages']],
    ["t(message: 'k|', domain: 'admin');", ['key', 'k', 'admin']],
    ["$message->trans($translator|);", null],
    ["$this->render('k|');", null],
    ["other('k|');", null],
  ])('%s', async (code, expected) => {
    expect(await refAt(PHP, `<?php ${code}`)).toEqual(expected);
  });
});

describe('références Twig', () => {
  it.each([
    ["{{ 'home.ti|tle'|trans }}", ['key', 'home.title', 'messages']],
    ["{{ \"k|\"|trans }}", ['key', 'k', 'messages']],
    ["{{ 'k|'|trans({}, 'admin') }}", ['key', 'k', 'admin']],
    // (le curseur est le premier « | » : le domaine du filtre est testé via t() et le tag)
    ["{{ t('k', {}, 'adm|in') }}", ['domain', 'admin', null]],
    ["{{ 'k|'|trans(domain='admin') }}", ['key', 'k', 'admin']],
    ["{{ 'k|'|trans|upper }}", ['key', 'k', 'messages']],
    ["{% set x = 'k|'|trans %}", ['key', 'k', 'messages']],
    ["{{ form_label(f, 'k|'|trans) }}", ['key', 'k', 'messages']],
    ["{{ 'k|'|upper|trans }}", null],
    ["{{ 'k|'|trans({}, domain) }}", ['key', 'k', null]],
    ["{{ t('nav.bl|og') }}", ['key', 'nav.blog', 'messages']],
    ["{{ t('k|', {}, 'admin') }}", ['key', 'k', 'admin']],
    ["{% trans %}Welcome to| %site%{% endtrans %}", ['key', 'Welcome to %site%', 'messages']],
    ["{% trans with {'%site%': 'x'} from 'admin' %}\n  Hel|lo\n{% endtrans %}", ['key', 'Hello', 'admin']],
    ["{% trans from 'adm|in' %}Hello{% endtrans %}", ['domain', 'admin', null]],
    ["{% trans %}100%% sû|r{% endtrans %}", ['key', '100% sûr', 'messages']],
    ["{% trans_default_domain 'adm|in' %}", ['domain', 'admin', null]],
    ["{{ path('k|') }}", null],
  ])('%s', async (code, expected) => {
    expect(await refAt(TWIG, code)).toEqual(expected);
  });

  it('{% trans_default_domain %} s’applique au filtre trans et au tag trans, pas à t()', async () => {
    const code = "{% trans_default_domain 'admin' %}\n{{ 'a'|trans }}{{ 'b'|trans({}, 'emails') }}{% trans %}c{% endtrans %}{{ t('d') }}";
    const refs = findTranslationReferences(ctx.parsers, await doc(TWIG, code));
    expect(refs.filter((r) => r.kind === 'key').map((r) => [r.name, r.domain])).toEqual([
      ['a', 'admin'],
      ['b', 'emails'],
      ['c', 'admin'],
      ['d', 'messages'],
    ]);
  });

  it('domaine par défaut dynamique : domaine inconnu', async () => {
    const refs = findTranslationReferences(ctx.parsers, await doc(TWIG, "{% trans_default_domain dom %}{{ 'a'|trans }}"));
    expect(refs.map((r) => [r.kind, r.name, r.domain])).toEqual([['key', 'a', undefined]]);
  });

  it('plage du contenu de {% trans %}, espaces exclus', async () => {
    const refs = findTranslationReferences(ctx.parsers, await doc(TWIG, '{% trans %}\n    Bonjour à tous\n{% endtrans %}'));
    expect(refs[0]?.range).toEqual({ start: { line: 1, character: 4 }, end: { line: 1, character: 18 } });
  });
});

describe('complétion', () => {
  async function complete(fileName: string, code: string): Promise<CompletionItem[] | null> {
    const { d, position } = await at(fileName, code);
    return translationCompletion(ctx, d, position);
  }

  it('clés du domaine messages, avec la traduction de la locale par défaut', async () => {
    const items = (await complete(TWIG, "{{ '|'|trans }}"))!;
    expect(items.map((i) => i.label)).toEqual([
      'Welcome to %site%',
      'cart.items',
      'contact.success',
      'home.english_only',
      'home.subtitle',
      'home.title',
      'nav.blog',
    ]);
    const title = items.find((i) => i.label === 'home.title')!;
    expect(title.detail).toBe('Bienvenue');
    expect((title.documentation as MarkupContent).value).toContain('Welcome');
    expect(title.textEdit).toEqual({ range: { start: { line: 0, character: 4 }, end: { line: 0, character: 4 } }, newText: 'home.title' });
    // Clé absente de la locale par défaut : la traduction d'une autre locale sert de détail.
    expect(items.find((i) => i.label === 'home.english_only')!.detail).toBe('Only in English (en)');
  });

  it('domaine explicite ou par défaut du template', async () => {
    expect((await complete(PHP, "<?php $t->trans('|', [], 'admin');"))!.map((i) => i.label)).toEqual([
      'dashboard.title',
      'dashboard.users',
    ]);
    const code = "{% trans_default_domain 'emails' %}{{ 'wel|'|trans }}";
    expect((await complete(TWIG, code))!.map((i) => i.label)).toEqual(['welcome.subject']);
  });

  it('domaine inconnu : les clés de tous les domaines, domaine en détail', async () => {
    const items = (await complete(PHP, "<?php $t->trans('|', [], $d);"))!;
    // (+ les domaines validators de symfony/form et security de security-core quand vendor/ est installé)
    expect(items.filter((i) => !/ — (validators|security)$/.test(i.detail!))).toHaveLength(10);
    expect(items.find((i) => i.label === 'dashboard.title')!.detail).toBe('Tableau de bord — admin');
  });

  it('domaines', async () => {
    const domains = ['admin', 'emails', 'messages', ...(fixtureVendor ? ['security', 'validators'] : [])];
    expect((await complete(PHP, "<?php $t->trans('k', [], '|');"))!.map((i) => i.label)).toEqual(domains);
    expect((await complete(TWIG, "{% trans_default_domain '|' %}"))!.map((i) => i.label)).toEqual(domains);
  });

  it('chaîne pas encore fermée', async () => {
    for (const code of ["<?php $this->translator->trans('ho|", "<?php new TranslatableMessage('|", "<?php return t('|"]) {
      const items = await complete(PHP, code);
      expect(items?.map((i) => i.label), code).toContain('home.title');
    }
  });

  it('rien hors contexte', async () => {
    expect(await complete(PHP, "<?php $this->render('|');")).toBeNull();
    expect(await complete(TWIG, "{{ '|' }}")).toBeNull();
  });
});

describe('définition', () => {
  async function define(fileName: string, code: string) {
    const { d, position } = await at(fileName, code);
    return translationDefinition(ctx, d, position);
  }
  // uriToPath : `file:///home/…` (Linux) comme `file:///e%3A/…` (Windows).
  const rel = (uri: string) => path.relative(fixtureRoot, uriToPath(uri)).replaceAll('\\', '/');

  it('clé : une cible par locale, la locale par défaut d’abord', async () => {
    const links = (await define(TWIG, "{{ 'home.ti|tle'|trans }}"))!;
    expect(links.map((l) => [rel(l.targetUri), l.targetRange.start.line, l.targetRange.start.character])).toEqual([
      ['translations/messages.fr.yaml', 1, 4],
      ['translations/messages.en.xlf', 4, 12],
    ]);
    expect(links[0]!.originSelectionRange).toEqual({ start: { line: 0, character: 4 }, end: { line: 0, character: 14 } });
  });

  it('XLIFF 2.0 et domaine du template', async () => {
    const links = (await define(TWIG, "{% trans_default_domain 'admin' %}{{ 'dashboard.ti|tle'|trans }}"))!;
    expect(links.map((l) => [rel(l.targetUri), l.targetRange.start.line])).toEqual([
      ['translations/admin.fr.xlf', 3],
      ['translations/admin.en.yaml', 1],
    ]);
  });

  it('domaine : catalogues de la locale par défaut', async () => {
    const links = (await define(PHP, "<?php $t->trans('k', [], 'messa|ges');"))!;
    expect(links.map((l) => rel(l.targetUri))).toEqual([
      'translations/messages+intl-icu.fr.yaml',
      'translations/messages.fr.yaml',
    ]);
    expect(links[0]!.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'translations/messages+intl-icu.fr.yaml')));
  });

  it('clé inconnue : rien', async () => {
    expect(await define(PHP, "<?php $t->trans('no|pe');")).toBeNull();
  });
});

describe('survol', () => {
  async function hover(fileName: string, code: string): Promise<string | undefined> {
    const { d, position } = await at(fileName, code);
    return (translationHover(ctx, d, position)?.contents as MarkupContent | undefined)?.value;
  }

  it('traductions par locale, la locale par défaut d’abord', async () => {
    const md = (await hover(PHP, "<?php $t->trans('home.ti|tle');"))!;
    expect(md).toContain('home.title');
    expect(md).toContain('messages');
    expect(md.indexOf('Bienvenue')).toBeGreaterThan(0);
    expect(md.indexOf('Bienvenue')).toBeLessThan(md.indexOf('Welcome'));
  });

  it('clé absente de la locale par défaut : signalé', async () => {
    expect(await hover(TWIG, "{{ 'home.english_o|nly'|trans }}")).toMatch(/absente.*fr/);
  });

  it('clé inconnue : rien', async () => {
    expect(await hover(TWIG, "{{ 'no|pe'|trans }}")).toBeUndefined();
  });
});

describe('diagnostics', () => {
  async function diagnose(fileName: string, text: string) {
    return translationDiagnostics(ctx, await doc(fileName, text));
  }

  it('clé absente de la locale par défaut', async () => {
    const text = "{{ 'home.title'|trans }}\n{{ 'home.english_only'|trans }}\n{{ 'nope'|trans({}, 'admin') }}";
    expect(await diagnose(TWIG, text)).toEqual([
      {
        severity: 2,
        range: { start: { line: 1, character: 4 }, end: { line: 1, character: 21 } },
        message: 'Traduction absente pour la locale par défaut « fr » : « home.english_only » (domaine messages)',
        source: 'symfony',
        code: 'translation-missing',
        data: { key: 'home.english_only', domain: 'messages' },
      },
      expect.objectContaining({
        range: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } },
        message: 'Traduction absente pour la locale par défaut « fr » : « nope » (domaine admin)',
      }),
    ]);
  });

  it('PHP : trans, TranslatableMessage et t()', async () => {
    const text = "<?php\n$t->trans('x1');\nnew TranslatableMessage('x2', [], 'emails');\nt('cart.items');";
    expect((await diagnose(PHP, text)).map((d) => d.range.start.line)).toEqual([1, 2]);
  });

  it('pas de diagnostic sans catalogue du domaine dans la locale par défaut, ni pour un domaine ou une clé dynamique', async () => {
    const text = [
      "{{ 'x'|trans({}, 'unknown_domain') }}",
      "{{ 'x'|trans({}, dom) }}",
      '{{ "a#{b}"|trans }}',
      "{{ ''|trans }}",
      '{% trans %}{% endtrans %}',
    ].join('\n');
    expect(await diagnose(TWIG, text)).toEqual([]);
  });

  it('les fichiers de la fixture sont sans diagnostic', async () => {
    for (const file of ['templates/admin/dashboard.html.twig', 'templates/home/about.html.twig', 'src/Service/WelcomeMessage.php']) {
      expect(await diagnose(file, readFileSync(path.join(fixtureRoot, file), 'utf8')), file).toEqual([]);
    }
  });
});
