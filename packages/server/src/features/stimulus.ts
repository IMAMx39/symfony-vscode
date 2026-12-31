// Stimulus et Live Components dans le HTML des templates Twig : complétion, définition et survol.
//   data-action="click->hello#greet"                 contrôleur et méthode (complétés ensemble)
//   data-hello-target="name"                         static targets
//   data-hello-greeting-value, -loading-class, -…-outlet   noms d'attributs (static values, classes, outlets)
//   stimulus_action('hello', 'greet'), stimulus_target('hello', 'name'), stimulus_controller('hello', {greeting: …})
//   data-model="debounce(300)|query"                 #[LiveProp(writable: …)] du composant du template
//   data-live-action-param="save", live_action('save')    #[LiveAction]
// Le HTML est du contenu pour la grammaire Twig : il est analysé sur le texte, autour du curseur.
// Pas de diagnostic : contrôleurs tiers, membres hérités et noms calculés ne sont pas tous connus.

import { type CompletionItem, CompletionItemKind, type Hover, InsertTextFormat, type LocationLink, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import type { SourceLocation } from '../index/routeIndex';
import type { TwigComponent } from '../index/componentIndex';
import type { ParsedDocument } from '../parsing/documents';
import { offsetAt, positionAt } from '../parsing/twigScan';
import type { StimulusController } from '../sources/assets/assets';
import { type StimulusMember, type StimulusSource, type StimulusValue, parseStimulusSource } from '../sources/assets/stimulusSource';
import type { AssetCatalog } from './symfonyContext';
import { FILE_START, type TwigContext, documentTemplateNames, link } from './twigContext';

export interface StimulusContext extends TwigContext {
  assets(): Promise<AssetCatalog>;
}

/** Actions du contrôleur `live` (symfony/ux-live-component) utilisables dans data-action. */
const LIVE_METHODS = ['action', 'emit', 'emitUp', 'emitSelf', '$render', 'update'];
/** Au-delà, la balise ouvrante n'est plus cherchée. */
const MAX_TAG = 5000;

// ---------------------------------------------------------------------------------------------
// Contexte du curseur

type StimulusCursor =
  | { kind: 'attribute-name'; tag: string; start: number; end: number; hasValue: boolean }
  | { kind: 'action'; start: number; end: number }
  | { kind: 'target'; controller: string; start: number; end: number }
  | { kind: 'method'; controller: string; start: number; end: number }
  | { kind: 'value-key'; controller: string; start: number; end: number }
  | { kind: 'model'; start: number; end: number }
  | { kind: 'live-action'; start: number; end: number };

function extend(text: string, from: number, chars: RegExp): number {
  let end = from;
  while (end < text.length && chars.test(text[end]!)) end++;
  return end;
}

/** Nom Stimulus d'un contrôleur écrit dans une fonction Twig (`admin/user_list` → `admin--user-list`). */
function normalizeController(name: string): string {
  return name.replace(/^@/, '').replaceAll('_', '-').replaceAll('/', '--');
}

function kebab(name: string): string {
  return name.replace(/([A-Z])/g, (c) => `-${c.toLowerCase()}`);
}

/** Arguments des fonctions Twig de StimulusBundle et de LiveComponent, chaîne ouverte au curseur. */
function twigFunctionCursor(text: string, offset: number): StimulusCursor | undefined {
  const before = text.slice(Math.max(0, offset - 500), offset);
  const second = /\bstimulus_(action|target)\(\s*(['"])([^'"]*)\2\s*,\s*(['"])([^'"]*)$/.exec(before);
  if (second) {
    const typed = second[1] === 'target' ? /\S*$/.exec(second[5]!)![0] : second[5]!;
    return {
      kind: second[1] === 'target' ? 'target' : 'method',
      controller: normalizeController(second[3]!),
      start: offset - typed.length,
      end: extend(text, offset, /[\w$-]/),
    };
  }
  const live = /\blive_action\(\s*(['"])([^'"]*)$/.exec(before);
  if (live) return { kind: 'live-action', start: offset - live[2]!.length, end: extend(text, offset, /\w/) };
  const values = /\bstimulus_controller\(\s*(['"])([^'"]*)\1\s*,\s*\{([^{}]*)$/.exec(before);
  if (values) {
    const key = /(?:^|,)\s*['"]?([\w-]*)$/.exec(values[3]!.replace(/'[^']*'|"[^"]*"/g, (s) => '_'.repeat(s.length)));
    if (key) {
      const typed = /[\w-]*$/.exec(before)![0];
      return { kind: 'value-key', controller: normalizeController(values[2]!), start: offset - typed.length, end: extend(text, offset, /[\w-]/) };
    }
  }
  return undefined;
}

/** Position dans une balise HTML ouvrante : nom d'attribut, ou valeur d'un attribut data-*. */
function htmlCursor(text: string, offset: number): StimulusCursor | undefined {
  const from = Math.max(0, offset - MAX_TAG);
  let open = -1;
  for (const m of text.slice(from, offset).matchAll(/<(?=[A-Za-z])/g)) open = from + m.index;
  if (open < 0) return undefined;
  const tag = /^[\w:-]+/.exec(text.slice(open + 1, open + 200))![0];
  if (offset <= open + 1 + tag.length) return undefined;

  let quote = '';
  let attribute = '';
  let valueStart = 0;
  for (let i = open + 1 + tag.length; i < offset; i++) {
    const c = text[i]!;
    if (c === '{' && '{%#'.includes(text[i + 1] ?? ' ')) {
      const close = text.indexOf(text[i + 1] === '{' ? '}}' : `${text[i + 1]}}`, i + 2);
      if (close < 0 || close + 2 > offset) return undefined; // dans une directive Twig
      i = close + 1;
    } else if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
      attribute = /([\w:.@-]+)\s*=\s*$/.exec(text.slice(open, i))?.[1] ?? '';
      valueStart = i + 1;
    } else if (c === '>') return undefined;
  }

  if (!quote) {
    const typed = /(?:^|\s)([\w-]*)$/.exec(text.slice(open + 1 + tag.length, offset))?.[1];
    if (typed === undefined) return undefined;
    const end = extend(text, offset, /[\w-]/);
    return { kind: 'attribute-name', tag, start: offset - typed.length, end, hasValue: /^\s*=/.test(text.slice(end, end + 20)) };
  }

  const value = text.slice(valueStart, offset);
  if (attribute === 'data-action') {
    // `événement->contrôleur#méthode:options`, séparés par des espaces.
    const descriptor = /\S*$/.exec(value)![0];
    const arrow = descriptor.lastIndexOf('->');
    const typed = arrow < 0 ? descriptor : descriptor.slice(arrow + 2);
    if (typed.includes(':') || typed.includes('@')) return undefined;
    return { kind: 'action', start: offset - typed.length, end: extend(text, offset, /[\w$#-]/) };
  }
  if (attribute === 'data-model' || attribute === 'data-live-action-param') {
    // `modificateur(valeur)|nom` : le nom suit le dernier `|`.
    const typed = /[^\s|]*$/.exec(value)![0];
    if (typed.includes('(')) return undefined;
    return { kind: attribute === 'data-model' ? 'model' : 'live-action', start: offset - typed.length, end: extend(text, offset, /[\w.]/) };
  }
  const target = /^data-(.+)-target$/.exec(attribute);
  if (target) return { kind: 'target', controller: target[1]!, start: offset - /\S*$/.exec(value)![0].length, end: extend(text, offset, /[\w-]/) };
  return undefined;
}

function cursorAt(doc: ParsedDocument, position: Position): StimulusCursor | undefined {
  if (doc.grammar !== 'twig') return undefined;
  const offset = offsetAt(doc.text, position);
  return twigFunctionCursor(doc.text, offset) ?? htmlCursor(doc.text, offset);
}

// ---------------------------------------------------------------------------------------------
// Contrôleurs et composant live

async function readController(ctx: StimulusContext, controller: StimulusController | undefined): Promise<StimulusSource | undefined> {
  if (!controller?.file) return undefined;
  try {
    return parseStimulusSource(await ctx.readText(controller.file));
  } catch {
    return undefined;
  }
}

/** Contrôleurs nommés dans le document (data-controller, stimulus_controller()). */
function documentControllers(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/\bdata-controller\s*=\s*(["'])(.*?)\1/g)) for (const n of m[2]!.split(/\s+/)) if (n) names.add(n);
  for (const m of text.matchAll(/\bstimulus_controller\(\s*(["'])([^"']+)\1/g)) names.add(normalizeController(m[2]!));
  return names;
}

/** Contrôleurs du projet, ceux du document d'abord. */
async function orderedControllers(ctx: StimulusContext, doc: ParsedDocument): Promise<Array<{ controller: StimulusController; used: boolean }>> {
  const used = documentControllers(doc.text);
  const all = (await ctx.assets()).controllers.map((controller) => ({ controller, used: used.has(controller.name) }));
  return [...all.filter((c) => c.used), ...all.filter((c) => !c.used)];
}

/** Composant live dont ce document est le template. */
function liveComponent(ctx: StimulusContext, doc: ParsedDocument): TwigComponent | undefined {
  for (const name of documentTemplateNames(ctx, doc)) {
    const component = ctx.components.forTemplate(name);
    if (component?.class?.live) return component;
  }
  return undefined;
}

interface Model {
  name: string;
  type?: string;
  location?: SourceLocation;
}

function models(component: TwigComponent): Model[] {
  return (component.class?.live?.props ?? []).flatMap((p) => {
    const at = p.location ? { location: p.location } : {};
    return [
      ...(p.writable ? [{ name: p.field, ...(p.type ? { type: p.type } : {}), ...at }] : []),
      ...p.paths.map((path) => ({ name: `${p.field}.${path}`, ...at })),
    ];
  });
}

function valueDetail(value: StimulusValue): string {
  return [value.type, value.default === undefined ? undefined : `= ${value.default}`].filter(Boolean).join(' ');
}

interface AttributeEntry {
  name: string;
  detail: string;
  file?: string;
  at?: StimulusMember;
}

/** Attributs `data-<contrôleur>-…` déclarés par un contrôleur. */
function controllerAttributes(controller: StimulusController, source: StimulusSource): AttributeEntry[] {
  const file = controller.file ? { file: controller.file } : {};
  const prefix = `data-${controller.name}`;
  return [
    ...(source.targets.length > 0 ? [{ name: `${prefix}-target`, detail: source.targets.map((t) => t.name).join(' | '), ...file, at: source.targets[0]! }] : []),
    ...source.values.map((v) => ({ name: `${prefix}-${kebab(v.name)}-value`, detail: valueDetail(v), ...file, at: v })),
    ...source.classes.map((c) => ({ name: `${prefix}-${kebab(c.name)}-class`, detail: 'class', ...file, at: c })),
    ...source.outlets.map((o) => ({ name: `${prefix}-${o.name}-outlet`, detail: 'outlet', ...file, at: o })),
  ];
}

// ---------------------------------------------------------------------------------------------
// Complétion

function rangeOf(doc: ParsedDocument, cursor: { start: number; end: number }): Range {
  return { start: positionAt(doc.text, cursor.start), end: positionAt(doc.text, cursor.end) };
}

async function attributeItems(ctx: StimulusContext, doc: ParsedDocument, cursor: StimulusCursor & { kind: 'attribute-name' }): Promise<CompletionItem[] | null> {
  // Seulement quand un attribut data-… est tapé : ailleurs, props de `<twig:X>` et HTML gardent la main.
  const typed = doc.text.slice(cursor.start, cursor.end);
  if (!/^(?:d|da|dat|data|data-[\w-]*)$/.test(typed)) return null;
  const controllers = await orderedControllers(ctx, doc);
  const live = liveComponent(ctx, doc);
  const entries: AttributeEntry[] = [];
  if (controllers.length > 0) entries.push({ name: 'data-controller', detail: 'Stimulus' });
  if (controllers.length > 0 || live) entries.push({ name: 'data-action', detail: 'Stimulus' });
  if (live) {
    entries.push({ name: 'data-model', detail: live.name }, { name: 'data-live-action-param', detail: live.name });
    const args = new Set(live.class!.live!.actions.flatMap((a) => a.args));
    for (const arg of args) entries.push({ name: `data-live-${kebab(arg)}-param`, detail: 'LiveArg' });
  }
  const used = controllers.filter((c) => c.used);
  for (const { controller } of used.length > 0 ? used : controllers) {
    const source = await readController(ctx, controller);
    if (source) entries.push(...controllerAttributes(controller, source));
  }
  if (entries.length === 0) return null;
  const range = rangeOf(doc, cursor);
  return entries.map((e, i) => ({
    label: e.name,
    kind: CompletionItemKind.Property,
    detail: e.detail,
    sortText: String(i).padStart(4, '0'),
    ...(cursor.hasValue ? {} : { insertTextFormat: InsertTextFormat.Snippet }),
    textEdit: { range, newText: cursor.hasValue ? e.name : `${e.name}="$1"` },
  }));
}

export async function stimulusCompletion(ctx: StimulusContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const cursor = cursorAt(doc, position);
  if (!cursor) return null;
  if (cursor.kind === 'attribute-name') return attributeItems(ctx, doc, cursor);
  const range = rangeOf(doc, cursor);
  const items: CompletionItem[] = [];
  const add = (label: string, kind: CompletionItemKind, detail: string) =>
    items.push({ label, kind, detail, sortText: String(items.length).padStart(4, '0'), textEdit: { range, newText: label } });

  if (cursor.kind === 'action') {
    if (liveComponent(ctx, doc)) for (const m of LIVE_METHODS) add(`live#${m}`, CompletionItemKind.Method, 'Live Component');
    for (const { controller } of await orderedControllers(ctx, doc)) {
      for (const m of (await readController(ctx, controller))?.methods ?? []) add(`${controller.name}#${m.name}`, CompletionItemKind.Method, controller.name);
    }
  } else if (cursor.kind === 'model' || cursor.kind === 'live-action') {
    const component = liveComponent(ctx, doc);
    if (!component) return null;
    if (cursor.kind === 'model') for (const m of models(component)) add(m.name, CompletionItemKind.Property, m.type ?? component.name);
    else for (const a of component.class!.live!.actions) add(a.name, CompletionItemKind.Method, `${component.name}::${a.name}(${a.args.join(', ')})`);
  } else {
    const controller = (await ctx.assets()).controllers.find((c) => c.name === cursor.controller);
    const source = await readController(ctx, controller);
    if (!source) return null;
    if (cursor.kind === 'method') for (const m of source.methods) add(m.name, CompletionItemKind.Method, cursor.controller);
    else if (cursor.kind === 'target') for (const t of source.targets) add(t.name, CompletionItemKind.Field, cursor.controller);
    else for (const v of source.values) add(v.name, CompletionItemKind.Property, valueDetail(v));
  }
  return items.length > 0 ? items : null;
}

// ---------------------------------------------------------------------------------------------
// Définition et survol

interface Resolved {
  range: Range;
  title: string;
  detail?: string;
  file?: string;
  at?: StimulusMember | SourceLocation;
}

async function resolve(ctx: StimulusContext, doc: ParsedDocument, position: Position): Promise<Resolved | undefined> {
  const cursor = cursorAt(doc, position);
  if (!cursor) return undefined;
  const name = doc.text.slice(cursor.start, cursor.end);
  if (name === '') return undefined;
  const range = rangeOf(doc, cursor);

  if (cursor.kind === 'model' || cursor.kind === 'live-action') {
    const component = liveComponent(ctx, doc);
    if (!component) return undefined;
    const model = cursor.kind === 'model' ? models(component).find((m) => m.name === name) : undefined;
    const action = cursor.kind === 'live-action' ? component.class!.live!.actions.find((a) => a.name === name) : undefined;
    const location = model?.location ?? action?.location;
    if (!location) return undefined;
    const title = model ? `${component.name}::$${name}` : `${component.name}::${name}(${action!.args.join(', ')})`;
    return { range, title, detail: model ? `#[LiveProp]${model.type ? ` ${model.type}` : ''}` : '#[LiveAction]', file: location.path, at: location };
  }

  const { controllers } = await ctx.assets();
  if (cursor.kind === 'attribute-name') {
    if (!name.startsWith('data-')) return undefined;
    // Le nom d'un contrôleur peut préfixer celui d'un autre : le plus long d'abord.
    for (const controller of controllers.filter((c) => name.startsWith(`data-${c.name}-`)).sort((a, b) => b.name.length - a.name.length)) {
      const source = await readController(ctx, controller);
      const entry = source ? controllerAttributes(controller, source).find((e) => e.name === name) : undefined;
      if (entry?.file) return { range, title: name, detail: entry.detail, file: entry.file, ...(entry.at ? { at: entry.at } : {}) };
    }
    return undefined;
  }

  const [controllerName, member] = cursor.kind === 'action' ? (name.split('#') as [string, string | undefined]) : [cursor.controller, name];
  const controller = controllers.find((c) => c.name === controllerName);
  const source = await readController(ctx, controller);
  if (!controller?.file || !source) return undefined;
  const list = cursor.kind === 'target' ? source.targets : cursor.kind === 'value-key' ? source.values : source.methods;
  const at = list.find((m) => m.name === member);
  // Contrôleur connu, méthode inconnue (héritée…) : le fichier du contrôleur.
  if (!at) return cursor.kind === 'action' || cursor.kind === 'method' ? { range, title: controllerName, file: controller.file } : undefined;
  const detail = cursor.kind === 'value-key' ? valueDetail(at) : undefined;
  return { range, title: `${controllerName}#${at.name}`, ...(detail ? { detail } : {}), file: controller.file, at };
}

export async function stimulusDefinition(ctx: StimulusContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const found = await resolve(ctx, doc, position);
  if (!found?.file) return null;
  const at = found.at;
  return [link(found.range, found.file, at ? { path: found.file, line: at.line, character: at.character } : FILE_START)];
}

export async function stimulusHover(ctx: StimulusContext, doc: ParsedDocument, position: Position): Promise<Hover | null> {
  const found = await resolve(ctx, doc, position);
  if (!found?.file) return null;
  const file = found.file.slice(ctx.projectRoot.length + 1).replaceAll('\\', '/');
  const lines = [`**${found.title}**`, ...(found.detail ? ['', `\`${found.detail}\``] : []), '', `_${file}_`];
  return { contents: { kind: MarkupKind.Markdown, value: lines.join('\n') }, range: found.range };
}
