// Clés de configuration des extensions dans config/packages/**/*.yaml :
//   - complétion des clés (racine : extensions et blocs when@ ; options imbriquées, éléments des
//     prototypes comme `firewalls.<nom>`, éléments de liste comme `access_control`) et des valeurs
//     autorisées (énumérations, booléens) ;
//   - survol (type, défaut, valeurs, dépréciation, documentation) et définition (config/reference.php) ;
//   - diagnostic « option inconnue », seulement si la source est fiable (reference.php du projet ou
//     console). Jamais signalés : extensions inconnues (bundle d'un autre environnement), clés sous un
//     nœud variable ou à clés libres, singulier d'un tableau (`adapter` pour `adapters`), éléments
//     implicites d'un nœud activable (`rate_limiter: { login: … }`) et, avec la console (qui
//     n'indique pas les clés libres), clés supplémentaires dans un élément de prototype.
// Le contexte du curseur est lu sur le texte (indentation) : le document en cours de frappe est
// souvent du YAML invalide. Les diagnostics utilisent le document YAML complet.

import path from 'node:path';
import {
  type CompletionItem,
  CompletionItemKind,
  CompletionItemTag,
  type Diagnostic,
  DiagnosticSeverity,
  type Hover,
  InsertTextFormat,
  type LocationLink,
  MarkupKind,
  type Position,
  type Range,
} from 'vscode-languageserver';
import { LineCounter, type YAMLMap, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type ConfigNode, type ConfigReference, childNode, isVariable, normalizeKey } from '../sources/config/configTree';
import { isInside } from './workspaceEdits';

export interface ConfigKeyContext {
  projectRoot: string;
  config: ConfigReference;
}

const ENVIRONMENTS = ['dev', 'prod', 'test'];
const ROOT_KEYS = ['imports', 'parameters', 'services'];

function isConfigFile(ctx: ConfigKeyContext, doc: ParsedDocument): boolean {
  return doc.grammar === 'yaml' && !!doc.path && isInside(path.join(ctx.projectRoot, 'config', 'packages'), doc.path);
}

// ---------------------------------------------------------------------------------------------
// Lecture du texte : lignes, indentation, chemin des clés parentes

interface LineInfo {
  /** Colonne du premier `-` (ou du contenu s'il n'y a pas de tiret). */
  indent: number;
  /** Colonne du contenu (après `- `). */
  content: number;
  dash: boolean;
  /** Clé de la ligne (`clé:`), s'il y en a une. */
  key?: string;
  keyStart?: number;
  /** Texte après les deux-points. */
  rest?: string;
}

function lineInfo(line: string): LineInfo | undefined {
  if (line.trim() === '' || line.trim().startsWith('#')) return undefined;
  const m = /^(\s*)((?:-(?:\s+|$))*)(.*)$/.exec(line)!;
  const indent = m[1]!.length;
  const content = indent + m[2]!.length;
  const k = /^('[^']*'|"[^"]*"|[^\s:#'"{[\]][^:#]*?)\s*:(?:\s+(.*)|$)/.exec(m[3]!);
  const info: LineInfo = { indent, content, dash: m[2]!.length > 0 };
  if (k) {
    info.key = k[1]!.replace(/^(['"])(.*)\1$/, '$2');
    info.keyStart = content;
    info.rest = (k[2] ?? '').trim();
  }
  return info;
}

/** Valeur de la ligne : vide, commentaire ou ancre → la clé ouvre un bloc. */
function opensBlock(info: LineInfo): boolean {
  return info.key !== undefined && (info.rest === '' || /^(?:#|&\S+\s*(?:#.*)?$|[|>])/.test(info.rest!));
}

/**
 * Clés parentes d'une position d'indentation `target` à la ligne `line` (non comprise), de la
 * racine vers la feuille ; `[]` = élément de liste. undefined si le contexte n'est pas un bloc.
 */
function parentPath(lines: readonly string[], line: number, target: number): string[] | undefined {
  const segments: string[] = [];
  let want = target;
  for (let i = line - 1; i >= 0 && want > 0; i--) {
    const info = lineInfo(lines[i]!);
    if (!info) continue;
    if (info.dash && info.content === want) {
      // Clé sœur dans le même élément de liste : on est dans cet élément.
      segments.push('[]');
      want = info.indent;
      continue;
    }
    if (info.content >= want) continue;
    if (!info.key || !opensBlock(info)) return undefined;
    segments.push(info.key);
    if (info.dash) segments.push('[]');
    want = info.dash ? info.indent : info.content;
  }
  return want > 0 ? undefined : segments.reverse();
}

/** Clés déjà écrites au même niveau (même bloc, ou même élément de liste). */
function siblingKeys(lines: readonly string[], line: number, content: number, inItem: boolean): Set<string> {
  const keys = new Set<string>();
  const scan = (from: number, step: 1 | -1) => {
    for (let i = from; i >= 0 && i < lines.length; i += step) {
      const info = lineInfo(lines[i]!);
      if (!info) continue;
      if (info.content < content) break;
      const itemStart = inItem && info.dash && info.content === content;
      // Élément suivant (en descendant) : ses clés ne sont pas des sœurs.
      if (itemStart && step === 1) break;
      if (info.content === content && info.key) keys.add(normalizeKey(info.key));
      // Début de l'élément courant (en remontant) : sa première clé est la dernière sœur.
      if (itemStart) break;
    }
  };
  scan(line - 1, -1);
  scan(line + 1, 1);
  return keys;
}

interface Resolved {
  /** Chemin affiché (`framework.http_cache`, noms libres compris). */
  label: string;
  /** Extension, ou undefined à la racine. */
  extension?: string;
  node?: ConfigNode;
  /** Niveau racine (ou racine d'un when@) : on propose les extensions. */
  root: boolean;
  /** Dans un bloc when@ (pas de when@ imbriqué). */
  inWhen: boolean;
}

/** Nœud désigné par un chemin de clés du fichier (when@ et éléments de liste compris). */
function resolve(config: ConfigReference, segments: readonly string[]): Resolved | undefined {
  let rest = [...segments];
  const inWhen = rest[0]?.startsWith('when@') ?? false;
  if (inWhen) rest = rest.slice(1);
  if (rest.length === 0) return { label: '', root: true, inWhen };
  const [extension, ...keys] = rest;
  let node = config.extensions.get(extension!);
  if (!node) return undefined;
  const label = [extension!];
  for (const key of keys) {
    node = childNode(node, key);
    if (!node) return undefined;
    if (key !== '[]') label.push(key);
  }
  return { label: label.join('.'), extension: extension!, node, root: false, inWhen };
}

// ---------------------------------------------------------------------------------------------
// Présentation

function typeText(node: ConfigNode): string {
  return node.types.filter((t) => t !== 'null' || node.types.length === 1).join('|');
}

function nodeDetail(node: ConfigNode): string {
  const parts: string[] = [];
  const types = node.children || node.prototype ? [typeText(node), t('array')].filter(Boolean).join('|') : typeText(node);
  if (types) parts.push(types);
  if (node.default !== undefined) parts.push(t('default {0}', node.default));
  return parts.join(' · ');
}

function sourceText(config: ConfigReference): string {
  if (config.source === 'reference') return 'config/reference.php';
  if (config.source === 'console') return 'bin/console config:dump-reference';
  return t('built-in table (Symfony 7.4)');
}

function nodeMarkdown(config: ConfigReference, label: string, node: ConfigNode): string {
  const lines = [`**${label}**`];
  const head: string[] = [];
  const types = nodeDetail(node).split(' · ')[0];
  if (types) head.push(`\`${types}\``);
  if (node.default !== undefined) head.push(t('default {0}', `\`${node.default}\``));
  if (node.required) head.push(t('required'));
  if (head.length > 0) lines.push('', head.join(' · '));
  if (node.values?.length) lines.push('', t('Values: {0}', node.values.map((v) => `\`${v}\``).join(', ')));
  if (node.deprecated) lines.push('', t('⚠ Deprecated: {0}', node.deprecated));
  if (node.doc) lines.push('', node.doc);
  if (node.example) lines.push('', t('Example: {0}', `\`${node.example}\``));
  lines.push('', `_${t('Source: {0}', sourceText(config))}_`);
  return lines.join('\n');
}

function indentUnit(lines: readonly string[]): number {
  let unit = Infinity;
  for (const line of lines) {
    const info = lineInfo(line);
    if (info && info.indent > 0) unit = Math.min(unit, info.indent);
  }
  return Number.isFinite(unit) ? unit : 4;
}

// ---------------------------------------------------------------------------------------------
// Complétion

export function configKeyCompletion(ctx: ConfigKeyContext, doc: ParsedDocument, position: Position): CompletionItem[] | null {
  if (!isConfigFile(ctx, doc) || ctx.config.extensions.size === 0) return null;
  const lines = doc.text.split(/\r?\n/);
  const line = lines[position.line] ?? '';
  const before = line.slice(0, position.character);
  const m = /^(\s*)((?:-\s+)*)(.*)$/.exec(before)!;
  const dash = m[2]!.length > 0;
  const indent = m[1]!.length;
  const content = indent + m[2]!.length;
  const text = m[3]!;

  // Valeur : `clé: valeur|`.
  const value = /^([\w.@-]+)\s*:\s+(['"]?)([^'"#]*)$/.exec(text);
  if (value) {
    // `%paramètre%`, `%env(…)%`, `@service` : complétions des services et paramètres.
    if (/^[%@]/.test(value[3]!)) return null;
    const segments = parentPath(lines, position.line, dash ? indent : content);
    if (!segments) return null;
    const resolved = resolve(ctx.config, [...segments, ...(dash ? ['[]'] : []), value[1]!]);
    const node = resolved?.node;
    if (!node) return null;
    const candidates = node.values?.length ? node.values : node.types.includes('bool') && !node.children ? ['true', 'false'] : [];
    if (candidates.length === 0) return null;
    const range: Range = { start: { line: position.line, character: position.character - value[3]!.length }, end: position };
    return candidates.map((v, i) => ({ label: v, kind: CompletionItemKind.EnumMember, sortText: String(i).padStart(4, '0'), textEdit: { range, newText: v } }));
  }

  // Clé : `parti|` (pas de deux-points avant le curseur).
  if (!/^[\w.@-]*$/.test(text)) return null;
  const segments = parentPath(lines, position.line, dash ? indent : content);
  if (!segments) return null;
  const resolved = resolve(ctx.config, dash ? [...segments, '[]'] : segments);
  if (!resolved) return null;
  let end = position.character;
  while (end < line.length && /[\w.@-]/.test(line[end]!)) end++;
  const range: Range = { start: { line: position.line, character: position.character - text.length }, end: { line: position.line, character: end } };
  const siblings = dash ? new Set<string>() : siblingKeys(lines, position.line, content, segments[segments.length - 1] === '[]');
  const step = ' '.repeat(indentUnit(lines));

  if (resolved.root) {
    const names = [...ctx.config.extensions.keys(), ...ROOT_KEYS, ...(resolved.inWhen ? [] : ENVIRONMENTS.map((e) => `when@${e}`))];
    return names
      .filter((n) => !siblings.has(n))
      .map((name, i) => ({
        label: name,
        kind: ctx.config.extensions.has(name) ? CompletionItemKind.Module : CompletionItemKind.Keyword,
        sortText: String(i).padStart(4, '0'),
        insertTextFormat: InsertTextFormat.Snippet,
        textEdit: { range, newText: `${name}:\n${step}$0` },
      }));
  }

  const node = resolved.node!;
  if (!node.children || node.children.size === 0) return null; // nom libre (prototype) ou feuille
  const items: CompletionItem[] = [];
  let i = 0;
  for (const [key, child] of node.children) {
    if (siblings.has(key)) continue;
    const block = !!(child.children || child.prototype);
    items.push({
      label: key,
      kind: block ? CompletionItemKind.Module : CompletionItemKind.Property,
      detail: nodeDetail(child),
      documentation: { kind: MarkupKind.Markdown, value: nodeMarkdown(ctx.config, `${resolved.label}.${key}`, child) },
      sortText: String(i++).padStart(4, '0'),
      ...(child.deprecated ? { tags: [CompletionItemTag.Deprecated] } : {}),
      ...(block ? { insertTextFormat: InsertTextFormat.Snippet } : {}),
      textEdit: { range, newText: block ? `${key}:\n${step}$0` : `${key}: ` },
    });
  }
  return items;
}

// ---------------------------------------------------------------------------------------------
// Survol et définition

function keyAt(ctx: ConfigKeyContext, doc: ParsedDocument, position: Position): { resolved: Resolved; range: Range } | undefined {
  if (!isConfigFile(ctx, doc)) return undefined;
  const lines = doc.text.split(/\r?\n/);
  const info = lineInfo(lines[position.line] ?? '');
  if (!info?.key || info.keyStart === undefined) return undefined;
  const raw = (lines[position.line] ?? '').slice(info.keyStart);
  const keyLength = raw.startsWith("'") || raw.startsWith('"') ? info.key.length + 2 : info.key.length;
  if (position.character < info.keyStart || position.character > info.keyStart + keyLength) return undefined;
  const segments = parentPath(lines, position.line, info.dash ? info.indent : info.content);
  if (!segments) return undefined;
  const resolved = resolve(ctx.config, [...segments, ...(info.dash ? ['[]'] : []), info.key]);
  if (!resolved?.node) return undefined;
  const range = { start: { line: position.line, character: info.keyStart }, end: { line: position.line, character: info.keyStart + keyLength } };
  return { resolved, range };
}

export function configKeyHover(ctx: ConfigKeyContext, doc: ParsedDocument, position: Position): Hover | null {
  const found = keyAt(ctx, doc, position);
  if (!found) return null;
  const { resolved, range } = found;
  return { contents: { kind: MarkupKind.Markdown, value: nodeMarkdown(ctx.config, resolved.label, resolved.node!) }, range };
}

export function configKeyDefinition(ctx: ConfigKeyContext, doc: ParsedDocument, position: Position): LocationLink[] | null {
  const found = keyAt(ctx, doc, position);
  const location = found?.resolved.node?.location;
  if (!found || !location) return null;
  const at = { line: location.line, character: location.character };
  return [{ originSelectionRange: found.range, targetUri: pathToUri(location.path), targetRange: { start: at, end: at }, targetSelectionRange: { start: at, end: at } }];
}

// ---------------------------------------------------------------------------------------------
// Diagnostic « option inconnue »

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length]!;
}

function suggestion(key: string, node: ConfigNode): string | undefined {
  let best: { name: string; d: number } | undefined;
  const wanted = normalizeKey(key);
  for (const name of node.children?.keys() ?? []) {
    const d = distance(wanted, name);
    if (d <= Math.max(1, Math.floor(name.length / 4)) && (!best || d < best.d)) best = { name, d };
  }
  return best?.name;
}

function pluralChild(node: ConfigNode, key: string): ConfigNode | undefined {
  const base = normalizeKey(key);
  for (const plural of [`${base}s`, `${base}es`, base.replace(/y$/, 'ies')]) {
    const child = plural !== base ? node.children?.get(plural) : undefined;
    if (child?.prototype) return child;
  }
  return undefined;
}

function implicitPrototype(node: ConfigNode): ConfigNode | undefined {
  if (!node.children?.has('enabled')) return undefined;
  const others = [...node.children].filter(([k]) => k !== 'enabled');
  const only = others.length === 1 ? others[0]![1] : undefined;
  return only?.prototypeKind === 'map' ? only.prototype : undefined;
}

export function configDiagnostics(ctx: ConfigKeyContext, doc: ParsedDocument): Diagnostic[] {
  if (!isConfigFile(ctx, doc) || !ctx.config.reliable) return [];
  const lineCounter = new LineCounter();
  const yaml = parseDocument(doc.text, { lineCounter, logLevel: 'silent' });
  if (yaml.errors.length > 0 || !isMap(yaml.contents)) return [];
  const diagnostics: Diagnostic[] = [];
  const position = (offset: number): Position => {
    const { line, col } = lineCounter.linePos(offset);
    return { line: line - 1, character: col - 1 };
  };
  const lenientElements = ctx.config.source === 'console';

  const checkMap = (map: YAMLMap, node: ConfigNode, label: string, inElement: boolean): void => {
    for (const pair of map.items) {
      if (!isScalar(pair.key) || typeof pair.key.value !== 'string') continue;
      const key = pair.key.value;
      if (key === '<<') continue;
      const named = node.children?.get(key) ?? node.children?.get(normalizeKey(key));
      if (named) {
        checkValue(pair.value, named, `${label}.${normalizeKey(key)}`, false);
        continue;
      }
      if (node.prototypeKind === 'map' && node.prototype) {
        checkValue(pair.value, node.prototype, `${label}.${key}`, true);
        continue;
      }
      // Singulier d'un tableau (`adapter` pour `adapters`) : remappé par fixXmlConfig, tous formats.
      const plural = pluralChild(node, key);
      if (plural) {
        if (plural.prototype) checkValue(pair.value, plural.prototype, `${label}.${key}`, true);
        continue;
      }
      // Nœud activable à un seul tableau à clés libres (rate_limiter, lock…) : les autres clés sont
      // des éléments de ce tableau (normalisation de FrameworkExtension).
      const implicit = implicitPrototype(node);
      if (implicit) {
        checkValue(pair.value, implicit, `${label}.${key}`, true);
        continue;
      }
      if (!node.children || node.extraKeys || isVariable(node) || (lenientElements && inElement)) continue;
      const range = pair.key.range;
      if (!range) continue;
      const suggested = suggestion(key, node);
      diagnostics.push({
        range: { start: position(range[0]), end: position(range[1]) },
        severity: DiagnosticSeverity.Warning,
        source: 'symfony',
        code: 'config-unknown-option',
        message: suggested
          ? t('Unknown option "{0}" under "{1}": did you mean "{2}"?', key, label, suggested)
          : t('Unknown option "{0}" under "{1}"', key, label),
      });
    }
  };
  const checkValue = (value: unknown, node: ConfigNode, label: string, inElement: boolean): void => {
    if (isMap(value) && (node.children || node.prototype)) checkMap(value, node, label, inElement);
    else if (isSeq(value) && node.prototypeKind === 'list' && node.prototype) {
      for (const item of value.items) if (isMap(item)) checkMap(item, node.prototype, label, true);
    }
  };

  const checkRoot = (map: YAMLMap, inWhen: boolean): void => {
    for (const pair of map.items) {
      if (!isScalar(pair.key) || typeof pair.key.value !== 'string') continue;
      const key = pair.key.value;
      if (!inWhen && key.startsWith('when@')) {
        if (isMap(pair.value)) checkRoot(pair.value, true);
        continue;
      }
      const extension = ctx.config.extensions.get(key);
      if (extension) checkValue(pair.value, extension, key, false);
    }
  };
  checkRoot(yaml.contents, false);
  return diagnostics.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
