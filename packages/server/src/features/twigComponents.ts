// Composants Twig (Symfony UX) dans les templates :
//   - noms : `<twig:Alert>` / `</twig:Alert>`, `component('Alert')`, `{% component 'Alert' %}` ;
//   - props : attributs de `<twig:Alert message="…" :type="…">`.
// Complétion et définition (classe du composant et son template ; propriété ou `{% props %}`).
// La syntaxe HTML est du contenu pour la grammaire Twig : elle est analysée sur le texte.

import { type CompletionItem, CompletionItemKind, type Hover, type LocationLink, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import { t } from '../i18n';
import type { TwigComponent } from '../index/componentIndex';
import type { ParsedDocument } from '../parsing/documents';
import { stringNodeAt, stringNodeReference, unterminatedStringRange } from '../parsing/stringReferences';
import { offsetAt, positionAt, twigCursorContext } from '../parsing/twigScan';
import { type ComponentProp, parseTemplateProps } from '../sources/twig/components';
import { FILE_START, type TwigContext, link } from './twigContext';

const NAME_CHAR = /[\w:-]/;

const UNTERMINATED: RegExp[] = [/\bcomponent\s*\(\s*(['"])([^'"]*)$/, /\{%-?\s*component\s+(['"])([^'"]*)$/];

function rangeOf(text: string, start: number, end: number): Range {
  return { start: positionAt(text, start), end: positionAt(text, end) };
}

/** Chaîne nom de composant : premier argument de `component()` ou de `{% component %}`. */
function componentStringAt(doc: ParsedDocument, position: Position): Node | undefined {
  const str = stringNodeAt(doc, position);
  if (!str) return undefined;
  const parent = str.parent;
  if (parent?.type === 'tag_statement') {
    const tag = parent.namedChildren[0];
    return tag?.text === 'component' && parent.namedChildren[1]?.id === str.id ? str : undefined;
  }
  const argument = parent?.type === 'argument_value' ? parent.parent : undefined;
  const call = argument?.parent?.parent;
  if (call?.type !== 'function_call' || call.namedChildren[0]?.text !== 'component') return undefined;
  return argument!.parent!.namedChildren[0]?.id === argument!.id ? str : undefined;
}

/** Nom de `<twig:Nom` ou `</twig:Nom` qui contient l'offset. */
function htmlTagNameAt(text: string, offset: number): { name: string; start: number; end: number } | undefined {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const re = /<\/?twig:([\w:-]*)/g;
  re.lastIndex = lineStart;
  for (let m = re.exec(text); m && m.index <= offset; m = re.exec(text)) {
    const start = m.index + m[0].length - m[1]!.length;
    const end = start + m[1]!.length;
    if (offset >= start && offset <= end) return { name: m[1]!, start, end };
  }
  return undefined;
}

/** Balise `<twig:Nom …` ouverte au curseur (dans ses attributs) : nom, et attribut en cours. */
function openTagAt(text: string, offset: number): { component: string; attribute: { name: string; start: number; end: number } | undefined; present: Set<string> } | undefined {
  const open = text.lastIndexOf('<twig:', offset);
  if (open < 0) return undefined;
  const nameMatch = /^<twig:([\w:-]+)/.exec(text.slice(open, offset));
  if (!nameMatch) return undefined;
  // Attributs entre le nom et le curseur : pas de `>` hors guillemets, curseur hors valeur.
  let quote = '';
  const present = new Set<string>();
  const attrs = text.slice(open + nameMatch[0].length, offset);
  for (let i = 0; i < attrs.length; i++) {
    const c = attrs[i]!;
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return undefined;
  }
  if (quote) return { component: nameMatch[1]!, attribute: undefined, present };
  for (const m of attrs.matchAll(/(?:^|\s):?([\w-]+)\s*=/g)) present.add(m[1]!);
  const typed = /(?:^|\s)(:?)([\w-]*)$/.exec(attrs);
  if (!typed) return { component: nameMatch[1]!, attribute: undefined, present };
  let end = offset;
  while (end < text.length && /[\w-]/.test(text[end]!)) end++;
  return { component: nameMatch[1]!, attribute: { name: typed[2]!, start: offset - typed[2]!.length, end }, present };
}

/** Props d'un composant : propriétés publiques de la classe, ou `{% props %}` du template anonyme. */
async function componentProps(ctx: TwigContext, component: TwigComponent): Promise<{ props: ComponentProp[]; file?: string }> {
  if (component.class) return { props: component.class.props };
  const file = ctx.templates.resolve(component.template)[0]?.path;
  if (!file) return { props: [] };
  try {
    return { props: parseTemplateProps(file, await ctx.readText(file)), file };
  } catch {
    return { props: [] };
  }
}

function componentItems(ctx: TwigContext, range: Range): CompletionItem[] {
  return ctx.components.all().map((c) => ({
    label: c.name,
    kind: CompletionItemKind.Class,
    detail: c.class ? c.class.fqcn : t('anonymous — {0}', c.template),
    textEdit: { range, newText: c.name },
  }));
}

export async function componentCompletion(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  if (doc.grammar !== 'twig' || ctx.components.size === 0) return null;
  const str = componentStringAt(doc, position);
  const stringRange = str ? stringNodeReference(str).range : unterminatedStringRange(doc, position, UNTERMINATED);
  if (stringRange) return componentItems(ctx, stringRange);

  const offset = offsetAt(doc.text, position);
  if (twigCursorContext(doc.text, offset) !== undefined) return null; // dans une directive Twig
  const tagName = htmlTagNameAt(doc.text, offset);
  if (tagName) {
    let end = tagName.end;
    while (end < doc.text.length && NAME_CHAR.test(doc.text[end]!)) end++;
    return componentItems(ctx, rangeOf(doc.text, tagName.start, end));
  }
  const tag = openTagAt(doc.text, offset);
  const component = tag?.attribute ? ctx.components.get(tag.component) : undefined;
  if (!tag?.attribute || !component) return null;
  const { props } = await componentProps(ctx, component);
  const range = rangeOf(doc.text, tag.attribute.start, tag.attribute.end);
  return props
    .filter((p) => !tag.present.has(p.name))
    .map((p) => ({ label: p.name, kind: CompletionItemKind.Property, detail: t('prop of {0}', component.name), textEdit: { range, newText: p.name } }));
}

function componentLinks(ctx: TwigContext, component: TwigComponent, origin: Range): LocationLink[] {
  const links: LocationLink[] = [];
  if (component.class) links.push(link(origin, component.class.location.path, component.class.location));
  const template = ctx.templates.resolve(component.template)[0]?.path;
  if (template) links.push(link(origin, template, FILE_START));
  return links;
}

export async function componentDefinition(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  if (doc.grammar !== 'twig' || ctx.components.size === 0) return null;
  const str = componentStringAt(doc, position);
  if (str) {
    const ref = stringNodeReference(str);
    const component = ref.dynamic ? undefined : ctx.components.get(ref.name);
    return component ? componentLinks(ctx, component, ref.range) : null;
  }
  const offset = offsetAt(doc.text, position);
  const tagName = htmlTagNameAt(doc.text, offset);
  if (tagName) {
    const component = ctx.components.get(tagName.name);
    return component ? componentLinks(ctx, component, rangeOf(doc.text, tagName.start, tagName.end)) : null;
  }
  // Attribut d'une balise de composant : la prop.
  let end = offset;
  while (end < doc.text.length && /[\w-]/.test(doc.text[end]!)) end++;
  const tag = openTagAt(doc.text, end);
  const component = tag?.attribute ? ctx.components.get(tag.component) : undefined;
  if (!tag?.attribute || !component || tag.attribute.name === '') return null;
  const { props } = await componentProps(ctx, component);
  const prop = props.find((p) => p.name === tag.attribute!.name);
  if (!prop?.location) return null;
  return [link(rangeOf(doc.text, tag.attribute.start, tag.attribute.end), prop.location.path, prop.location)];
}

/** Survol d'un composant (`<twig:X>`, `component('x')`) : classe ou anonyme, template, props. */
export async function componentHover(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<Hover | null> {
  if (doc.grammar !== 'twig' || ctx.components.size === 0) return null;
  let found: { component: TwigComponent | undefined; range: Range } | undefined;
  const str = componentStringAt(doc, position);
  if (str) {
    const ref = stringNodeReference(str);
    found = { component: ref.dynamic ? undefined : ctx.components.get(ref.name), range: ref.range };
  } else {
    const tagName = htmlTagNameAt(doc.text, offsetAt(doc.text, position));
    if (tagName) found = { component: ctx.components.get(tagName.name), range: rangeOf(doc.text, tagName.start, tagName.end) };
  }
  if (!found?.component) return null;
  const { component } = found;
  const { props } = await componentProps(ctx, component);
  const lines = [`**${component.name}** (${t('component')})`, ''];
  lines.push(component.class ? t('Class: {0}', `\`${component.class.fqcn}\``) : t('Anonymous component'));
  lines.push('', t('Template: {0}', `\`${component.template}\``));
  if (props.length > 0) lines.push('', t('Props: {0}', props.map((p) => `\`${p.name}\``).join(', ')));
  return { contents: { kind: MarkupKind.Markdown, value: lines.join('\n') }, range: found.range };
}
