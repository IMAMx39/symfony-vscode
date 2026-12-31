// Diagnostic : service ou paramètre inconnu dans le YAML de config/. Seulement avec le XML du
// conteneur compilé (sans lui, l'index ignore les services des bundles : faux positifs).

import path from 'node:path';
import { type Diagnostic, DiagnosticSeverity, type Position } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { type ServiceContext, findSymbolReferences } from './serviceReferences';

/** Nom de paramètre plausible (les autres `%…%` sont plus probablement du texte). */
const PARAMETER_NAME = /^[\w\\.-]+$/;

function inConfig(projectRoot: string, file: string | undefined): boolean {
  if (!file) return false;
  const rel = path.relative(projectRoot, file).split(path.sep);
  return rel[0] === 'config' && rel.length > 1;
}

/** La position est sous une clé `services:` (définitions de services, éventuellement dans when@env). */
function underServices(doc: ParsedDocument, position: Position): boolean {
  let node: Node | null = doc.tree.rootNode.descendantForPosition({ row: position.line, column: position.character });
  for (; node; node = node.parent) {
    if (node.type === 'block_mapping_pair' && node.childForFieldName('key')?.text === 'services') return true;
  }
  return false;
}

export function serviceDiagnostics(ctx: ServiceContext, doc: ParsedDocument): Diagnostic[] {
  if (doc.grammar !== 'yaml' || !ctx.services.hasContainer || !inConfig(ctx.projectRoot, doc.path)) return [];
  const diagnostics: Diagnostic[] = [];
  for (const ref of findSymbolReferences(ctx.parsers, doc)) {
    if (ref.unclosed || ref.name === '') continue;
    if (ref.kind === 'service') {
      // `@?id` et `decorates:` (decoration_on_invalid) tolèrent un service absent.
      if (ref.optional || ref.key === 'decorates' || ctx.services.hasService(ref.name)) continue;
      // `@XBundle/Resources/…` : chemin de ressource (routes, imports), pas un ID.
      if (ref.name.includes('/')) continue;
      // `alias:` / `parent:` ailleurs que dans une définition de service (mapping Doctrine…).
      if (ref.key !== undefined && !underServices(doc, ref.range.start)) continue;
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: ref.range,
        message: t('Unknown service: "{0}"', ref.name),
        source: 'symfony',
        code: 'service-not-found',
      });
    } else {
      // Paramètres de compilation (`.x`) : retirés du conteneur final.
      if (ref.name.startsWith('.') || !PARAMETER_NAME.test(ref.name) || ctx.services.getParameter(ref.name)) continue;
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: ref.range,
        message: t('Unknown parameter: "{0}"', ref.name),
        source: 'symfony',
        code: 'parameter-not-found',
      });
    }
  }
  return diagnostics;
}
