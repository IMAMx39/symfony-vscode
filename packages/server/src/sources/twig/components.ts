// Composants Symfony UX (symfony/ux-twig-component) :
//   - composants à classe : `#[AsTwigComponent]` / `#[AsLiveComponent]` (nom et template explicites
//     ou déduits de `twig_component.defaults`, comme TwigComponentPass) ;
//   - composants anonymes : templates de `anonymous_template_directory` (`Button/Primary.html.twig`
//     → `Button:Primary`, `Card/index.html.twig` → `Card`).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Node } from 'web-tree-sitter';
import { parse } from 'yaml';
import type { SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { isStringNode, stringNodeReference } from '../../parsing/stringReferences';
import { argument, arrayElements, phpArguments } from '../php/phpArguments';
import { fileScope } from '../php/phpNames';

export const UX_TWIG_COMPONENT = 'symfony/ux-twig-component';
const CONFIG_FILE = 'config/packages/twig_component.yaml';

export interface ComponentDefaults {
  /** Préfixe de namespace, avec `\` final. */
  namespace: string;
  templateDirectory: string;
  namePrefix: string;
}

export interface ComponentConfig {
  /** Le bundle est installé (ou requis, ou configuré). */
  enabled: boolean;
  /** Dossier des composants anonymes, relatif aux racines de templates, sans `/` final. */
  anonymousDirectory: string;
  defaults: ComponentDefaults[];
}

export interface ComponentProp {
  name: string;
  location?: SourceLocation;
}

/** `#[LiveProp]` : modifiable depuis le navigateur (`data-model`) si `writable`. */
export interface LiveProp extends ComponentProp {
  type?: string;
  /** Nom côté navigateur (`fieldName`), sinon celui de la propriété. */
  field: string;
  /** La propriété elle-même est modifiable. */
  writable: boolean;
  /** Chemins modifiables (`writable: ['title']` → `post.title`). */
  paths: string[];
}

/** `#[LiveAction]` et ses arguments `#[LiveArg]` (noms côté navigateur). */
export interface LiveAction extends ComponentProp {
  args: string[];
}

export interface ComponentClass {
  fqcn: string;
  /** Nom explicite de l'attribut. */
  name?: string;
  /** Template explicite de l'attribut. */
  template?: string;
  location: SourceLocation;
  /** Propriétés publiques (exposées au template et réglables depuis `<twig:X prop="…">`). */
  props: ComponentProp[];
  /** `#[AsLiveComponent]` : propriétés et actions déclarées dans la classe (ni traits, ni parents). */
  live?: { props: LiveProp[]; actions: LiveAction[] };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Configuration statique (config/packages/twig_component.yaml). Activé si le paquet est installé,
 * requis par composer.json (vendor/ absent) ou configuré. Ne lève jamais.
 */
export async function readComponentConfig(projectRoot: string, installedPackages: ReadonlySet<string>): Promise<ComponentConfig> {
  const config: ComponentConfig = { enabled: installedPackages.has(UX_TWIG_COMPONENT), anonymousDirectory: 'components', defaults: [] };
  if (!config.enabled) {
    const composer = record(JSON.parse((await readText(path.join(projectRoot, 'composer.json'))) ?? '{}'));
    config.enabled = record(composer?.['require'])?.[UX_TWIG_COMPONENT] !== undefined;
  }
  const text = await readText(path.join(projectRoot, CONFIG_FILE));
  if (text === undefined) return config;
  config.enabled = true;
  let doc: unknown;
  try {
    doc = parse(text, { logLevel: 'silent' });
  } catch {
    return config;
  }
  const root = record(record(doc)?.['twig_component']);
  const anonymous = root?.['anonymous_template_directory'];
  if (typeof anonymous === 'string' && anonymous.trim() !== '') config.anonymousDirectory = anonymous.replace(/\/+$/, '');
  for (const [namespace, value] of Object.entries(record(root?.['defaults']) ?? {})) {
    const options = typeof value === 'string' ? { template_directory: value } : (record(value) ?? {});
    const dir = options['template_directory'];
    const prefix = options['name_prefix'];
    config.defaults.push({
      namespace: namespace.replace(/^\\/, ''),
      templateDirectory: typeof dir === 'string' ? dir : 'components',
      namePrefix: typeof prefix === 'string' ? prefix : '',
    });
  }
  return config;
}

/** Préfiltre textuel : le fichier peut déclarer un composant. */
export function mayDeclareComponent(text: string): boolean {
  return /\bAs(?:Twig|Live)Component\b/.test(text);
}

function staticString(node: Node | undefined): string | undefined {
  if (!node || !isStringNode(node)) return undefined;
  const ref = stringNodeReference(node);
  return ref.dynamic ? undefined : ref.name;
}

function nodeLocation(file: string, node: Node): SourceLocation {
  return { path: file, line: node.startPosition.row, character: node.startPosition.column };
}

/** Propriétés publiques non statiques d'une classe, et propriétés promues publiques du constructeur. */
function publicProps(file: string, cls: Node): ComponentProp[] {
  const props: ComponentProp[] = [];
  const body = cls.childForFieldName('body');
  for (const member of body?.namedChildren ?? []) {
    if (member?.type !== 'property_declaration') continue;
    const modifiers = member.namedChildren.filter((c) => c?.type === 'visibility_modifier' || c?.type === 'static_modifier');
    if (!modifiers.some((m) => m?.text === 'public') || modifiers.some((m) => m?.type === 'static_modifier')) continue;
    for (const element of member.namedChildren) {
      const name = element?.type === 'property_element' ? element.childForFieldName('name') : undefined;
      if (name) props.push({ name: name.text.replace(/^\$/, ''), location: nodeLocation(file, name) });
    }
  }
  for (const param of cls.descendantsOfType('property_promotion_parameter')) {
    if (!param || !/^\s*public\b/.test(param.text)) continue;
    const name = param.childForFieldName('name');
    if (name) props.push({ name: name.text.replace(/^\$/, ''), location: nodeLocation(file, name) });
  }
  return props;
}

function memberAttribute(member: Node, name: string): Node | undefined {
  const suffix = new RegExp(`(^|\\\\)${name}$`);
  return (
    member
      .childForFieldName('attributes')
      ?.descendantsOfType('attribute')
      .find((a) => suffix.test(a?.namedChildren[0]?.text ?? '')) ?? undefined
  );
}

function liveProp(file: string, member: Node, nameNode: Node): LiveProp | undefined {
  const attr = memberAttribute(member, 'LiveProp');
  if (!attr) return undefined;
  const args = phpArguments(attr.childForFieldName('parameters'));
  const writable = argument(args, 0, 'writable');
  const name = nameNode.text.replace(/^\$/, '');
  const field = staticString(args.named.get('fieldName'));
  const paths: string[] = [];
  let self = writable?.text.toLowerCase() === 'true';
  for (const { value } of arrayElements(writable)) {
    const path = staticString(value);
    if (path === '@identity' || value?.text.endsWith('LiveProp::IDENTITY')) self = true;
    else if (path !== undefined) paths.push(path);
  }
  const type = member.childForFieldName('type')?.text;
  // `fieldName: 'getX()'` : nom calculé à l'exécution, inconnu ici.
  return { name, location: nodeLocation(file, nameNode), ...(type ? { type } : {}), field: field && !field.endsWith('()') ? field : name, writable: self, paths };
}

function liveMembers(file: string, cls: Node): { props: LiveProp[]; actions: LiveAction[] } {
  const props: LiveProp[] = [];
  const actions: LiveAction[] = [];
  for (const member of cls.childForFieldName('body')?.namedChildren ?? []) {
    if (member?.type === 'property_declaration') {
      for (const element of member.namedChildren) {
        const name = element?.type === 'property_element' ? element.childForFieldName('name') : undefined;
        const prop = name ? liveProp(file, member, name) : undefined;
        if (prop) props.push(prop);
      }
    } else if (member?.type === 'method_declaration') {
      const name = member.childForFieldName('name');
      if (!name) continue;
      const params = member.childForFieldName('parameters')?.namedChildren ?? [];
      for (const param of params) {
        const paramName = param?.type === 'property_promotion_parameter' ? param.childForFieldName('name') : undefined;
        const prop = param && paramName ? liveProp(file, param, paramName) : undefined;
        if (prop) props.push(prop);
      }
      if (!memberAttribute(member, 'LiveAction')) continue;
      const args: string[] = [];
      for (const param of params) {
        const attr = param ? memberAttribute(param, 'LiveArg') : undefined;
        const paramName = param?.childForFieldName('name')?.text.replace(/^\$/, '');
        if (!attr || !paramName) continue;
        args.push(staticString(argument(phpArguments(attr.childForFieldName('parameters')), 0, 'name')) ?? paramName);
      }
      actions.push({ name: name.text, location: nodeLocation(file, name), args });
    }
  }
  return { props, actions };
}

/** Classes d'un fichier PHP annotées `#[AsTwigComponent]` ou `#[AsLiveComponent]`. */
export function parseComponentClasses(parsers: Parsers, file: string, text: string): ComponentClass[] {
  if (!mayDeclareComponent(text)) return [];
  const tree = parsers.parse('php', text);
  try {
    const scope = fileScope(tree.rootNode);
    const out: ComponentClass[] = [];
    for (const cls of tree.rootNode.descendantsOfType('class_declaration')) {
      const nameNode = cls?.childForFieldName('name');
      if (!cls || !nameNode) continue;
      const attr = cls
        .childForFieldName('attributes')
        ?.descendantsOfType('attribute')
        .find((a) => /(^|\\)As(Twig|Live)Component$/.test(a?.namedChildren[0]?.text ?? ''));
      if (!attr) continue;
      const args = phpArguments(attr.childForFieldName('parameters'));
      const name = staticString(argument(args, 0, 'name'));
      const template = staticString(argument(args, 1, 'template'));
      out.push({
        fqcn: scope.namespace ? `${scope.namespace}\\${nameNode.text}` : nameNode.text,
        ...(name !== undefined ? { name } : {}),
        ...(template !== undefined ? { template } : {}),
        location: nodeLocation(file, nameNode),
        props: publicProps(file, cls),
        ...(/AsLiveComponent$/.test(attr.namedChildren[0]?.text ?? '') ? { live: liveMembers(file, cls) } : {}),
      });
    }
    return out;
  } finally {
    tree.delete();
  }
}

/**
 * Props d'un composant anonyme : `{% props label, size = 'md' %}`. Positions dans le texte
 * donné (le tag n'est pas reconnu par la grammaire tree-sitter de Twig).
 */
export function parseTemplateProps(file: string, text: string): ComponentProp[] {
  const m = /\{%-?\s*props\s+([\s\S]*?)-?%\}/.exec(text);
  if (!m) return [];
  const props: ComponentProp[] = [];
  const body = m[1]!;
  const bodyStart = m.index + m[0].indexOf(body);
  // Noms en tête de chaque élément de premier niveau (les valeurs par défaut peuvent contenir des virgules).
  let depth = 0;
  let quote = '';
  let expectName = true;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) expectName = true;
    else if (expectName && /[A-Za-z_]/.test(c)) {
      const name = /^[A-Za-z_]\w*/.exec(body.slice(i))![0];
      const offset = bodyStart + i;
      const before = text.slice(0, offset);
      const line = before.split('\n').length - 1;
      props.push({ name, location: { path: file, line, character: offset - (before.lastIndexOf('\n') + 1) } });
      i += name.length - 1;
      expectName = false;
    }
  }
  return props;
}
