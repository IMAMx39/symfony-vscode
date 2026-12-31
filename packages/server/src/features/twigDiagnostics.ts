// Diagnostic : filtre, fonction ou test Twig inconnu.
// Seulement si l'index Twig est complet (cœur lu dans vendor/, conteneur compilé, extensions toutes
// comprises) : sinon un nom absent peut venir d'un bundle ou d'une déclaration non lue.
// Ignorés : macros importées (`{% from … import x %}`), code incomplet (nœuds ERROR), et noms
// couverts par une déclaration à motif (`new TwigFunction('*_path', …)`).

import { type Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import { t } from '../i18n';
import type { TwigCallableIndex } from '../index/twigCallableIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { TwigCallableKind } from '../sources/twig/twigExtensions';

export interface TwigDiagnosticContext {
  callables: TwigCallableIndex;
  /** Index complet : sans lui, aucun diagnostic. */
  complete: boolean;
}

const CALLABLE_NODES: Record<string, TwigCallableKind> = { filter_identifier: 'filter', function_identifier: 'function', test: 'test' };

const MESSAGES: Record<TwigCallableKind, (name: string) => string> = {
  filter: (n) => t('Unknown Twig filter: "{0}"', n),
  function: (n) => t('Unknown Twig function: "{0}"', n),
  test: (n) => t('Unknown Twig test: "{0}"', n),
};

/** Motifs des noms dynamiques (`*_path`) de chaque type, comme Twig (`*` = un ou plusieurs caractères). */
function patterns(index: TwigCallableIndex, kind: TwigCallableKind): RegExp[] {
  return index
    .all(kind)
    .filter((c) => c.name.includes('*'))
    .map((c) => new RegExp(`^${c.name.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+?)')}$`));
}

/**
 * Noms appelables comme des fonctions grâce à `{% from 'x' import a as b, c %}` (b et c). Lus sur le
 * texte : la grammaire ne comprend pas toujours la liste (nœud ERROR sur `a,`).
 */
function importedMacros(root: Node): Set<string> {
  const names = new Set<string>();
  for (const statement of root.descendantsOfType('from_statement')) {
    const list = /\bimport\s+([\s\S]*?)\s*(?:-?%\})?\s*$/.exec(statement?.text ?? '')?.[1] ?? '';
    for (const item of list.split(',')) {
      const name = /^\s*\w+(?:\s+as\s+(\w+))?/.exec(item);
      if (name) names.add(name[1] ?? name[0].trim());
    }
  }
  return names;
}

/** Directive (enfant de la racine) qui contient une erreur de syntaxe : code en cours de frappe. */
function inBrokenDirective(node: Node): boolean {
  let directive: Node = node;
  while (directive.parent && directive.parent.parent) directive = directive.parent;
  return directive.hasError;
}

export function twigCallableDiagnostics(ctx: TwigDiagnosticContext, doc: ParsedDocument): Diagnostic[] {
  if (doc.grammar !== 'twig' || !ctx.complete) return [];
  const root = doc.tree.rootNode;
  const macros = importedMacros(root);
  const dynamic = new Map<TwigCallableKind, RegExp[]>();
  const diagnostics: Diagnostic[] = [];
  for (const node of root.descendantsOfType(Object.keys(CALLABLE_NODES))) {
    if (!node) continue;
    const kind = CALLABLE_NODES[node.type]!;
    const name = node.text.replace(/\s+/g, ' ');
    if (name === '' || ctx.callables.get(kind, name)) continue;
    // Macros : importées par `from`, ou appelées sur leur alias (`forms.input()`).
    if (kind === 'function' && (macros.has(name) || name.includes('.'))) continue;
    if (!dynamic.has(kind)) dynamic.set(kind, patterns(ctx.callables, kind));
    if (dynamic.get(kind)!.some((re) => re.test(name))) continue;
    if (inBrokenDirective(node)) continue;
    diagnostics.push({
      severity: DiagnosticSeverity.Warning,
      range: {
        start: { line: node.startPosition.row, character: node.startPosition.column },
        end: { line: node.endPosition.row, character: node.endPosition.column },
      },
      message: MESSAGES[kind](name),
      source: 'symfony',
      code: `twig-unknown-${kind}`,
    });
  }
  return diagnostics;
}
