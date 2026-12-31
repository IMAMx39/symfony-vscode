import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MarkupContent, TextEdit } from 'vscode-languageserver';
import { type StimulusContext, stimulusCompletion, stimulusDefinition, stimulusHover } from '../../src/features/stimulus';
import { UsageIndex } from '../../src/index/usageIndex';
import { ProjectState } from '../../src/project/projectState';
import { DEFAULT_SETTINGS } from '../../src/project/settings';
import { uriToPath } from '../../src/project/uri';
import { doc, fixtureRoot, testParsers, withCursor } from '../helpers';

const PAGE = 'templates/x/new.html.twig';
const LIVE = 'templates/components/ProductSearch.html.twig';
let ctx: StimulusContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const project = new ProjectState({ root: fixtureRoot, frameworkBundleConstraint: '7.4.*' }, { ...DEFAULT_SETTINGS });
  await project.rebuildTemplates();
  await project.rebuildTwig(parsers);
  ctx = {
    parsers,
    projectRoot: fixtureRoot,
    templates: project.templates,
    usages: new UsageIndex(),
    callables: project.callables,
    components: project.components,
    globals: [],
    readText: (file) => readFile(file, 'utf8'),
    assets: project.symfonyContext(parsers).assets,
  };
});

function cursor(marked: string) {
  if (!marked.includes('‸')) return withCursor(marked);
  const { position } = withCursor(marked.replaceAll('|', '¦').replace('‸', '|'));
  return { text: marked.replace('‸', ''), position };
}
async function complete(marked: string, file = PAGE) {
  const { text, position } = cursor(marked);
  return stimulusCompletion(ctx, await doc(file, text), position);
}
const labels = async (marked: string, file = PAGE) => (await complete(marked, file))?.map((i) => i.label) ?? null;
async function define(marked: string, file = PAGE) {
  const { text, position } = cursor(marked);
  const links = await stimulusDefinition(ctx, await doc(file, text), position);
  return links?.map((l) => `${path.relative(fixtureRoot, uriToPath(l.targetUri)).split(path.sep).join('/')}:${l.targetRange.start.line + 1}`) ?? null;
}
async function hover(marked: string, file = PAGE) {
  const { text, position } = cursor(marked);
  return ((await stimulusHover(ctx, await doc(file, text), position))?.contents as MarkupContent | undefined)?.value ?? null;
}

const HELLO = 'assets/controllers/hello_controller.js';
const SEARCH = 'src/Twig/Components/ProductSearch.php';

describe('Stimulus : complétion', () => {
  it('data-action : contrôleur#méthode, après l’événement, plusieurs actions', async () => {
    expect(await labels('<b data-action="|">')).toEqual(['hello#greet', 'hello#clear']);
    expect(await labels('<b data-action="click->|">')).toEqual(['hello#greet', 'hello#clear']);
    expect(await labels('<b\n  data-action="a->b#c keyup.enter@window->hel|')).toEqual(['hello#greet', 'hello#clear']);
    const [item] = (await complete('<b data-action="click->hello#gr|eet:prevent">'))!;
    expect(item!.textEdit).toEqual({ range: { start: { line: 0, character: 23 }, end: { line: 0, character: 34 } }, newText: 'hello#greet' });
    expect(await labels('<b data-action="click->hello#greet:pre|vent">')).toBeNull();
  });

  it('data-<contrôleur>-target et fonctions Twig', async () => {
    expect(await labels('<i data-hello-target="|">')).toEqual(['name', 'output']);
    expect(await labels('<i data-hello-target="name o|">')).toEqual(['name', 'output']);
    expect(await labels('<i data-nope-target="|">')).toBeNull();
    expect(await labels("<b {{ stimulus_action('hello', '|') }}>")).toEqual(['greet', 'clear']);
    expect(await labels("<b {{ stimulus_target('hello', '|') }}>")).toEqual(['name', 'output']);
    expect(await labels("<b {{ stimulus_controller('hello', {|}) }}>")).toEqual(['greeting', 'maxLength']);
    expect(await labels("<b {{ stimulus_controller('hello', {greeting: 'a, b', |}) }}>")).toEqual(['greeting', 'maxLength']);
    expect(await labels("<b {{ stimulus_controller('hello', {greeting: |}) }}>")).toBeNull();
  });

  it('noms d’attributs : seulement sur data-…, ceux des contrôleurs du document', async () => {
    const all = (await labels('<div data-controller="hello" data-|>'))!;
    expect(all).toEqual([
      'data-controller',
      'data-action',
      'data-hello-target',
      'data-hello-greeting-value',
      'data-hello-max-length-value',
      'data-hello-loading-class',
      'data-hello-admin--user-list-outlet',
    ]);
    const item = (await complete('<div data-controller="hello" data-hello-t|>'))!.find((i) => i.label === 'data-hello-target')!;
    expect((item.textEdit as TextEdit).newText).toBe('data-hello-target="$1"');
    const named = (await complete('<div data-controller="hello" data-hello-t|="x">'))!.find((i) => i.label === 'data-hello-target')!;
    expect((named.textEdit as TextEdit).newText).toBe('data-hello-target');
    expect(await labels('<div |>')).toBeNull();
    expect(await labels('<div class="data-|">')).toBeNull();
    expect(await labels('<div>data-|')).toBeNull();
    expect(await labels('<div {{ x|data-‸ }}>')).toBeNull();
  });

  it('une valeur précédente avec `->` ou du Twig ne ferme pas la balise', async () => {
    expect(await labels('<b data-action="click->hello#greet" title="{{ path("x") }}" data-hello-target="|">')).toEqual(['name', 'output']);
  });
});

describe('Live Components', () => {
  it('data-model : propriétés writable et chemins, après un modificateur', async () => {
    expect(await labels('<input data-model="|">', LIVE)).toEqual(['query', 'product.name', 'product.price.amount']);
    expect(await labels('<input data-model="debounce(300)|qu‸">', LIVE)).toEqual(['query', 'product.name', 'product.price.amount']);
    expect(await labels('<input data-model="debounce(3|')).toBeNull();
    expect(await labels('<input data-model="|">')).toBeNull(); // pas le template d'un composant live
  });

  it('actions : data-action, data-live-action-param, live_action(), arguments', async () => {
    expect((await labels('<b data-action="|">', LIVE))!.slice(0, 2)).toEqual(['live#action', 'live#emit']);
    expect(await labels('<b data-live-action-param="|">', LIVE)).toEqual(['save', 'select']);
    expect(await labels("<b {{ live_action('|') }}>", LIVE)).toEqual(['save', 'select']);
    expect(await labels('<b data-|>', LIVE)).toEqual(expect.arrayContaining(['data-model', 'data-live-action-param', 'data-live-product-id-param', 'data-live-mode-param']));
  });
});

describe('définition et survol', () => {
  it('Stimulus', async () => {
    expect(await define('<b data-action="click->hello#gr|eet">')).toEqual([`${HELLO}:13`]);
    expect(await define('<b data-action="hel|lo#clear">')).toEqual([`${HELLO}:18`]);
    expect(await define('<b data-action="hello#in|herited">')).toEqual([`${HELLO}:1`]);
    expect(await define('<b data-action="nope#x|">')).toBeNull();
    expect(await define('<i data-hello-target="out|put">')).toEqual([`${HELLO}:4`]);
    expect(await define('<i data-hello-max-len|gth-value="3">')).toEqual([`${HELLO}:5`]);
    expect(await define("<b {{ stimulus_action('hello', 'gre|et') }}>")).toEqual([`${HELLO}:13`]);
    expect(await hover('<i data-hello-greeting-v|alue="x">')).toBe(`**data-hello-greeting-value**\n\n\`String = 'Bonjour'\`\n\n_${HELLO}_`);
  });

  it('Live Components', async () => {
    expect(await define('<input data-model="debounce(300)|que‸ry">', LIVE)).toEqual([`${SEARCH}:18`]);
    expect(await define('<input data-model="product.na|me">', LIVE)).toEqual([`${SEARCH}:21`]);
    expect(await define('<b data-live-action-param="sa|ve">', LIVE)).toEqual([`${SEARCH}:27`]);
    expect(await hover("<b {{ live_action('sel|ect') }}>", LIVE)).toBe(`**ProductSearch::select(productId, mode)**\n\n\`#[LiveAction]\`\n\n_${SEARCH}_`);
  });
});
