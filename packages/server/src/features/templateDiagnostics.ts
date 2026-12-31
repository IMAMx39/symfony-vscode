// Diagnostics : template inexistant, namespace Twig inconnu.

import { type Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { t } from '../i18n';
import { templateNamespace } from '../index/templateIndex';
import type { ParsedDocument } from '../parsing/documents';
import { type TemplateContext, findTemplateReferences } from './templateReferences';

export function templateDiagnostics(ctx: TemplateContext, doc: ParsedDocument): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const ref of findTemplateReferences(ctx.parsers, doc)) {
    if (ref.dynamic || ref.name === '') continue;
    // En PHP le contexte est deviné d'après le nom de méthode (->render() d'un autre objet…) :
    // on ne signale que ce qui ressemble à un template.
    if (doc.grammar === 'php' && !ref.name.endsWith('.twig')) continue;
    if (ctx.index.has(ref.name)) continue;

    const namespace = templateNamespace(ref.name);
    if (!ctx.index.hasNamespace(namespace)) {
      // Sans vendor/, les namespaces des bundles sont inconnus : pas de faux positif.
      if (!ctx.vendorAvailable) continue;
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: ref.range,
        message: t('Unknown Twig namespace: "@{0}"', namespace),
        source: 'symfony',
        code: 'template-unknown-namespace',
      });
      continue;
    }
    diagnostics.push({
      severity: DiagnosticSeverity.Warning,
      range: ref.range,
      message: t('Template not found: "{0}"', ref.name),
      source: 'symfony',
      code: 'template-not-found',
      data: { template: ref.name },
    });
  }
  return diagnostics;
}
