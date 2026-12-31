// Types des valeurs dans Twig : résolution (asynchrone) des expressions symboliques calculées à
// l'indexation (variables transmises par render(), include … with) et des chaînes d'attributs
// d'un template (`product.category.name`, `items|first`).
//
// Membre d'un objet, comme Twig (`CoreExtension::getAttribute`) : propriété publique, puis
// méthode `x()`, `getX()`, `isX()`, `hasX()`. Type d'un membre : déclaré ou docblock ; méthodes
// de repository Doctrine (`find*`, `findOneBy*` → entité ; `findAll`, `findBy*` → liste
// d'entités ; `matching` → collection) ; à défaut, association Doctrine de même nom.

import { t } from '../i18n';
import type { EntityIndex } from '../index/entityIndex';
import type { ParsedDocument } from '../parsing/documents';
import { parseDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import type { RepositoryResolver } from '../sources/doctrine/repositoryResolver';
import { type ClassMember, type ClassMemberReader, STATIC_TYPE } from '../sources/php/classMembers';
import { type PhpType, mergeTypes } from '../sources/php/phpTypes';
import type { ValueExpr } from '../sources/php/valueExpressions';
import { type TwigContext, documentTemplateNames } from './twigContext';
import { localVariables } from './twigVariables';

export interface TypeContext {
  members: ClassMemberReader;
  entities: EntityIndex;
  repositories: RepositoryResolver | undefined;
}

export const COLLECTION = 'Doctrine\\Common\\Collections\\Collection';
const ENTITY_REPOSITORY = 'Doctrine\\ORM\\EntityRepository';
export const APP_VARIABLE = 'Symfony\\Bridge\\Twig\\AppVariable';
/** Pseudo-classe de la variable `loop` d'une boucle `{% for %}`. */
export const LOOP_CLASS = '$loop';
export const LOOP_MEMBERS: ReadonlyArray<readonly [string, string, () => string]> = [
  ['index', 'int', () => t('Current iteration (starting at 1)')],
  ['index0', 'int', () => t('Current iteration (starting at 0)')],
  ['revindex', 'int', () => t('Remaining iterations (down to 1)')],
  ['revindex0', 'int', () => t('Remaining iterations (down to 0)')],
  ['first', 'bool', () => t('First iteration')],
  ['last', 'bool', () => t('Last iteration')],
  ['length', 'int', () => t('Number of items')],
  ['parent', 'array', () => t('Parent context')],
];

const MAX_DEPTH = 12;
/** Filtres qui renvoient un élément de leur opérande. */
const ELEMENT_FILTERS = new Set(['first', 'last']);
/** Filtres qui renvoient une valeur du même type que leur opérande. */
const SAME_TYPE_FILTERS = new Set(['default', 'reverse', 'slice', 'sort', 'filter', 'shuffle', 'merge', 'raw']);
const BASE_FINDERS = new Set(['find', 'findOneBy', 'findAll', 'findBy', 'matching']);

/** `php-property` / `php-method` : accès PHP (toutes visibilités) ; `twig` : `getAttribute`. */
export type Access = 'php-property' | 'php-method' | 'twig';

function isUseful(type: PhpType | undefined): type is PhpType {
  return !!type && (type.classes.length > 0 || !!type.element || !!type.repositoryOf);
}

/** Membre désigné par `name`, selon le mode d'accès. */
export function lookupMember(members: readonly ClassMember[], name: string, access: Access): ClassMember | undefined {
  if (access === 'php-property') return members.find((m) => m.kind === 'property' && m.name === name);
  const lower = name.toLowerCase();
  if (access === 'php-method') return members.find((m) => m.kind === 'method' && m.name.toLowerCase() === lower);
  const property = members.find((m) => m.kind === 'property' && m.visibility === 'public' && !m.isStatic && m.name === name);
  if (property) return property;
  for (const candidate of [lower, `get${lower}`, `is${lower}`, `has${lower}`]) {
    const method = members.find((m) => m.kind === 'method' && m.visibility === 'public' && m.name.toLowerCase() === candidate);
    if (method) return method;
  }
  return undefined;
}

function receiverClasses(tc: TypeContext, type: PhpType): string[] {
  const classes = type.classes.filter((c) => c !== STATIC_TYPE && c !== LOOP_CLASS);
  if (type.repositoryOf) classes.push(tc.entities.repositoryFor(type.repositoryOf) ?? ENTITY_REPOSITORY);
  return classes;
}

function withReceiver(type: PhpType, receiver: string): PhpType {
  return type.classes.includes(STATIC_TYPE) ? { ...type, classes: type.classes.map((c) => (c === STATIC_TYPE ? receiver : c)) } : type;
}

/** Méthodes de repository Doctrine : entité gérée connue par `getRepository(X::class)` ou la classe. */
async function finderType(tc: TypeContext, type: PhpType, receiver: string, name: string): Promise<PhpType | undefined> {
  if (!/^(find|matching$)/.test(name)) return undefined;
  const entity = type.repositoryOf ?? (await tc.repositories?.entityOf(receiver));
  if (!entity) return undefined;
  if (/^(find|findOneBy\w*)$/.test(name)) return { classes: [entity] };
  if (/^(findAll|findBy\w*)$/.test(name)) return { classes: [], element: { classes: [entity] } };
  if (name === 'matching') return { classes: [COLLECTION], element: { classes: [entity] } };
  return undefined;
}

/** Association Doctrine de même nom (`getCategory` → `category`). */
function associationType(tc: TypeContext, entity: string, name: string, access: Access): PhpType | undefined {
  const field = access === 'php-method' ? name.replace(/^(get|is|has)(?=[A-Z])/, '').replace(/^./, (c) => c.toLowerCase()) : name;
  const info = tc.entities.field(entity, field);
  if (info?.kind !== 'association' || !info.target) return undefined;
  return /ToMany$/i.test(info.type ?? '') ? { classes: [COLLECTION], element: { classes: [info.target] } } : { classes: [info.target] };
}

export interface MemberMatch {
  member: ClassMember;
  receiver: string;
}

/** Type d'un membre d'une valeur, et les déclarations trouvées (une par classe possible). */
export async function memberOf(tc: TypeContext, type: PhpType, name: string, access: Access): Promise<{ type?: PhpType; matches: MemberMatch[] }> {
  const types: Array<PhpType | undefined> = [];
  const matches: MemberMatch[] = [];
  for (const receiver of receiverClasses(tc, type)) {
    const members = (await tc.members.members(receiver)) ?? [];
    const member = lookupMember(members, name, access);
    if (member) matches.push({ member, receiver });
    let result = member?.type ? withReceiver(member.type, receiver) : undefined;
    if (access !== 'php-property') {
      const finder = await finderType(tc, type, receiver, member?.name ?? name);
      if (finder && (BASE_FINDERS.has(member?.name ?? name) || !isUseful(result))) result = finder;
    }
    const association = associationType(tc, receiver, name, access);
    if (association && !isUseful(result)) result = association;
    else if (association?.element && result && !result.element) result = { ...result, element: association.element };
    types.push(result);
  }
  const merged = mergeTypes(types);
  return { ...(merged ? { type: merged } : {}), matches };
}

/** Type d'une expression symbolique (PHP ou Twig). */
export async function resolveValue(ctx: TwigContext, expr: ValueExpr, depth = 0): Promise<PhpType | undefined> {
  const tc = ctx.types;
  if (!tc || depth > MAX_DEPTH) return undefined;
  switch (expr.kind) {
    case 'type':
      return expr.type;
    case 'member': {
      const of = await resolveValue(ctx, expr.of, depth + 1);
      return of ? (await memberOf(tc, of, expr.name, expr.call ? 'php-method' : 'php-property')).type : undefined;
    }
    case 'static':
      return (await memberOf(tc, { classes: [expr.class] }, expr.name, expr.call ? 'php-method' : 'php-property')).type;
    case 'element':
      return (await resolveValue(ctx, expr.of, depth + 1))?.element;
    case 'union':
      return mergeTypes(await Promise.all(expr.of.map((e) => resolveValue(ctx, e, depth + 1))));
    case 'twig':
      return withTemplate(ctx, expr.path, (doc) => chainType(ctx, doc, expr.offset, expr.chain, depth + 1));
  }
}

/** Document Twig d'un autre fichier (éditeur ou disque), libéré après usage. */
async function withTemplate<T>(ctx: TwigContext, file: string, fn: (doc: ParsedDocument) => Promise<T | undefined>): Promise<T | undefined> {
  let text: string;
  try {
    text = await ctx.readText(file);
  } catch {
    return undefined;
  }
  const doc = parseDocument(ctx.parsers, pathToUri(file), text, 0);
  if (!doc) return undefined;
  try {
    return await fn(doc);
  } finally {
    doc.tree.delete();
  }
}

function filterType(type: PhpType, filter: string): PhpType | undefined {
  if (ELEMENT_FILTERS.has(filter)) return type.element;
  return SAME_TYPE_FILTERS.has(filter) ? type : undefined;
}

/** Type d'une chaîne Twig (`['product', 'category']`, `['items', '|first']`) à une position du template. */
export async function chainType(ctx: TwigContext, doc: ParsedDocument, offset: number, chain: readonly string[], depth = 0): Promise<PhpType | undefined> {
  const tc = ctx.types;
  const [head, ...rest] = chain;
  if (!tc || head === undefined) return undefined;
  let type = await variableType(ctx, doc, offset, head, depth);
  for (const segment of rest) {
    if (!type) return undefined;
    type = segment.startsWith('|') ? filterType(type, segment.slice(1)) : (await memberOf(tc, type, segment, 'twig')).type;
  }
  return type;
}

/**
 * Type d'une variable visible à la position : déclarée dans le template (`set`, `for`, `loop`),
 * sinon transmise par le code qui le rend (réunion des types), `this` et props d'un composant,
 * globale `app`.
 */
export async function variableType(ctx: TwigContext, doc: ParsedDocument, offset: number, name: string, depth = 0): Promise<PhpType | undefined> {
  const tc = ctx.types;
  if (!tc || depth > MAX_DEPTH) return undefined;
  const scope = localVariables(doc, offset);
  const local = scope.variables.findLast((v) => v.name === name);
  if (local) {
    if (local.kind === 'loop') return { classes: [LOOP_CLASS] };
    if (!local.value) return undefined;
    const type = await chainType(ctx, doc, local.value.offset, local.value.chain, depth + 1);
    return local.value.element ? type?.element : type;
  }
  if (scope.inMacro) return undefined;
  const types: Array<PhpType | undefined> = [];
  for (const template of documentTemplateNames(ctx, doc)) {
    for (const usage of ctx.usages.usages('template', template)) {
      for (const v of usage.variables ?? []) {
        if (v.name === name && v.type) types.push(await resolveValue(ctx, v.type, depth + 1));
      }
    }
    const component = ctx.components.forTemplate(template)?.class;
    if (component) {
      if (name === 'this') types.push({ classes: [component.fqcn] });
      else if (component.props.some((p) => p.name === name)) types.push((await memberOf(tc, { classes: [component.fqcn] }, name, 'twig')).type);
    }
  }
  const passed = mergeTypes(types.filter(isUseful));
  if (passed) return passed;
  if (name === 'app' && ctx.globals.includes('app')) return { classes: [APP_VARIABLE] };
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Membres accessibles depuis Twig

export interface TwigMember {
  /** Nom à écrire après le `.` (`category` pour `getCategory()`). */
  label: string;
  member?: ClassMember;
  receiver: string;
  /** `loop.x` : type et description. */
  loop?: { type: string; doc: string };
}

/** Nom court Twig d'un accesseur : `getCreatedAt` → `createdAt`, `getURL` → `url`. */
function accessorName(rest: string): string {
  return rest === rest.toUpperCase() ? rest.toLowerCase() : rest[0]!.toLowerCase() + rest.slice(1);
}

/**
 * Membres publics accessibles depuis Twig, chaque nom attribué au membre que Twig choisirait :
 * propriétés, méthodes sans préfixe, puis accesseurs get/is/has (raccourcis) ; un accesseur dont
 * le raccourci est déjà pris reste accessible par son nom complet.
 */
export async function twigMembers(tc: TypeContext, type: PhpType): Promise<TwigMember[]> {
  const byLabel = new Map<string, TwigMember>();
  const add = (label: string, m: Omit<TwigMember, 'label'>) => {
    if (!byLabel.has(label.toLowerCase())) byLabel.set(label.toLowerCase(), { label, ...m });
  };
  if (type.classes.includes(LOOP_CLASS)) {
    for (const [label, type, doc] of LOOP_MEMBERS) add(label, { receiver: LOOP_CLASS, loop: { type, doc: doc() } });
  }
  for (const receiver of receiverClasses(tc, type)) {
    const members = ((await tc.members.members(receiver)) ?? []).filter((m) => m.visibility === 'public' && !m.isStatic && !m.name.startsWith('__'));
    for (const m of members) if (m.kind === 'property') add(m.name, { member: m, receiver });
    const methods = members.filter((m) => m.kind === 'method');
    const accessor = (m: ClassMember, prefix: string) => {
      const match = new RegExp(`^${prefix}([A-Z0-9].*)$`).exec(m.name);
      return match ? accessorName(match[1]!) : undefined;
    };
    for (const m of methods) if (!/^(get|is|has)[A-Z0-9]/.test(m.name)) add(m.name, { member: m, receiver });
    for (const prefix of ['get', 'is', 'has']) {
      for (const m of methods) {
        const short = accessor(m, prefix);
        if (short === undefined) continue;
        if (byLabel.has(short.toLowerCase())) add(m.name, { member: m, receiver });
        else add(short, { member: m, receiver });
      }
    }
  }
  return [...byLabel.values()];
}

/** Type lisible : `App\Entity\Product`, `App\Entity\Product[]`, `Collection<App\Entity\Product>`. */
export function typeLabel(type: PhpType): string {
  const element = type.element ? typeLabel(type.element) : undefined;
  const classes = type.classes.filter((c) => c !== LOOP_CLASS);
  if (type.repositoryOf && classes.length === 0) return `EntityRepository<${type.repositoryOf}>`;
  if (classes.length === 0) return element ? `${element.includes('|') ? `(${element})` : element}[]` : '';
  return classes.map((c) => (element ? `${c}<${element}>` : c)).join('|');
}
