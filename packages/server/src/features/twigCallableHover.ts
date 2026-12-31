// Survol d'un filtre, d'une fonction ou d'un test Twig : signature (format de debug:twig) et
// classe de l'extension qui le déclare.

import { type Hover, MarkupKind, type Position } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import type { TwigCallableKind } from '../sources/twig/twigExtensions';
import type { TwigContext } from './twigContext';

const CALLABLE_NODES: Record<string, TwigCallableKind> = { filter_identifier: 'filter', function_identifier: 'function', test: 'test' };
const KIND_LABEL: Record<TwigCallableKind, () => string> = { filter: () => t('filter'), function: () => t('function'), test: () => t('test') };

export async function twigCallableHover(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<Hover | null> {
  if (doc.grammar !== 'twig') return null;
  const node = doc.tree.rootNode.descendantForPosition({ row: position.line, column: position.character });
  const kind = node ? CALLABLE_NODES[node.type] : undefined;
  if (!node || !kind) return null;
  const name = node.text.replace(/\s+/g, ' ');
  const callable = ctx.callables.get(kind, name);
  if (!callable) return null;
  const lines = ['```twig', `${callable.name}${callable.signature !== undefined ? `(${callable.signature})` : ''}`, '```', ''];
  lines.push(callable.extension ? `${KIND_LABEL[kind]()} · \`${callable.extension}\`` : t('Twig {0}', KIND_LABEL[kind]()));
  return {
    contents: { kind: MarkupKind.Markdown, value: lines.join('\n') },
    range: {
      start: { line: node.startPosition.row, character: node.startPosition.column },
      end: { line: node.endPosition.row, character: node.endPosition.column },
    },
  };
}
