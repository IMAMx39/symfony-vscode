// Champs d'entités Doctrine dans le PHP, partagés par la complétion et la définition :
//   - clés des critères et du tri : $repo->findBy(['champ' => …], ['champ' => 'ASC']), findOneBy, count
//   - DQL des QueryBuilder : ->andWhere('p.champ = :v'), ->orderBy('p.price.amount'), ->expr()->eq('c.name', …)
//   - DQL complet : $em->createQuery('SELECT p FROM App\Entity\Product p JOIN p.category c WHERE c.name = :n'),
//     ->setDQL('…') ; alias déclarés dans le DQL (FROM, JOIN, UPDATE, DELETE), concaténations `X::class` comprises
// Sans analyse de types (rôle d'Intelephense), l'entité est déduite par heuristiques :
//   $this dans un repository, ->getRepository(X::class), paramètres / propriétés typés `XRepository`,
//   variables assignées dans la même fonction ; alias DQL déclarés dans la même fonction
//   (createQueryBuilder('p'), from(X::class, 'x'), join('p.assoc', 'a')).
// Requêtes : parsing/queries/php/doctrine-*.scm.

import type { Position, Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import type { EntityIndex } from '../index/entityIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { offsetInNode, positionInNode, stringNodeAt, stringNodeReference } from '../parsing/stringReferences';
import type { RepositoryResolver } from '../sources/doctrine/repositoryResolver';
import { repositoryEntityFromClass } from '../sources/doctrine/repositoryResolver';
import { argument, arrayElements, phpArguments } from '../sources/php/phpArguments';
import { type PhpScope, classReference, declaredClassType, fileScope } from '../sources/php/phpNames';

/** Ce dont les fonctionnalités « Doctrine » ont besoin. */
export interface DoctrineContext {
  parsers: Parsers;
  entities: EntityIndex;
  repositories: RepositoryResolver;
  projectRoot: string;
}

/** Nom d'entité en cours de frappe dans un DQL complet (`FROM App\Entity\Pro|`). */
export interface EntityReference {
  /** Nom complet sous le curseur (sans `\` initial, `\\` ramenés à `\`). */
  name: string;
  range: Range;
  /** Chaîne "…" : les `\` du nom inséré sont doublés. */
  escape: boolean;
}

export interface FieldReference {
  entity: string;
  /** Chemin complet sous le curseur (`category`, `price.amount`). */
  path: string;
  /** Partie du chemin déjà saisie avant le segment en cours (`price.`), sinon ''. */
  prefix: string;
  /** Segment en cours, remplacé par la complétion. */
  range: Range;
  /** Chemin complet. */
  pathRange: Range;
}

interface Scope {
  ctx: DoctrineContext;
  doc: ParsedDocument;
  php: PhpScope;
  classNode: Node | undefined;
  classFqcn: string | undefined;
  /** Fonction englobante (méthode, closure) ou racine. */
  fn: Node;
}

const FUNCTIONS = new Set(['method_declaration', 'function_definition', 'anonymous_function', 'arrow_function']);
const MEMBER_CALLS = new Set(['member_call_expression', 'nullsafe_member_call_expression']);

function ancestor(node: Node, types: Set<string>): Node | undefined {
  for (let n = node.parent; n; n = n.parent) if (types.has(n.type)) return n;
  return undefined;
}

function staticString(node: Node | undefined): string | undefined {
  if (!node || (node.type !== 'string' && node.type !== 'encapsed_string')) return undefined;
  const ref = stringNodeReference(node);
  return ref.dynamic ? undefined : ref.name;
}

function scopeFor(ctx: DoctrineContext, doc: ParsedDocument, node: Node): Scope {
  const php = fileScope(doc.tree.rootNode);
  const classNode = ancestor(node, new Set(['class_declaration']));
  const name = classNode?.childForFieldName('name')?.text;
  const classFqcn = name ? (php.namespace ? `${php.namespace}\\${name}` : name) : undefined;
  return { ctx, doc, php, classNode, classFqcn, fn: ancestor(node, FUNCTIONS) ?? doc.tree.rootNode };
}

// ---------------------------------------------------------------------------------------------
// Entité d'un objet (repository) ou d'une expression

async function repositoryEntity(s: Scope, repository: string | undefined): Promise<string | undefined> {
  if (!repository) return undefined;
  const known = s.ctx.entities.entityForRepository(repository);
  if (known) return known;
  // Classe du document courant (peut-être non enregistrée).
  if (repository === s.classFqcn && s.classNode) {
    const own = repositoryEntityFromClass(s.classNode, s.php, s.classFqcn);
    if (own) return own;
  }
  return s.ctx.repositories.entityOf(repository);
}

/** Type déclaré d'une propriété `$this->name` (propriété ou paramètre promu du constructeur). */
function propertyType(s: Scope, name: string): string | undefined {
  const body = s.classNode?.childForFieldName('body');
  for (const member of body?.namedChildren ?? []) {
    if (member?.type === 'property_declaration') {
      const declares = member.namedChildren.some(
        (e) => e?.type === 'property_element' && (e.childForFieldName('name') ?? e.namedChildren[0])?.text === `$${name}`,
      );
      if (declares) return declaredClassType(member.childForFieldName('type'), s.php);
    } else if (member?.type === 'method_declaration' && member.childForFieldName('name')?.text === '__construct') {
      for (const p of member.childForFieldName('parameters')?.namedChildren ?? []) {
        if (p?.type === 'property_promotion_parameter' && p.childForFieldName('name')?.text === `$${name}`) {
          return declaredClassType(p.childForFieldName('type'), s.php);
        }
      }
    }
  }
  return undefined;
}

async function variableEntity(s: Scope, variable: Node, depth: number): Promise<string | undefined> {
  const name = variable.text;
  if (name === '$this') return repositoryEntity(s, s.classFqcn);
  // Paramètre typé de la fonction englobante.
  for (const p of s.fn.childForFieldName('parameters')?.namedChildren ?? []) {
    if (p?.childForFieldName('name')?.text === name) return repositoryEntity(s, declaredClassType(p.childForFieldName('type'), s.php));
  }
  // Dernière affectation avant l'usage, dans la même fonction.
  let assigned: Node | undefined;
  for (const a of s.fn.descendantsOfType('assignment_expression')) {
    const left = a?.childForFieldName('left');
    if (a && left?.text === name && a.startIndex < variable.startIndex) assigned = a.childForFieldName('right') ?? undefined;
  }
  return assigned ? expressionEntity(s, assigned, depth + 1) : undefined;
}

/** Entité désignée par une expression qui produit un repository. */
async function expressionEntity(s: Scope, node: Node, depth = 0): Promise<string | undefined> {
  if (depth > 5) return undefined;
  switch (node.type) {
    case 'parenthesized_expression':
      return node.namedChildren[0] ? expressionEntity(s, node.namedChildren[0], depth + 1) : undefined;
    case 'variable_name':
      return variableEntity(s, node, depth);
    case 'member_access_expression':
    case 'nullsafe_member_access_expression': {
      const object = node.childForFieldName('object');
      const name = node.childForFieldName('name')?.text;
      return object?.text === '$this' && name ? repositoryEntity(s, propertyType(s, name)) : undefined;
    }
    case 'member_call_expression':
    case 'nullsafe_member_call_expression':
      if (node.childForFieldName('name')?.text !== 'getRepository') return undefined;
      return classReference(argument(phpArguments(node.childForFieldName('arguments')), 0, 'className'), s.php, s.classFqcn);
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Alias DQL

function matchedCalls(s: Scope, queryName: string, within: Node): Map<number, { call: Node; method: string }> {
  const calls = new Map<number, { call: Node; method: string }>();
  const query = s.ctx.parsers.query('php', queryName);
  const range = { startPosition: within.startPosition, endPosition: within.endPosition };
  for (const match of query?.matches(within, range) ?? []) {
    const call = match.captures.find((c) => c.name === 'call')?.node;
    const method = match.captures.find((c) => c.name === 'method')?.node.text;
    if (call && method) calls.set(call.id, { call, method });
  }
  return calls;
}

/** Alias → entité, d'après les appels du QueryBuilder de la fonction. */
async function dqlAliases(s: Scope): Promise<Map<string, string>> {
  const aliases = new Map<string, string>();
  const joins: Array<{ from: string; field: string; alias: string }> = [];
  const calls = [...matchedCalls(s, 'doctrine-querybuilder', s.fn).values()].sort((a, b) => a.call.startIndex - b.call.startIndex);
  for (const { call, method } of calls) {
    const args = phpArguments(call.childForFieldName('arguments'));
    if (method === 'createQueryBuilder') {
      const alias = staticString(argument(args, 0, 'alias'));
      const object = call.childForFieldName('object');
      const entity = alias && object ? await expressionEntity(s, object) : undefined;
      if (alias && entity) aliases.set(alias, entity);
    } else if (method === 'from' || method === 'update' || method === 'delete') {
      const entity = classReference(argument(args, 0, method === 'from' ? 'from' : method), s.php, s.classFqcn);
      const alias = staticString(argument(args, 1, 'alias'));
      if (entity && alias) aliases.set(alias, entity);
    } else if (method === 'join' || method === 'innerJoin' || method === 'leftJoin') {
      const target = argument(args, 0, 'join');
      const alias = staticString(argument(args, 1, 'alias'));
      if (!target || !alias) continue;
      const path = /^(\w+)\.(\w+)$/.exec(staticString(target) ?? '');
      if (path) joins.push({ from: path[1]!, field: path[2]!, alias });
      else {
        const entity = classReference(target, s.php, s.classFqcn);
        if (entity) aliases.set(alias, entity);
      }
    }
  }
  resolveJoins(s, aliases, joins);
  return aliases;
}

/** Jointures en chaîne (c rejoint depuis p, puis t depuis c…) : jusqu'au point fixe. */
function resolveJoins(s: Scope, aliases: Map<string, string>, joins: ReadonlyArray<{ from: string; field: string; alias: string }>): void {
  for (let changed = true; changed; ) {
    changed = false;
    for (const j of joins) {
      if (aliases.has(j.alias)) continue;
      const from = aliases.get(j.from);
      const target = from ? s.ctx.entities.field(from, j.field)?.target : undefined;
      if (target) {
        aliases.set(j.alias, target);
        changed = true;
      }
    }
  }
}

/** Mots du DQL qui suivent une entité sans alias (`FROM X WHERE …`). */
const DQL_KEYWORDS = new Set(['WHERE', 'JOIN', 'INNER', 'LEFT', 'ORDER', 'GROUP', 'HAVING', 'SET', 'WITH', 'INDEX', 'ON']);

/** Contenu d'une chaîne PHP statique, `\\` ramenés à `\` ; undefined si interpolée. */
function phpStringValue(node: Node): string | undefined {
  const ref = stringNodeReference(node);
  return ref.dynamic ? undefined : ref.name.replace(/\\\\/g, '\\');
}

/** Texte DQL d'une expression : chaînes et `X::class` concaténés ; le reste devient ` ? `. */
function dqlText(s: Scope, node: Node | undefined): string {
  if (!node) return '';
  if (node.type === 'binary_expression' && node.children.some((c) => c?.type === '.')) {
    return dqlText(s, node.childForFieldName('left') ?? undefined) + dqlText(s, node.childForFieldName('right') ?? undefined);
  }
  if (node.type === 'parenthesized_expression') return dqlText(s, node.namedChildren[0] ?? undefined);
  if (node.type === 'string' || node.type === 'encapsed_string') return phpStringValue(node) ?? ' ? ';
  if (node.type === 'class_constant_access_expression') return classReference(node, s.php, s.classFqcn) ?? ' ? ';
  return ' ? ';
}

/** Appel createQuery() / setDQL() dont `str` compose le DQL (premier argument). */
function dqlCall(s: Scope, str: Node): Node | undefined {
  const call = callOfArgument(str);
  return call && matchedCalls(s, 'doctrine-dql', call).has(call.id) ? call : undefined;
}

/** Alias → entité déclarés dans le DQL complet de l'appel. */
function dqlTextAliases(s: Scope, call: Node): Map<string, string> {
  const args = phpArguments(call.childForFieldName('arguments'));
  const text = dqlText(s, argument(args, 0, 'dql'));
  const aliases = new Map<string, string>();
  const joins: Array<{ from: string; field: string; alias: string }> = [];
  const declare = (target: string, alias: string): void => {
    if (DQL_KEYWORDS.has(alias.toUpperCase())) return;
    const path = /^(\w+)\.(\w+)$/.exec(target);
    if (path) joins.push({ from: path[1]!, field: path[2]!, alias });
    else aliases.set(alias, target.replace(/^\\/, ''));
  };
  for (const m of text.matchAll(/\b(?:FROM|UPDATE|DELETE(?!\s+FROM\b))\s+(\\?[A-Za-z_][\w\\]*)\s+(?:AS\s+)?([A-Za-z_]\w*)/gi)) declare(m[1]!, m[2]!);
  for (const m of text.matchAll(/\bJOIN\s+(\\?[A-Za-z_][\w\\.]*)\s+(?:AS\s+)?([A-Za-z_]\w*)/gi)) declare(m[1]!, m[2]!);
  resolveJoins(s, aliases, joins);
  return aliases;
}

/** Alias visibles depuis une chaîne : ceux du DQL complet de l'appel, sinon ceux du QueryBuilder. */
async function aliasesFor(s: Scope, call: Node, dql: boolean): Promise<Map<string, string>> {
  const fromBuilder = await dqlAliases(s);
  return dql ? new Map([...fromBuilder, ...dqlTextAliases(s, call)]) : fromBuilder;
}

// ---------------------------------------------------------------------------------------------

function callOfArgument(node: Node): Node | undefined {
  // chaîne → [concaténations] → argument → arguments → appel
  let n: Node | null = node.parent;
  while (n?.type === 'binary_expression') n = n.parent;
  if (n?.type !== 'argument') return undefined;
  const call = n.parent?.parent;
  return call && MEMBER_CALLS.has(call.type) ? call : undefined;
}

async function criteriaReference(s: Scope, str: Node): Promise<FieldReference | undefined> {
  const element = str.parent;
  if (element?.type !== 'array_element_initializer') return undefined;
  const parts = element.namedChildren.filter((c): c is Node => c !== null);
  const hasArrow = element.children.some((c) => c?.type === '=>');
  if (parts[0]?.id !== str.id || (!hasArrow && parts.length !== 1)) return undefined;
  const array = element.parent;
  const call = array?.parent?.type === 'argument' ? array.parent.parent?.parent : undefined;
  if (!array || !call) return undefined;
  const matched = matchedCalls(s, 'doctrine-criteria', call).get(call.id);
  if (!matched) return undefined;

  const args = phpArguments(call.childForFieldName('arguments'));
  const slots = [argument(args, 0, 'criteria'), ...(matched.method === 'count' ? [] : [argument(args, 1, 'orderBy')])];
  if (!slots.some((n) => n?.id === array.id)) return undefined;
  const object = call.childForFieldName('object');
  const entity = object ? await expressionEntity(s, object) : undefined;
  if (!entity) return undefined;
  const ref = stringNodeReference(str);
  if (ref.dynamic) return undefined;
  return { entity, path: ref.name, prefix: '', range: ref.range, pathRange: ref.range };
}

async function dqlReference(s: Scope, str: Node, position: Position): Promise<FieldReference | undefined> {
  const call = callOfArgument(str);
  if (!call) return undefined;
  const dql = dqlCall(s, str) !== undefined;
  if (!dql && !matchedCalls(s, 'doctrine-querybuilder', call).has(call.id)) return undefined;
  const ref = stringNodeReference(str);
  if (ref.dynamic) return undefined;
  const content = ref.name;
  const offset = offsetInNode(str, position) - 1; // guillemet ouvrant
  if (offset < 0 || offset > content.length) return undefined;

  let start = offset;
  while (start > 0 && /[\w.]/.test(content[start - 1]!)) start--;
  if (start > 0 && content[start - 1] === ':') return undefined; // paramètre :nom
  let end = offset;
  while (end < content.length && /\w/.test(content[end]!)) end++;
  let pathEnd = end;
  while (pathEnd < content.length && /[\w.]/.test(content[pathEnd]!)) pathEnd++;
  while (pathEnd > end && content[pathEnd - 1] === '.') pathEnd--;

  const m = /^([A-Za-z_]\w*)\.([\w.]*)$/.exec(content.slice(start, offset));
  if (!m) return undefined;
  const entity = (await aliasesFor(s, call, dql)).get(m[1]!);
  if (!entity) return undefined;
  const typed = m[2]!;
  const prefix = typed.slice(0, typed.lastIndexOf('.') + 1);
  const pathStart = start + m[1]!.length + 1;
  const at = (o: number) => positionInNode(str, o + 1);
  return {
    entity,
    path: content.slice(pathStart, pathEnd),
    prefix,
    range: { start: at(pathStart + prefix.length), end: at(end) },
    pathRange: { start: at(pathStart), end: at(pathEnd) },
  };
}

/** Référence à un champ d'entité sous le curseur. */
export async function doctrineFieldAt(ctx: DoctrineContext, doc: ParsedDocument, position: Position): Promise<FieldReference | undefined> {
  if (doc.grammar !== 'php' || ctx.entities.size === 0) return undefined;
  const str = stringNodeAt(doc, position);
  if (!str) return undefined;
  const s = scopeFor(ctx, doc, str);
  return (await criteriaReference(s, str)) ?? (await dqlReference(s, str, position));
}

/** Nom d'entité sous le curseur dans un DQL complet (après FROM, JOIN, UPDATE, DELETE). */
export async function doctrineEntityAt(ctx: DoctrineContext, doc: ParsedDocument, position: Position): Promise<EntityReference | undefined> {
  if (doc.grammar !== 'php' || ctx.entities.size === 0) return undefined;
  const str = stringNodeAt(doc, position);
  if (!str || !dqlCall(scopeFor(ctx, doc, str), str)) return undefined;
  const ref = stringNodeReference(str);
  if (ref.dynamic) return undefined;
  const content = ref.name;
  const offset = offsetInNode(str, position) - 1; // guillemet ouvrant
  if (offset < 0 || offset > content.length) return undefined;
  const m = /\b(?:FROM|JOIN|UPDATE|DELETE)\s+(\\?[\w\\]*)$/i.exec(content.slice(0, offset));
  if (!m) return undefined;
  const start = offset - m[1]!.length;
  let end = offset;
  while (end < content.length && /[\w\\]/.test(content[end]!)) end++;
  return {
    name: content.slice(start, end).replace(/\\\\/g, '\\').replace(/^\\/, ''),
    range: { start: positionInNode(str, start + 1), end: positionInNode(str, end + 1) },
    escape: str.type === 'encapsed_string',
  };
}

// ---------------------------------------------------------------------------------------------
// Toutes les références du document (diagnostics)

export interface FieldUse {
  entity: string;
  path: string;
  range: Range;
}

/** Chaînes du QueryBuilder qui appartiennent directement à cet appel (concaténations comprises). */
function callStrings(call: Node): Node[] {
  const args = call.childForFieldName('arguments');
  if (!args) return [];
  return [...args.descendantsOfType('string'), ...args.descendantsOfType('encapsed_string')].filter(
    (str): str is Node => str !== null && callOfArgument(str)?.id === call.id,
  );
}

/** `alias.champ` du DQL : ni après un caractère de nom, `:` (paramètre) ou `\`, ni dans un littéral '…'. */
function dqlPaths(content: string): Array<{ alias: string; path: string; offset: number }> {
  const found: Array<{ alias: string; path: string; offset: number }> = [];
  for (const m of content.matchAll(/([A-Za-z_]\w*)\.([A-Za-z_][\w.]*)/g)) {
    const index = m.index;
    if (index > 0 && /[\w.:\$]/.test(content[index - 1]!)) continue;
    if ((content.slice(0, index).match(/'/g)?.length ?? 0) % 2 === 1) continue;
    found.push({ alias: m[1]!, path: m[2]!.replace(/\.+$/, ''), offset: index + m[1]!.length + 1 });
  }
  return found;
}

/** Champs utilisés dans les critères findBy() et le DQL du QueryBuilder, entité connue. */
export async function findDoctrineFieldUses(ctx: DoctrineContext, doc: ParsedDocument): Promise<FieldUse[]> {
  if (doc.grammar !== 'php' || ctx.entities.size === 0) return [];
  const uses: FieldUse[] = [];
  const root = doc.tree.rootNode;

  const criteria = new Map<number, { call: Node; method: string }>();
  for (const match of ctx.parsers.query('php', 'doctrine-criteria')?.matches(root) ?? []) {
    const call = match.captures.find((c) => c.name === 'call')?.node;
    const method = match.captures.find((c) => c.name === 'method')?.node.text;
    if (call && method) criteria.set(call.id, { call, method });
  }
  for (const { call, method } of criteria.values()) {
    const object = call.childForFieldName('object');
    const entity = object ? await expressionEntity(scopeFor(ctx, doc, call), object) : undefined;
    if (!entity || !ctx.entities.entity(entity)) continue;
    const args = phpArguments(call.childForFieldName('arguments'));
    const slots = [argument(args, 0, 'criteria'), ...(method === 'count' ? [] : [argument(args, 1, 'orderBy')])];
    for (const { key } of slots.flatMap((slot) => arrayElements(slot))) {
      if (!key || (key.type !== 'string' && key.type !== 'encapsed_string')) continue;
      const ref = stringNodeReference(key);
      if (!ref.dynamic && ref.name !== '') uses.push({ entity, path: ref.name, range: ref.range });
    }
  }

  const aliasesByFunction = new Map<number, Map<string, string>>();
  const calls = new Map<number, Node>();
  for (const match of ctx.parsers.query('php', 'doctrine-querybuilder')?.matches(root) ?? []) {
    const call = match.captures.find((c) => c.name === 'call')?.node;
    if (call) calls.set(call.id, call);
  }
  const dqlCalls = new Set<number>();
  for (const match of ctx.parsers.query('php', 'doctrine-dql')?.matches(root) ?? []) {
    const call = match.captures.find((c) => c.name === 'call')?.node;
    if (call) {
      calls.set(call.id, call);
      dqlCalls.add(call.id);
    }
  }
  for (const call of calls.values()) {
    const s = scopeFor(ctx, doc, call);
    let aliases = aliasesByFunction.get(s.fn.id);
    if (!aliases) aliasesByFunction.set(s.fn.id, (aliases = await dqlAliases(s)));
    if (dqlCalls.has(call.id)) aliases = new Map([...aliases, ...dqlTextAliases(s, call)]);
    if (aliases.size === 0) continue;
    for (const str of callStrings(call)) {
      const ref = stringNodeReference(str);
      if (ref.dynamic) continue;
      for (const p of dqlPaths(ref.name)) {
        const entity = aliases.get(p.alias);
        if (!entity || p.path === '') continue;
        // +1 : guillemet ouvrant.
        uses.push({ entity, path: p.path, range: { start: positionInNode(str, p.offset + 1), end: positionInNode(str, p.offset + 1 + p.path.length) } });
      }
    }
  }
  return uses.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
