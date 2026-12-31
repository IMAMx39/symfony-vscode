// Diagnostic : nom de route inconnu.

import { type Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { type RouteContext, findRouteReferences, isCertainRouteReference } from './routeReferences';

export function routeDiagnostics(ctx: RouteContext, doc: ParsedDocument): Diagnostic[] {
  // Sans debug:router et avec une config non entièrement comprise (routes de bundles, config
  // PHP…), un nom absent de l'index n'est pas forcément faux : on ne signale rien.
  if (!ctx.routes.complete) return [];
  const diagnostics: Diagnostic[] = [];
  for (const ref of findRouteReferences(ctx.parsers, doc)) {
    if (ref.dynamic || ref.name === '' || !isCertainRouteReference(ref)) continue;
    // Alias générés par Symfony (`App\Controller\X::y`) : absents de debug:router.
    if (ref.name.includes('\\') || ref.name.includes('::')) continue;
    if (ctx.routes.get(ref.name)) continue;
    diagnostics.push({
      severity: DiagnosticSeverity.Warning,
      range: ref.range,
      message: t('Unknown route: "{0}"', ref.name),
      source: 'symfony',
      code: 'route-not-found',
    });
  }
  return diagnostics;
}
