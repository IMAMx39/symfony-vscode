// Survol d'un nom de route : chemin, méthodes HTTP, contrôleur, paramètres.

import { type Hover, MarkupKind, type Position } from 'vscode-languageserver';
import { t } from '../i18n';
import { type RouteInfo, routeParameters } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { type RouteContext, routeReferenceAt } from './routeReferences';

export function routeMarkdown(route: RouteInfo): string {
  const methods = route.methods.length ? route.methods.join('|') : 'ANY';
  const lines = [`**${route.name}**`, '', `\`${methods}\` \`${route.path}\``];
  if (route.controller) lines.push('', t('Controller: {0}', `\`${route.controller}\``));
  const params = routeParameters(route);
  if (params.length > 0) {
    lines.push('', t('Parameters:'));
    for (const p of params) {
      let line = `- ${t('{0}: {1}', `\`${p.name}\``, p.required ? t('mandatory') : t('optional (default {0})', `\`${String(p.default)}\``))}`;
      if (p.requirement !== undefined) line += `, ${t('requirement {0}', `\`${p.requirement}\``)}`;
      lines.push(line);
    }
  }
  return lines.join('\n');
}

export function routeHover(ctx: RouteContext, doc: ParsedDocument, position: Position): Hover | null {
  const ref = routeReferenceAt(ctx.parsers, doc, position);
  if (!ref || ref.dynamic) return null;
  const route = ctx.routes.get(ref.name);
  if (!route) return null;
  return { contents: { kind: MarkupKind.Markdown, value: routeMarkdown(route) }, range: ref.range };
}
