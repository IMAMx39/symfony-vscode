// Complétion Twig hors chaînes : filtres après `|`, tests après `is`, fonctions et variables en
// début d'opérande, noms de blocs dans `{% block %}` ; et dans les chaînes de `block('…')` et des
// composants. Les chaînes des autres contextes (templates, routes, traductions) ont leurs
// propres fournisseurs.

import path from 'node:path';
import { type CompletionItem, CompletionItemKind, type MarkupContent, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { offsetAt, twigCursorContext } from '../parsing/twigScan';
import { parseTemplateProps } from '../sources/twig/components';
import type { TwigCallable, TwigCallableKind } from '../sources/twig/twigExtensions';
import { blockFunctionCompletion, blockTagCompletion } from './twigBlocks';
import { componentCompletion } from './twigComponents';
import { type TwigContext, documentTemplateNames } from './twigContext';
import { memberCompletion } from './twigMembers';
import { type LocalVariableKind, localVariables } from './twigVariables';

/** `|` : filtres. `<twig:` se complète à la frappe du nom (`:` serait trop fréquent dans les hashes). */
export const TWIG_TRIGGER_CHARACTERS = ['|', '#'];

const LOCAL_DETAIL: Record<LocalVariableKind, () => string> = {
  set: () => '{% set %}',
  for: () => '{% for %}',
  loop: () => t('loop variable'),
  import: () => t('imported macros'),
  'macro-argument': () => t('macro argument'),
  macro: () => t('imported macro'),
};

export interface TemplateVariableCandidate {
  name: string;
  detail: string;
  documentation?: string;
  kind: CompletionItemKind;
}

function shortClass(fqcn: string | undefined): string {
  return fqcn ? fqcn.slice(fqcn.lastIndexOf('\\') + 1) : '';
}

function callableItem(c: TwigCallable, range: Range, index: number): CompletionItem {
  const documentation: MarkupContent | undefined = c.extension
    ? { kind: MarkupKind.Markdown, value: `\`${c.name}${c.signature !== undefined ? `(${c.signature})` : ''}\`\n\n${c.extension}` }
    : undefined;
  return {
    label: c.name,
    kind: c.kind === 'test' ? CompletionItemKind.Keyword : CompletionItemKind.Function,
    labelDetails: { ...(c.signature !== undefined ? { detail: `(${c.signature})` } : {}), description: shortClass(c.extension) },
    ...(c.extension ? { detail: c.extension } : {}),
    ...(documentation ? { documentation } : {}),
    sortText: `1${String(index).padStart(5, '0')}`,
    textEdit: { range, newText: c.name },
  };
}

function callableItems(ctx: TwigContext, kind: TwigCallableKind, range: Range): CompletionItem[] {
  return ctx.callables.all(kind).map((c, i) => callableItem(c, range, i));
}

/**
 * Variables visibles à la position : déclarées dans le template, transmises par le code qui le
 * rend, props d'un composant, globales. La première source d'un nom l'emporte.
 */
export function visibleVariables(ctx: TwigContext, doc: ParsedDocument, offset: number): TemplateVariableCandidate[] {
  const byName = new Map<string, TemplateVariableCandidate>();
  const add = (v: TemplateVariableCandidate) => {
    if (!byName.has(v.name)) byName.set(v.name, v);
  };
  const scope = localVariables(doc, offset);
  for (const v of scope.variables) {
    add({ name: v.name, detail: LOCAL_DETAIL[v.kind](), kind: v.kind === 'macro' ? CompletionItemKind.Function : CompletionItemKind.Variable });
  }
  if (!scope.inMacro) {
    const names = documentTemplateNames(ctx, doc);
    const sources = new Map<string, Set<string>>();
    for (const name of names) {
      for (const usage of ctx.usages.usages('template', name)) {
        for (const v of usage.variables ?? []) {
          const set = sources.get(v.name) ?? new Set<string>();
          set.add(path.relative(ctx.projectRoot, usage.path).split(path.sep).join('/'));
          sources.set(v.name, set);
        }
      }
    }
    for (const [name, files] of [...sources].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const list = [...files].sort();
      add({
        name,
        detail: `${t('passed by {0}', list[0]!)}${list.length > 1 ? ` (+${list.length - 1})` : ''}`,
        documentation: list.map((f) => `- ${f}`).join('\n'),
        kind: CompletionItemKind.Variable,
      });
    }
    for (const name of names) {
      const component = ctx.components.forTemplate(name);
      if (!component) continue;
      const props = component.class ? component.class.props : doc.path ? parseTemplateProps(doc.path, doc.text) : [];
      for (const p of props) add({ name: p.name, detail: t('prop of {0}', component.name), kind: CompletionItemKind.Property });
      if (component.class) add({ name: 'this', detail: component.class.fqcn, kind: CompletionItemKind.Variable });
      add({ name: 'attributes', detail: 'ComponentAttributes', kind: CompletionItemKind.Variable });
    }
  }
  for (const name of ctx.globals) add({ name, detail: name === 'app' ? 'Symfony\\Bridge\\Twig\\AppVariable' : t('global (twig.globals)'), kind: CompletionItemKind.Variable });
  return [...byName.values()];
}

export async function twigCompletion(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  if (doc.grammar !== 'twig') return null;
  const strings = (await componentCompletion(ctx, doc, position)) ?? (await blockFunctionCompletion(ctx, doc, position));
  if (strings) return strings;

  const offset = offsetAt(doc.text, position);
  const context = twigCursorContext(doc.text, offset);
  if (!context) return null;
  switch (context.kind) {
    case 'none':
      return null;
    case 'filter':
      return callableItems(ctx, 'filter', context.range);
    case 'test':
      return callableItems(ctx, 'test', context.range);
    case 'block':
      return blockTagCompletion(ctx, doc, position, context.range);
    case 'member':
      return memberCompletion(ctx, doc, offset, context);
    case 'expression': {
      const variables = visibleVariables(ctx, doc, offset).map(
        (v, i): CompletionItem => ({
          label: v.name,
          kind: v.kind,
          detail: v.detail,
          ...(v.documentation ? { documentation: { kind: MarkupKind.Markdown, value: v.documentation } } : {}),
          sortText: `0${String(i).padStart(5, '0')}`,
          textEdit: { range: context.range, newText: v.name },
        }),
      );
      return [...variables, ...callableItems(ctx, 'function', context.range)];
    }
  }
}
