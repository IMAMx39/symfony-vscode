// Ce dont les fonctionnalités Twig avancées (blocs, variables, filtres/fonctions/tests, composants)
// ont besoin, et petits utilitaires communs.

import type { LocationLink, Range } from 'vscode-languageserver';
import type { ComponentIndex } from '../index/componentIndex';
import type { SourceLocation } from '../index/routeIndex';
import type { TemplateIndex } from '../index/templateIndex';
import type { TwigCallableIndex } from '../index/twigCallableIndex';
import type { UsageIndex } from '../index/usageIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { pathToUri } from '../project/uri';
import type { TypeContext } from './twigTypes';

export interface TwigContext {
  parsers: Parsers;
  projectRoot: string;
  templates: TemplateIndex;
  /** Variables transmises aux templates : portées par les usages de type template. */
  usages: UsageIndex;
  callables: TwigCallableIndex;
  components: ComponentIndex;
  /** Variables globales : `app` et `twig.globals`. */
  globals: readonly string[];
  /** Texte d'un fichier : celui de l'éditeur s'il est ouvert, sinon celui du disque. */
  readText(file: string): Promise<string>;
  /** Classes PHP et entités : types des variables (propriétés des objets). Absent : pas de types. */
  types?: TypeContext;
}

/** Noms logiques du document (un template peut en avoir plusieurs : `admin/x`, `@Admin/x`). */
export function documentTemplateNames(ctx: TwigContext, doc: ParsedDocument): string[] {
  return doc.path ? ctx.templates.namesOf(doc.path) : [];
}

export function link(origin: Range, path: string, at: Range | SourceLocation): LocationLink {
  const range = 'start' in at ? at : { start: { line: at.line, character: at.character }, end: { line: at.line, character: at.character } };
  return { originSelectionRange: origin, targetUri: pathToUri(path), targetRange: range, targetSelectionRange: range };
}

export const FILE_START: Range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
