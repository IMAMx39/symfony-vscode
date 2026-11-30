// Références de traduction (clés et domaines) dans le PHP et le Twig, partagées par la complétion,
// la définition, le survol et les diagnostics :
//   PHP  : ->trans('clé', [], 'domaine'), new TranslatableMessage('clé', [], 'domaine'), t('clé', [], 'domaine')
//   Twig : 'clé'|trans({}, 'domaine'), t('clé', {}, 'domaine'), {% trans from 'domaine' %}clé{% endtrans %},
//          {% trans_default_domain 'domaine' %} (domaine par défaut du filtre et du tag trans)
// Requêtes : parsing/queries/<grammaire>/translation-*.scm.

import type { Position, Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import type { TranslationIndex } from '../index/translationIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { isStringNode, rangeContains, stringNodeReference } from '../parsing/stringReferences';

export const DEFAULT_DOMAIN = 'messages';

export interface TranslationReference {
  kind: 'key' | 'domain';
  /** Clé ou domaine, tel qu'écrit (sans guillemets). */
  name: string;
  range: Range;
  /** Chaîne interpolée : valeur inconnue statiquement. */
  dynamic: boolean;
  /** Domaine de la clé (kind 'key') ; undefined si inconnu statiquement (variable…). */
  domain: string | undefined;
}

/** Ce dont les fonctionnalités « traductions » ont besoin. */
export interface TranslationContext {
  parsers: Parsers;
  translations: TranslationIndex;
  projectRoot: string;
}

interface Arguments {
  positional: Node[];
  named: Map<string, Node>;
}

/** Arguments PHP : `argument` avec champ `name` facultatif ; la valeur est l'autre enfant nommé. */
function phpArguments(args: Node): Arguments {
  const result: Arguments = { positional: [], named: new Map() };
  for (const arg of args.namedChildren) {
    if (arg?.type !== 'argument') continue;
    const name = arg.childForFieldName('name');
    const value = arg.namedChildren.filter((c) => c !== null && c.id !== name?.id).at(-1);
    if (!value) continue;
    if (name) result.named.set(name.text, value);
    else result.positional.push(value);
  }
  return result;
}

/** Arguments Twig : `argument` → [argument_name] argument_value. */
function twigArguments(args: Node | null | undefined): Arguments {
  const result: Arguments = { positional: [], named: new Map() };
  for (const arg of args?.namedChildren ?? []) {
    if (arg?.type !== 'argument') continue;
    const name = arg.namedChildren.find((c) => c?.type === 'argument_name');
    const value = arg.namedChildren.find((c) => c?.type === 'argument_value')?.namedChildren[0];
    if (!value) continue;
    if (name) result.named.set(name.text.replace(/[\s=:]/g, ''), value);
    else result.positional.push(value);
  }
  return result;
}

function argument(args: Arguments, index: number, name: string): Node | undefined {
  return args.named.get(name) ?? args.positional[index];
}

interface Collector {
  refs: TranslationReference[];
}

/** Domaine d'une expression : chaîne statique, null/absent → domaine par défaut, sinon inconnu. */
function domainOf(c: Collector, node: Node | undefined, fallback: string | undefined): string | undefined {
  if (!node || node.type === 'null' || node.text === 'null') return fallback;
  if (!isStringNode(node)) return undefined;
  const ref = stringNodeReference(node);
  c.refs.push({ kind: 'domain', ...ref, domain: undefined });
  return ref.dynamic ? undefined : ref.name;
}

function addKey(c: Collector, node: Node | undefined, domain: string | undefined): void {
  if (!node || !isStringNode(node)) return;
  c.refs.push({ kind: 'key', ...stringNodeReference(node), domain });
}

function lineRange(around: Position | undefined) {
  return around
    ? { startPosition: { row: around.line, column: 0 }, endPosition: { row: around.line + 1, column: 0 } }
    : undefined;
}

function collectPhp(parsers: Parsers, doc: ParsedDocument, c: Collector, around?: Position): void {
  const query = parsers.query('php', 'translation-call');
  if (!query) return;
  for (const match of query.matches(doc.tree.rootNode, lineRange(around))) {
    const args = match.captures.find((x) => x.name === 'args')?.node;
    if (!args) continue;
    const isTrans = match.captures.some((x) => x.name === 'method');
    const parsed = phpArguments(args);
    const domain = domainOf(c, argument(parsed, 2, 'domain'), DEFAULT_DOMAIN);
    addKey(c, argument(parsed, 0, isTrans ? 'id' : 'message'), domain);
  }
}

/** `{% trans_default_domain %}` du template : nom, undefined si dynamique, ou DEFAULT_DOMAIN. */
function twigDefaultDomain(parsers: Parsers, doc: ParsedDocument, c: Collector, around?: Position): string | undefined {
  const query = parsers.query('twig', 'translation-default-domain');
  let domain: string | undefined = DEFAULT_DOMAIN;
  let first = true;
  for (const match of query?.matches(doc.tree.rootNode) ?? []) {
    const node = match.captures.find((x) => x.name === 'domain')?.node;
    if (!node) continue;
    // Le domaine est noté comme référence (complétion des domaines) seulement près de `around`.
    const sink: Collector = !around || node.startPosition.row === around.line ? c : { refs: [] };
    const value = domainOf(sink, node, undefined);
    if (first) domain = value;
    first = false;
  }
  return domain;
}

/** Position dans le texte d'un nœud, à partir de son début. */
function positionIn(node: Node, offset: number): Position {
  const before = node.text.slice(0, offset);
  const newline = before.lastIndexOf('\n');
  const lines = before.split('\n').length - 1;
  return newline < 0
    ? { line: node.startPosition.row, character: node.startPosition.column + offset }
    : { line: node.startPosition.row + lines, character: offset - newline - 1 };
}

/** Corps d'un `{% trans %}…{% endtrans %}` : la clé est le texte, espaces de bord retirés. */
function transTagBody(statement: Node): Node | undefined {
  const directive = statement.parent;
  const body = directive?.nextSibling;
  if (body?.type !== 'content') return undefined;
  const end = body.nextSibling?.namedChildren[0];
  const tag = end?.namedChildren.find((x) => x?.type === 'tag');
  return tag?.text === 'endtrans' ? body : undefined;
}

function collectTwig(parsers: Parsers, doc: ParsedDocument, c: Collector, around?: Position): void {
  const defaultDomain = twigDefaultDomain(parsers, doc, c, around);
  const range = lineRange(around);

  for (const match of parsers.query('twig', 'translation-filter')?.matches(doc.tree.rootNode, range) ?? []) {
    const key = match.captures.find((x) => x.name === 'key')?.node;
    const call = match.captures.find((x) => x.name === 'call')?.node;
    if (!key || !call) continue;
    const args = twigArguments(call.namedChildren.find((x) => x?.type === 'arguments'));
    addKey(c, key, domainOf(c, argument(args, 1, 'domain'), defaultDomain));
  }

  for (const match of parsers.query('twig', 'translation-function')?.matches(doc.tree.rootNode, range) ?? []) {
    const args = twigArguments(match.captures.find((x) => x.name === 'args')?.node);
    // t() n'est pas concerné par trans_default_domain.
    addKey(c, argument(args, 0, 'message'), domainOf(c, argument(args, 2, 'domain'), DEFAULT_DOMAIN));
  }

  // Le corps peut être sur d'autres lignes que le tag : pas de restriction à `around`.
  for (const match of parsers.query('twig', 'translation-tag')?.matches(doc.tree.rootNode) ?? []) {
    const statement = match.captures.find((x) => x.name === 'statement')?.node;
    if (!statement) continue;
    const parts = statement.namedChildren.filter((x): x is Node => x !== null);
    const from = parts.findIndex((x) => x.type === 'variable' && x.text === 'from');
    let domain = defaultDomain;
    if (from >= 0) {
      const sink: Collector = !around || statement.startPosition.row === around.line ? c : { refs: [] };
      domain = domainOf(sink, parts[from + 1], defaultDomain);
    }

    const body = transTagBody(statement);
    if (!body) continue;
    const text = body.text;
    const start = text.length - text.trimStart().length;
    const end = text.trimEnd().length;
    if (end <= start) continue;
    c.refs.push({
      kind: 'key',
      name: text.slice(start, end).replaceAll('%%', '%'),
      range: { start: positionIn(body, start), end: positionIn(body, end) },
      dynamic: false,
      domain,
    });
  }
}

/** Références du document, dans l'ordre du texte. Avec `around`, limitées à cette zone. */
export function findTranslationReferences(parsers: Parsers, doc: ParsedDocument, around?: Position): TranslationReference[] {
  const c: Collector = { refs: [] };
  if (doc.grammar === 'php') collectPhp(parsers, doc, c, around);
  else if (doc.grammar === 'twig') collectTwig(parsers, doc, c, around);
  return c.refs.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}

export function translationReferenceAt(parsers: Parsers, doc: ParsedDocument, position: Position): TranslationReference | undefined {
  return findTranslationReferences(parsers, doc, position).find((r) => rangeContains(r.range, position));
}
