// Références inverses (« Find All References ») : templates, routes, clés de traduction, services
// et paramètres. Le symbole sous le curseur est cherché dans cet ordre :
//   1. une chaîne reconnue : nom de template ou de route, clé de traduction, '@service', '%paramètre%' ;
//   2. une déclaration sur la ligne : route (#[Route], clé YAML, <route> XML), clé de catalogue
//      (YAML : ligne exacte ; XLIFF : unité qui contient la ligne), service ou paramètre (clé YAML) ;
//   3. le nom d'une classe PHP déclarée : les services de cette classe (ID = FQCN, alias) ;
//   4. dans un template Twig, hors chaîne : le template lui-même.
// Les usages viennent de l'index des usages (index/usageIndex.ts) ; les déclarations, des autres index.

import type { Location, Position, Range } from 'vscode-languageserver';
import type { RouteIndex, RouteInfo, SourceLocation } from '../index/routeIndex';
import type { ServiceIndex } from '../index/serviceIndex';
import { type TemplateIndex, normalizeTemplateName } from '../index/templateIndex';
import type { TranslationIndex } from '../index/translationIndex';
import { type Usage, type UsageIndex, compareUsages } from '../index/usageIndex';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { stringNodeAt } from '../parsing/stringReferences';
import { pathToUri } from '../project/uri';
import { fileScope } from '../sources/php/phpNames';
import { isCertainRouteReference, routeReferenceAt } from './routeReferences';
import { symbolReferenceAt } from './serviceReferences';
import { templateReferenceAt } from './templateReferences';
import { domainsFor } from './translationHover';
import { translationReferenceAt } from './translationReferences';

/** Ce dont les références inverses et les CodeLens ont besoin. */
export interface ReferenceContext {
  parsers: Parsers;
  usages: UsageIndex;
  templates: TemplateIndex;
  routes: RouteIndex;
  translations: TranslationIndex;
  services: ServiceIndex;
}

export type SymfonySymbol =
  /** `file` : fichier que Twig charge pour ce nom (undefined : template introuvable). */
  | { kind: 'template'; name: string; file: string | undefined }
  | { kind: 'route'; name: string }
  /** `domain` undefined : domaine inconnu statiquement (toutes les déclarations de la clé). */
  | { kind: 'translation'; key: string; domain: string | undefined }
  /** `fromClass` : services trouvés depuis une classe PHP (sa déclaration est la classe elle-même). */
  | { kind: 'service'; ids: string[]; fromClass?: string }
  | { kind: 'parameter'; name: string };

/** Fichier où la référence est demandée ; `doc` absent pour un fichier non parsé (XML, XLIFF). */
export interface ReferenceTarget {
  path: string;
  doc?: ParsedDocument;
}

// ---------------------------------------------------------------------------------------------
// Symbole sous le curseur

function symbolInString(ctx: ReferenceContext, doc: ParsedDocument, position: Position): SymfonySymbol | undefined {
  const template = templateReferenceAt(ctx.parsers, doc, position);
  if (template) {
    if (template.dynamic || template.name === '') return undefined;
    const name = normalizeTemplateName(template.name);
    return { kind: 'template', name, file: ctx.templates.resolve(name)[0]?.path };
  }
  const route = routeReferenceAt(ctx.parsers, doc, position);
  if (route) {
    return route.dynamic || route.name === '' || !isCertainRouteReference(route) ? undefined : { kind: 'route', name: route.name };
  }
  const translation = translationReferenceAt(ctx.parsers, doc, position);
  if (translation) {
    if (translation.kind !== 'key' || translation.dynamic || translation.name === '') return undefined;
    return { kind: 'translation', key: translation.name, domain: translation.domain };
  }
  const symbol = symbolReferenceAt(ctx.parsers, doc, position);
  if (symbol && symbol.name !== '' && !symbol.unclosed) {
    return symbol.kind === 'service' ? { kind: 'service', ids: [symbol.name] } : { kind: 'parameter', name: symbol.name };
  }
  return undefined;
}

function isAt(location: SourceLocation | undefined, file: string, line: number): boolean {
  return location?.path === file && location.line === line;
}

/** Route déclarée sur la ligne ; plusieurs attributs sur une ligne : le dernier commencé avant le curseur. */
function routeDeclaredAt(routes: RouteIndex, file: string, position: Position): RouteInfo | undefined {
  const onLine = routes.all().filter((r) => isAt(r.declaration, file, position.line));
  const before = onLine
    .filter((r) => r.declaration!.character <= position.character)
    .sort((a, b) => b.declaration!.character - a.declaration!.character);
  return before[0] ?? onLine[0];
}

function catalogueEntryAt(translations: TranslationIndex, file: string, position: Position): SymfonySymbol | undefined {
  const entries = translations.entriesIn(file);
  if (entries.length === 0) return undefined;
  // XLIFF : la position retenue est celle de l'unité, qui s'étend sur plusieurs lignes.
  const entry = /\.(xlf|xliff)$/i.test(file)
    ? entries.filter((e) => e.location.line <= position.line).at(-1)
    : entries.find((e) => e.location.line === position.line);
  return entry && { kind: 'translation', key: entry.key, domain: entry.domain };
}

/** Clé YAML de la ligne (`  app.mailer:`, `'App\X':`), sans guillemets. */
function yamlKey(line: string): string | undefined {
  const m = /^\s*(?:'([^']*)'|"([^"]*)"|([^\s#'"{[][^#]*?))\s*:(?:\s|$)/.exec(line);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

function yamlDeclarationAt(ctx: ReferenceContext, doc: ParsedDocument, file: string, position: Position): SymfonySymbol | undefined {
  if (doc.grammar !== 'yaml') return undefined;
  const key = yamlKey(doc.text.split(/\r?\n/)[position.line] ?? '');
  if (!key) return undefined;
  // La clé doit être l'ID : la déclaration d'un prototype (`App\:`) est partagée par ses services.
  if (isAt(ctx.services.getService(key)?.declaration, file, position.line)) return { kind: 'service', ids: [key] };
  if (isAt(ctx.services.getParameter(key)?.declaration, file, position.line)) return { kind: 'parameter', name: key };
  return undefined;
}

/** Nom d'une classe PHP déclarée sous le curseur → ses services. */
function classAt(ctx: ReferenceContext, doc: ParsedDocument, position: Position): SymfonySymbol | undefined {
  if (doc.grammar !== 'php') return undefined;
  const node = doc.tree.rootNode.descendantForPosition({ row: position.line, column: position.character });
  const cls = node?.parent;
  if (node?.type !== 'name' || cls?.type !== 'class_declaration' || cls.childForFieldName('name')?.id !== node.id) return undefined;
  const { namespace } = fileScope(doc.tree.rootNode);
  const fqcn = namespace ? `${namespace}\\${node.text}` : node.text;
  const ids = ctx.services
    .definitions()
    .filter((d) => !d.abstract && ctx.services.resolveClass(d.id) === fqcn)
    .map((d) => d.id);
  return ids.length > 0 ? { kind: 'service', ids, fromClass: fqcn } : undefined;
}

function currentTemplate(ctx: ReferenceContext, doc: ParsedDocument, file: string, position: Position): SymfonySymbol | undefined {
  if (doc.grammar !== 'twig' || stringNodeAt(doc, position)) return undefined;
  const name = ctx.templates.namesOf(file)[0];
  return name === undefined ? undefined : { kind: 'template', name, file };
}

export function symbolAt(ctx: ReferenceContext, target: ReferenceTarget, position: Position): SymfonySymbol | undefined {
  const { doc, path: file } = target;
  if (doc) {
    const inString = symbolInString(ctx, doc, position);
    if (inString) return inString;
  }
  const route = routeDeclaredAt(ctx.routes, file, position);
  if (route) return { kind: 'route', name: route.name };
  const entry = catalogueEntryAt(ctx.translations, file, position);
  if (entry) return entry;
  if (!doc) return undefined;
  return yamlDeclarationAt(ctx, doc, file, position) ?? classAt(ctx, doc, position) ?? currentTemplate(ctx, doc, file, position);
}

// ---------------------------------------------------------------------------------------------
// Usages et déclarations d'un symbole

function merged(groups: ReadonlyArray<readonly Usage[]>): Usage[] {
  return groups.flat().sort(compareUsages);
}

export function usagesOf(ctx: ReferenceContext, symbol: SymfonySymbol): readonly Usage[] {
  const { usages } = ctx;
  switch (symbol.kind) {
    case 'template': {
      const { file } = symbol;
      if (!file) return usages.usages('template', symbol.name);
      // Tous les noms qui mènent à ce fichier (`admin/x.html.twig`, `@Admin/x.html.twig`…).
      const names = usages.names('template').filter((n) => ctx.templates.resolve(n)[0]?.path === file);
      return merged(names.map((n) => usages.usages('template', n)));
    }
    case 'route':
      return usages.usages('route', symbol.name);
    case 'translation':
      return usages
        .usages('translation', symbol.key)
        .filter((u) => symbol.domain === undefined || u.domain === undefined || u.domain === symbol.domain);
    case 'service':
      return merged(symbol.ids.map((id) => usages.usages('service', id)));
    case 'parameter':
      return usages.usages('parameter', symbol.name);
  }
}

export function declarationsOf(ctx: ReferenceContext, symbol: SymfonySymbol): SourceLocation[] {
  switch (symbol.kind) {
    case 'template':
      return symbol.file ? [{ path: symbol.file, line: 0, character: 0 }] : [];
    case 'route': {
      const declaration = ctx.routes.get(symbol.name)?.declaration;
      return declaration ? [declaration] : [];
    }
    case 'translation':
      return domainsFor(ctx.translations, symbol.key, symbol.domain).flatMap((d) =>
        [...ctx.translations.translations(d, symbol.key).values()].map((e) => e.location),
      );
    case 'service': {
      if (symbol.fromClass) return [];
      const found = symbol.ids.map((id) => ctx.services.getService(id)?.declaration).filter((d): d is SourceLocation => !!d);
      return found.filter((d, i) => found.findIndex((o) => o.path === d.path && o.line === d.line) === i);
    }
    case 'parameter': {
      const declaration = ctx.services.getParameter(symbol.name)?.declaration;
      return declaration ? [declaration] : [];
    }
  }
}

export function usageLocation(usage: Usage): Location {
  return { uri: pathToUri(usage.path), range: usage.range };
}

function declarationLocation(d: SourceLocation): Location {
  const at = { line: d.line, character: d.character };
  const range: Range = { start: at, end: at };
  return { uri: pathToUri(d.path), range };
}

/** Réponse à textDocument/references ; null si le curseur n'est sur aucun symbole Symfony. */
export function symfonyReferences(
  ctx: ReferenceContext,
  target: ReferenceTarget,
  position: Position,
  includeDeclaration: boolean,
): Location[] | null {
  const symbol = symbolAt(ctx, target, position);
  if (!symbol) return null;
  const declarations = includeDeclaration ? declarationsOf(ctx, symbol).map(declarationLocation) : [];
  return [...declarations, ...usagesOf(ctx, symbol).map(usageLocation)];
}
