// Aller à la définition dans un template Twig, hors chaînes de templates/routes/traductions :
// composant, bloc, filtre/fonction/test (déclaration dans l'extension PHP), variable (`{% set %}`,
// boucle, clé du tableau passé par render(), prop de composant).

import type { LocationLink, Position, Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import type { ParsedDocument } from '../parsing/documents';
import { offsetAt } from '../parsing/twigScan';
import { parseTemplateProps } from '../sources/twig/components';
import type { TwigCallableKind } from '../sources/twig/twigExtensions';
import { blockDefinition } from './twigBlocks';
import { componentDefinition } from './twigComponents';
import { type TwigContext, documentTemplateNames, link } from './twigContext';
import { memberDefinition } from './twigMembers';
import { localVariables } from './twigVariables';

function nodeRange(node: Node): Range {
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column },
    end: { line: node.endPosition.row, character: node.endPosition.column },
  };
}

const CALLABLE_NODES: Record<string, TwigCallableKind> = { filter_identifier: 'filter', function_identifier: 'function', test: 'test' };

function callableDefinition(ctx: TwigContext, node: Node): LocationLink[] | null {
  const kind = CALLABLE_NODES[node.type];
  if (!kind) return null;
  const callable = ctx.callables.get(kind, node.text.replace(/\s+/g, ' '));
  if (!callable?.location) return null;
  return [link(nodeRange(node), callable.location.path, callable.location)];
}

/** Nom de variable sous le curseur : premier segment d'un nœud `variable` (`user` dans `user.name`). */
function variableAt(doc: ParsedDocument, node: Node, position: Position): { name: string; range: Range } | undefined {
  if (node.type !== 'variable' || node.parent?.type === 'hash_key') return undefined;
  const m = /^[A-Za-z_]\w*/.exec(node.text);
  if (!m || node.startPosition.row !== position.line) return undefined;
  const start = node.startPosition.column;
  if (position.character > start + m[0].length) return undefined;
  return { name: m[0], range: { start: { line: position.line, character: start }, end: { line: position.line, character: start + m[0].length } } };
}

function variableDefinition(ctx: TwigContext, doc: ParsedDocument, node: Node, position: Position): LocationLink[] | null {
  const variable = variableAt(doc, node, position);
  if (!variable || !doc.path) return null;
  const offset = offsetAt(doc.text, position);
  const scope = localVariables(doc, offset);
  const local = scope.variables.findLast((v) => v.name === variable.name);
  if (local) return [link(variable.range, doc.path, local.range)];
  if (scope.inMacro) return null;

  const links: LocationLink[] = [];
  const names = documentTemplateNames(ctx, doc);
  for (const name of names) {
    for (const usage of ctx.usages.usages('template', name)) {
      for (const v of usage.variables ?? []) {
        if (v.name === variable.name) links.push(link(variable.range, usage.path, v.range));
      }
    }
    const component = ctx.components.forTemplate(name);
    const props = component?.class ? component.class.props : component ? parseTemplateProps(doc.path, doc.text) : [];
    const prop = props.find((p) => p.name === variable.name);
    if (prop?.location) links.push(link(variable.range, prop.location.path, prop.location));
  }
  return links.length > 0 ? links : null;
}

export async function twigDefinition(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  if (doc.grammar !== 'twig') return null;
  const component = await componentDefinition(ctx, doc, position);
  if (component) return component;
  const block = await blockDefinition(ctx, doc, position);
  if (block) return block;
  const member = await memberDefinition(ctx, doc, position);
  if (member) return member;
  const node = doc.tree.rootNode.descendantForPosition({ row: position.line, column: position.character });
  if (!node) return null;
  return callableDefinition(ctx, node) ?? variableDefinition(ctx, doc, node, position);
}
