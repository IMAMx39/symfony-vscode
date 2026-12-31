// Survol d'un ID de service (classe, alias, visibilité, tags) ou d'un paramètre (valeur).

import { type Hover, MarkupKind, type Position } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParameterInfo, ParameterValue, ServiceDefinition } from '../index/serviceIndex';
import type { ParsedDocument } from '../parsing/documents';
import { type ServiceContext, symbolReferenceAt } from './serviceReferences';

const MAX_TAGS = 10;
const MAX_VALUE = 1000;

/** Valeur courte pour une ligne (détail de complétion). */
export function shortValue(value: ParameterValue, max = 60): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function serviceMarkdown(def: ServiceDefinition, resolvedClass: string | undefined): string {
  const lines = [`**${def.id}**`, ''];
  if (def.alias) lines.push(t('Alias of {0}', `\`${def.alias}\``));
  else if (resolvedClass) lines.push(t('Class: {0}', `\`${resolvedClass}\``));
  lines.push('', [def.public ? t('public') : t('private'), def.abstract ? t('abstract') : ''].filter(Boolean).join(', '));
  if (def.tags.length > 0) {
    const shown = [...new Set(def.tags)].slice(0, MAX_TAGS).map((tag) => `\`${tag}\``);
    const more = def.tags.length > MAX_TAGS ? ', …' : '';
    lines.push('', t('Tags: {0}', `${shown.join(', ')}${more}`));
  }
  return lines.join('\n');
}

export function parameterMarkdown(p: ParameterInfo): string {
  const lines = [`**%${p.name}%**`, ''];
  if (typeof p.value === 'object' && p.value !== null) {
    const json = JSON.stringify(p.value, null, 2);
    lines.push('```json', json.length > MAX_VALUE ? `${json.slice(0, MAX_VALUE)}\n…` : json, '```');
  } else {
    lines.push(`\`${String(p.value)}\``);
  }
  return lines.join('\n');
}

export function serviceHover(ctx: ServiceContext, doc: ParsedDocument, position: Position): Hover | null {
  const ref = symbolReferenceAt(ctx.parsers, doc, position);
  if (!ref) return null;
  let value: string | undefined;
  if (ref.kind === 'service') {
    const def = ctx.services.getService(ref.name);
    if (def) value = serviceMarkdown(def, ctx.services.resolveClass(ref.name));
  } else {
    const p = ctx.services.getParameter(ref.name);
    if (p) value = parameterMarkdown(p);
  }
  return value ? { contents: { kind: MarkupKind.Markdown, value }, range: ref.range } : null;
}
