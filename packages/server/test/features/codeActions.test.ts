import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CodeAction, CreateFile, Diagnostic, TextDocumentEdit, TextEdit } from 'vscode-languageserver';
import { addTranslationActions, createTemplateAction } from '../../src/features/codeActions';
import { TemplateIndex } from '../../src/index/templateIndex';
import { TranslationIndex } from '../../src/index/translationIndex';
import { uriToPath } from '../../src/project/uri';
import { discoverTemplateRoots } from '../../src/sources/templateRoots';
import { readTranslationConfig } from '../../src/sources/translations/translationConfig';
import { discoverTranslationDirs, loadCatalogueFiles } from '../../src/sources/translations/translationFiles';
import { fixtureRoot } from '../helpers';

const diagnostic: Diagnostic = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: 'x' };
const rel = (uri: string) => path.relative(fixtureRoot, uriToPath(uri)).split(path.sep).join('/');

let templates: TemplateIndex;
let translations: TranslationIndex;
beforeAll(async () => {
  templates = await TemplateIndex.build((await discoverTemplateRoots(fixtureRoot)).roots);
  const config = await readTranslationConfig(fixtureRoot, (n) => (n === 'app.default_locale' ? 'fr' : undefined));
  const locales = { defaultLocale: config.defaultLocale ?? 'en', fallbacks: config.fallbacks };
  translations = TranslationIndex.build(await loadCatalogueFiles(await discoverTranslationDirs(fixtureRoot, config), locales), locales);
});

/** Fichier créé et contenu inséré par l'action. */
function created(action: CodeAction | undefined) {
  const changes = action?.edit?.documentChanges ?? [];
  const create = changes.find((c): c is CreateFile => 'kind' in c && c.kind === 'create');
  const edit = changes.find((c): c is TextDocumentEdit => 'textDocument' in c);
  return { title: action?.title, file: create && rel(create.uri), content: edit?.edits.map((e) => ('newText' in e ? e.newText : '')).join('') ?? '' };
}

describe('code action « Créer le template »', () => {
  const ctx = () => ({ templates, projectRoot: fixtureRoot });

  it('page : dans la racine du namespace, étend base.html.twig', () => {
    const action = createTemplateAction(ctx(), 'blog/list.html.twig', diagnostic);
    expect(created(action)).toEqual({
      title: 'Créer le template « templates/blog/list.html.twig »',
      file: 'templates/blog/list.html.twig',
      content: "{% extends 'base.html.twig' %}\n\n{% block body %}\n{% endblock %}\n",
    });
    expect(action).toMatchObject({ kind: 'quickfix', diagnostics: [diagnostic], isPreferred: true });
  });

  it('namespace du projet (@Admin), fragment (_x) et format non HTML : fichier vide pour les deux derniers', () => {
    expect(created(createTemplateAction(ctx(), '@Admin/stats.html.twig', diagnostic)).file).toBe('templates/admin/stats.html.twig');
    expect(created(createTemplateAction(ctx(), 'home/_card.html.twig', diagnostic))).toMatchObject({ file: 'templates/home/_card.html.twig', content: '' });
    expect(created(createTemplateAction(ctx(), 'emails/welcome.txt.twig', diagnostic)).content).toBe('');
  });

  it('namespace hors du projet (bundle) ou inconnu : pas d’action', () => {
    expect(createTemplateAction(ctx(), '@Inconnu/x.html.twig', diagnostic)).toBeUndefined();
    expect(createTemplateAction(ctx(), '../x.html.twig', diagnostic)).toBeUndefined();
  });
});

describe('code action « Ajouter la clé »', () => {
  const ctx = () => ({ translations, projectRoot: fixtureRoot, defaultPath: path.join(fixtureRoot, 'translations') });
  const readText = (file: string) => readFile(file, 'utf8');

  function edits(action: CodeAction): Array<[string, TextEdit]> {
    return Object.entries(action.edit?.changes ?? {}).flatMap(([uri, list]) => list.map((e): [string, TextEdit] => [rel(uri), e]));
  }

  it('une action par catalogue du projet dans la locale par défaut (YAML imbriqué, ICU)', async () => {
    const actions = await addTranslationActions(ctx(), 'home.intro', 'messages', diagnostic, readText);
    // Le catalogue simple d'abord, la variante ICU ensuite.
    expect(actions.map((a) => [a.title, a.isPreferred ?? false])).toEqual([
      ['Ajouter « home.intro » à translations/messages.fr.yaml', true],
      ['Ajouter « home.intro » à translations/messages+intl-icu.fr.yaml', false],
    ]);
    expect(edits(actions[0]!)).toEqual([
      ['translations/messages.fr.yaml', { range: { start: { line: 2, character: 40 }, end: { line: 2, character: 40 } }, newText: "\n    intro: '__home.intro'" }],
    ]);
  });

  it('XLIFF 2.0', async () => {
    const [action] = await addTranslationActions(ctx(), 'dashboard.stats', 'admin', diagnostic, readText);
    expect(action!.title).toBe('Ajouter « dashboard.stats » à translations/admin.fr.xlf');
    const [[file, edit]] = edits(action!) as [[string, TextEdit]];
    expect(file).toBe('translations/admin.fr.xlf');
    expect(edit.range.start).toEqual({ line: 14, character: 15 });
    expect(edit.newText).toContain('<unit id="');
    expect(edit.newText).toContain('<target>__dashboard.stats</target>');
  });

  it('domaine sans catalogue du projet (bundle) : création de translations/<domaine>.<locale>.yaml', async () => {
    const actions = await addTranslationActions(ctx(), 'This value is odd.', 'validators', diagnostic, readText);
    expect(actions.map(created)).toEqual([
      {
        title: 'Créer translations/validators.fr.yaml avec « This value is odd. »',
        file: 'translations/validators.fr.yaml',
        content: "'This value is odd.': '__This value is odd.'\n",
      },
    ]);
  });
});
