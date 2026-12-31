// Renommer (F2) une route, une clé de traduction, un ID de service ou un paramètre : la
// déclaration du projet (attribut #[Route], clé YAML, élément XML, clé de catalogue YAML/XLIFF)
// et tous les usages statiques de l'index (PHP, Twig, YAML). Le symbole est trouvé comme pour
// « Find All References » (features/symfonyReferences.ts).
//
// Refusé (message) : déclaration hors du projet (bundle, conteneur compilé), nom déjà pris, nom de
// route généré ou composé autrement que par un préfixe, clé de catalogue imbriquée déplacée sous un
// autre parent, ID de service qui est un nom de classe. Les usages de domaine inconnu (variable)
// d'une clé de traduction ne sont pas renommés : leur nombre est renvoyé (`skipped`).

import path from 'node:path';
import type { Position, Range, TextEdit, WorkspaceEdit } from 'vscode-languageserver';
import { t } from '../i18n';
import type { SourceLocation } from '../index/routeIndex';
import type { Usage } from '../index/usageIndex';
import { rangeContains } from '../parsing/stringReferences';
import { offsetAt, positionAt } from '../parsing/twigScan';
import { pathToUri } from '../project/uri';
import { type ReferenceContext, type ReferenceTarget, type SymfonySymbol, symbolAt, usagesOf } from './symfonyReferences';
import { extractUsages } from './usages';

export interface RenameContext extends ReferenceContext {
  projectRoot: string;
  /** Texte d'un fichier : celui de l'éditeur s'il est ouvert, sinon celui du disque. */
  readText(file: string): Promise<string>;
}

export interface RenameFailure {
  error: string;
}

type Renamable = Exclude<SymfonySymbol, { kind: 'template' }>;

/** Emplacement d'un nom à réécrire ; `replace` calcule le texte d'après le nouveau nom complet. */
interface NamePlace {
  path: string;
  range: Range;
  replace: (newName: string) => string | RenameFailure;
}

const isFailure = (x: unknown): x is RenameFailure => typeof x === 'object' && x !== null && 'error' in x;

function rel(ctx: RenameContext, file: string): string {
  return path.relative(ctx.projectRoot, file).split(path.sep).join('/');
}

function insideProject(ctx: RenameContext, file: string): boolean {
  const r = rel(ctx, file);
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r) && !/^(vendor|var|node_modules)\//.test(r);
}

function currentName(symbol: Renamable): string {
  switch (symbol.kind) {
    case 'route':
    case 'parameter':
      return symbol.name;
    case 'translation':
      return symbol.key;
    case 'service':
      return symbol.ids[0]!;
  }
}

function placeRange(text: string, start: number, end: number): Range {
  return { start: positionAt(text, start), end: positionAt(text, end) };
}

// ---------------------------------------------------------------------------------------------
// Noms dans les déclarations

/** Clé YAML qui commence à `offset` (contenu entre guillemets s'il y en a). */
function yamlKeyAt(text: string, offset: number): { start: number; end: number; quoted: boolean } | undefined {
  const quote = text[offset];
  if (quote === "'" || quote === '"') {
    for (let i = offset + 1; i < text.length; i++) {
      if (quote === "'" && text[i] === "'" && text[i + 1] === "'") {
        i++;
        continue;
      }
      if (quote === '"' && text[i] === '\\') {
        i++;
        continue;
      }
      if (text[i] === quote) return { start: offset + 1, end: i, quoted: true };
      if (text[i] === '\n') return undefined;
    }
    return undefined;
  }
  const m = /^[^\n#]*?(?=\s*:(?:\s|$))/.exec(text.slice(offset));
  return m && m[0] !== '' ? { start: offset, end: offset + m[0].length, quoted: false } : undefined;
}

/** Texte d'une clé YAML non entourée de guillemets : guillemets ajoutés si nécessaire. */
function plainYamlKey(name: string): string {
  return /^[A-Za-z0-9_][\w.\-\\/]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

/** Fin (index après `]`) de l'attribut PHP qui commence à `offset`. */
function attributeEnd(text: string, offset: number): number {
  let depth = 0;
  for (let i = offset; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') {
      depth--;
      if (depth === 0 && c === ']') return i + 1;
    }
  }
  return text.length;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function routePlaces(ctx: RenameContext, name: string): Promise<NamePlace[] | RenameFailure> {
  const declaration = ctx.routes.get(name)?.declaration;
  if (!declaration || !insideProject(ctx, declaration.path)) return { error: t('Declaration of "{0}" not found in the project.', name) };
  const text = await ctx.readText(declaration.path);
  const offset = offsetAt(text, declaration);
  let written: { start: number; end: number; quoted?: boolean } | undefined;
  if (declaration.path.endsWith('.php')) {
    const region = text.slice(offset, attributeEnd(text, offset));
    const m = /\bname\s*:\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(region);
    if (!m) return { error: t('Automatically generated route name: add "name:" to the #[Route] attribute.') };
    const start = offset + m.index + m[0].length - 1 - m[2]!.length;
    written = { start, end: start + m[2]!.length, quoted: true };
  } else if (/\.ya?ml$/.test(declaration.path)) {
    written = yamlKeyAt(text, offset);
  } else if (declaration.path.endsWith('.xml')) {
    const end = text.indexOf('>', offset);
    const m = /\bid\s*=\s*(["'])(.*?)\1/.exec(text.slice(offset, end < 0 ? undefined : end));
    if (m) {
      const start = offset + m.index + m[0].length - 1 - m[2]!.length;
      written = { start, end: start + m[2]!.length, quoted: true };
    }
  }
  if (!written) return { error: t('Declaration of "{0}" not found in the project.', name) };
  const value = text.slice(written.start, written.end);
  if (!name.endsWith(value)) return { error: t('Composed route name (prefix or locale): rename "{0}" in its declaration.', value) };
  const prefix = name.slice(0, name.length - value.length);
  const quoted = written.quoted ?? false;
  return [
    {
      path: declaration.path,
      range: placeRange(text, written.start, written.end),
      replace: (newName) => {
        if (!newName.startsWith(prefix) || newName.length === prefix.length) {
          return { error: t('The name must keep the "{0}" prefix of the class or import.', prefix) };
        }
        const rest = newName.slice(prefix.length);
        return quoted || !/\.ya?ml$/.test(declaration.path) ? rest : plainYamlKey(rest);
      },
    },
  ];
}

/** Clé YAML (service, paramètre) déclarée à l'emplacement. */
async function yamlKeyPlace(ctx: RenameContext, declaration: SourceLocation | undefined, name: string): Promise<NamePlace[] | RenameFailure> {
  if (!declaration || !insideProject(ctx, declaration.path) || !/\.ya?ml$/.test(declaration.path)) {
    return { error: t('Declaration of "{0}" not found in the project.', name) };
  }
  const text = await ctx.readText(declaration.path);
  const key = yamlKeyAt(text, offsetAt(text, declaration));
  if (!key || text.slice(key.start, key.end) !== name) return { error: t('Declaration of "{0}" not found in the project.', name) };
  return [{ path: declaration.path, range: placeRange(text, key.start, key.end), replace: (n) => (key.quoted ? n : plainYamlKey(n)) }];
}

async function translationPlaces(ctx: RenameContext, key: string, domain: string): Promise<NamePlace[] | RenameFailure> {
  const places: NamePlace[] = [];
  for (const entry of ctx.translations.translations(domain, key).values()) {
    const file = entry.location.path;
    if (!insideProject(ctx, file)) return { error: t('The key "{0}" is declared outside the project ({1}).', key, path.basename(file)) };
    const text = await ctx.readText(file);
    const offset = offsetAt(text, entry.location);
    if (/\.(xlf|xliff)$/i.test(file)) {
      // Unité : `id` et `resname` égaux à la clé, contenu de `<source>`.
      const close = /<\/(trans-unit|unit)\s*>/.exec(text.slice(offset));
      const region = text.slice(offset, close ? offset + close.index : undefined);
      const escaped = escapeRegExp(escapeXml(key));
      for (const m of region.matchAll(new RegExp(`\\b(?:id|resname)\\s*=\\s*(["'])${escaped}\\1|<source>\\s*(${escaped})\\s*</source>`, 'g'))) {
        const inner = m[2] !== undefined ? m[0].indexOf(m[2], '<source>'.length) : m[0].indexOf(m[1]!) + 1;
        const start = offset + m.index! + inner;
        places.push({ path: file, range: placeRange(text, start, start + escapeXml(key).length), replace: (n) => escapeXml(n) });
      }
      continue;
    }
    if (!/\.(ya?ml|json)$/i.test(file)) return { error: `Catalogue non modifiable : ${rel(ctx, file)}.` };
    const token = yamlKeyAt(text, offset);
    if (!token) return { error: t('Key "{0}" not found in {1}.', key, rel(ctx, file)) };
    const written = text.slice(token.start, token.end);
    const parent = key.endsWith(written) ? key.slice(0, key.length - written.length) : undefined;
    if (parent === undefined || (parent !== '' && !parent.endsWith('.'))) return { error: t('Key "{0}" not found in {1}.', key, rel(ctx, file)) };
    places.push({
      path: file,
      range: placeRange(text, token.start, token.end),
      replace: (newName) => {
        if (!newName.startsWith(parent) || newName.length === parent.length) {
          return { error: t('Nested key in {0}: only what follows "{1}" can change.', rel(ctx, file), parent) };
        }
        const rest = newName.slice(parent.length);
        return token.quoted ? rest.replace(/'/g, "''") : plainYamlKey(rest);
      },
    });
  }
  return places;
}

async function declarationPlaces(ctx: RenameContext, symbol: Renamable): Promise<NamePlace[] | RenameFailure> {
  switch (symbol.kind) {
    case 'route':
      return routePlaces(ctx, symbol.name);
    case 'translation':
      if (symbol.domain === undefined) return { error: t('Unknown translation domain: rename from the catalogue, or from a usage whose domain is known.') };
      return translationPlaces(ctx, symbol.key, symbol.domain);
    case 'service': {
      const id = symbol.ids[0]!;
      if (id.includes('\\')) return { error: t('The ID "{0}" is a class name: rename the class.', id) };
      return yamlKeyPlace(ctx, ctx.services.getService(id)?.declaration, id);
    }
    case 'parameter':
      return yamlKeyPlace(ctx, ctx.services.getParameter(symbol.name)?.declaration, symbol.name);
  }
}

// ---------------------------------------------------------------------------------------------
// Usages

function matches(symbol: Renamable, usage: Usage): boolean {
  switch (symbol.kind) {
    case 'route':
      return usage.kind === 'route' && usage.name === symbol.name;
    case 'translation':
      return usage.kind === 'translation' && usage.name === symbol.key;
    case 'service':
      return usage.kind === 'service' && symbol.ids.includes(usage.name);
    case 'parameter':
      return usage.kind === 'parameter' && usage.name === symbol.name;
  }
}

/** Usages du symbole ; le document ouvert de la demande remplace sa version indexée. */
function usagePlaces(ctx: RenameContext, target: ReferenceTarget, symbol: Renamable): { places: NamePlace[]; skipped: number } {
  const indexed = usagesOf(ctx, symbol).filter((u) => !target.doc || u.path !== target.path);
  const current = target.doc ? extractUsages(ctx.parsers, target.doc).filter((u) => matches(symbol, u)) : [];
  let skipped = 0;
  const places: NamePlace[] = [];
  for (const u of [...indexed, ...current]) {
    if (symbol.kind === 'translation' && u.domain !== symbol.domain) {
      skipped++;
      continue;
    }
    places.push({ path: u.path, range: u.range, replace: (n) => n });
  }
  return { places, skipped };
}

// ---------------------------------------------------------------------------------------------
// Requêtes

async function renamableAt(ctx: RenameContext, target: ReferenceTarget, position: Position) {
  const symbol = symbolAt(ctx, target, position);
  if (!symbol || symbol.kind === 'template' || (symbol.kind === 'service' && (symbol.fromClass || symbol.ids.length !== 1))) return undefined;
  const declarations = await declarationPlaces(ctx, symbol);
  if (isFailure(declarations)) return { symbol, failure: declarations };
  const usages = usagePlaces(ctx, target, symbol);
  // Le curseur doit être sur le nom : un usage, ou le nom dans la déclaration.
  const here = [...usages.places, ...declarations].find((p) => p.path === target.path && rangeContains(p.range, position));
  return here ? { symbol, declarations, usages, here } : undefined;
}

/** textDocument/prepareRename : plage du nom et nom complet ; null si rien à renommer ici. */
export async function prepareSymfonyRename(
  ctx: RenameContext,
  target: ReferenceTarget,
  position: Position,
): Promise<{ range: Range; placeholder: string } | RenameFailure | null> {
  const found = await renamableAt(ctx, target, position);
  if (!found) return null;
  if ('failure' in found) return found.failure!;
  return { range: found.here.range, placeholder: currentName(found.symbol) };
}

function validate(ctx: RenameContext, symbol: Renamable, newName: string): RenameFailure | undefined {
  if (newName === '' || /[\s'"`\\%@]/.test(newName.replace(/\\/g, symbol.kind === 'translation' ? '' : '\\'))) {
    if (!(symbol.kind === 'translation' && newName !== '' && !/[\n\r]/.test(newName))) return { error: t('Invalid name: "{0}".', newName) };
  }
  switch (symbol.kind) {
    case 'route':
      return ctx.routes.get(newName) ? { error: t('The route "{0}" already exists.', newName) } : undefined;
    case 'translation':
      return ctx.translations.translations(symbol.domain!, newName).size > 0
        ? { error: t('The key "{0}" already exists in the "{1}" domain.', newName, symbol.domain ?? '') }
        : undefined;
    case 'service':
      return ctx.services.getService(newName) ? { error: t('The service "{0}" already exists.', newName) } : undefined;
    case 'parameter':
      return ctx.services.getParameter(newName) ? { error: t('The parameter "{0}" already exists.', newName) } : undefined;
  }
}

/** textDocument/rename : modifications (déclaration et usages) et nombre d'usages non renommés. */
export async function symfonyRename(
  ctx: RenameContext,
  target: ReferenceTarget,
  position: Position,
  newName: string,
): Promise<{ edit: WorkspaceEdit; skipped: number } | RenameFailure | null> {
  const found = await renamableAt(ctx, target, position);
  if (!found) return null;
  if ('failure' in found) return found.failure!;
  const { symbol, declarations, usages } = found;
  const name = newName.trim();
  if (name === currentName(symbol)) return { edit: { changes: {} }, skipped: 0 };
  const invalid = validate(ctx, symbol, name);
  if (invalid) return invalid;
  const changes: Record<string, TextEdit[]> = {};
  for (const place of [...declarations, ...usages.places]) {
    const text = place.replace(name);
    if (isFailure(text)) return text;
    (changes[pathToUri(place.path)] ??= []).push({ range: place.range, newText: text });
  }
  return { edit: { changes }, skipped: usages.skipped };
}
