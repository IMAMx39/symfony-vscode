// Variables d'environnement : `%env(NOM)%` (YAML de config, chaînes PHP comme #[Autowire('%env(X)%')]),
// avec ou sans processeurs (`%env(resolve:int:NOM)%`), et en PHP `env('NOM')` (config PHP),
// `$_ENV['NOM']`, `$_SERVER['NOM']`, `getenv('NOM')`. Complétion et définition (fichiers .env).
// Analyse textuelle de la ligne : la syntaxe vit dans des chaînes, souvent incomplètes à la frappe.

import { type CompletionItem, CompletionItemKind, type Hover, type LocationLink, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import type { EnvVariable } from '../sources/env/envFiles';
import type { SymfonyContext } from './symfonyContext';

/** Processeurs de variables d'environnement de Symfony (EnvVarProcessor). */
export const ENV_PROCESSORS = [
  'base64',
  'bool',
  'const',
  'csv',
  'default',
  'enum',
  'file',
  'float',
  'int',
  'json',
  'key',
  'not',
  'query_string',
  'require',
  'resolve',
  'shuffle',
  'string',
  'trim',
  'url',
  'urlencode',
];

interface EnvReference {
  /** Nom tapé avant le curseur. */
  typed: string;
  /** Nom complet sous le curseur. */
  name: string;
  range: Range;
  /** Dans `%env(…)%` : les processeurs sont proposés aussi. */
  processors: boolean;
}

const PHP_PATTERNS = [/\benv\(\s*['"](\w*)$/, /\$_(?:ENV|SERVER)\[\s*['"](\w*)$/, /\bgetenv\(\s*['"](\w*)$/];

function envReferenceAt(doc: ParsedDocument, position: Position): EnvReference | undefined {
  if (doc.grammar !== 'yaml' && doc.grammar !== 'php') return undefined;
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  const before = line.slice(0, position.character);
  let typed: string | undefined;
  let processors = false;
  const percent = /%env\((?:[\w-]+:)*(\w*)$/.exec(before);
  if (percent) {
    typed = percent[1]!;
    processors = true;
  } else if (doc.grammar === 'php') {
    for (const re of PHP_PATTERNS) {
      const m = re.exec(before);
      if (m) typed = m[1]!;
    }
  }
  if (typed === undefined) return undefined;
  let end = position.character;
  while (end < line.length && /\w/.test(line[end]!)) end++;
  const start = position.character - typed.length;
  return {
    typed,
    name: line.slice(start, end),
    range: { start: { line: position.line, character: start }, end: { line: position.line, character: end } },
    processors,
  };
}

function shortValue(value: string): string {
  const oneLine = value.replace(/\s+/g, ' ');
  return oneLine.length > 60 ? `${oneLine.slice(0, 57)}…` : oneLine;
}

function detail(v: EnvVariable): string {
  const last = v.declarations.at(-1);
  if (last) return shortValue(last.value);
  return v.parameterDefault ? t('default: parameter env({0})', v.name) : '';
}

function documentation(ctx: SymfonyContext, v: EnvVariable): string {
  const lines = v.declarations.map((d) => {
    const file = d.location.path.slice(ctx.projectRoot.length + 1).split('\\').join('/');
    return `- \`${file}\` : \`${shortValue(d.value) || t('(empty)')}\``;
  });
  if (v.parameterDefault) lines.push(`- ${t('parameter {0} (default value)', `\`env(${v.name})\``)}`);
  return lines.join('\n');
}

export async function envCompletion(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const ref = envReferenceAt(doc, position);
  if (!ref) return null;
  const env = await ctx.env();
  const items: CompletionItem[] = env.names().map((name, i) => {
    const v = env.get(name)!;
    return {
      label: name,
      kind: CompletionItemKind.Variable,
      detail: detail(v),
      documentation: { kind: MarkupKind.Markdown, value: documentation(ctx, v) },
      sortText: `0${String(i).padStart(5, '0')}`,
      textEdit: { range: ref.range, newText: name },
    };
  });
  if (ref.processors) {
    ENV_PROCESSORS.forEach((p, i) => {
      items.push({
        label: `${p}:`,
        kind: CompletionItemKind.Function,
        detail: t('processor'),
        sortText: `1${String(i).padStart(5, '0')}`,
        textEdit: { range: ref.range, newText: `${p}:` },
      });
    });
  }
  return items.length > 0 ? items : null;
}

export async function envDefinition(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = envReferenceAt(doc, position);
  if (!ref || ref.name === '') return null;
  const v = (await ctx.env()).get(ref.name);
  if (!v || v.declarations.length === 0) return null;
  return v.declarations.map((d) => {
    const at = { line: d.location.line, character: d.location.character };
    const end = { line: at.line, character: at.character + d.name.length };
    return { originSelectionRange: ref.range, targetUri: pathToUri(d.location.path), targetRange: { start: at, end }, targetSelectionRange: { start: at, end } };
  });
}

/** Survol d'une variable d'environnement : valeur dans chaque fichier `.env*`. */
export async function envHover(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<Hover | null> {
  const ref = envReferenceAt(doc, position);
  if (!ref || ref.name === '') return null;
  const v = (await ctx.env()).get(ref.name);
  if (!v) return null;
  const body = documentation(ctx, v);
  return { contents: { kind: MarkupKind.Markdown, value: `**${v.name}**${body ? `\n\n${body}` : ''}` }, range: ref.range };
}
