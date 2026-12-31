// Diagnostic (avertissement) : clé de traduction absente de la locale par défaut.

import { type Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { type TranslationContext, findTranslationReferences } from './translationReferences';

export function translationDiagnostics(ctx: TranslationContext, doc: ParsedDocument): Diagnostic[] {
  const index = ctx.translations;
  const locale = index.defaultLocale;
  const diagnostics: Diagnostic[] = [];
  for (const ref of findTranslationReferences(ctx.parsers, doc)) {
    if (ref.kind !== 'key' || ref.dynamic || ref.name === '' || ref.domain === undefined) continue;
    // Sans catalogue du domaine dans la locale par défaut (traductions générées au déploiement,
    // chargées depuis une base…), on n'a rien à quoi comparer : on ne signale rien.
    if (!index.hasCatalogue(ref.domain, locale)) continue;
    if (index.translation(ref.domain, ref.name, locale)) continue;
    diagnostics.push({
      severity: DiagnosticSeverity.Warning,
      range: ref.range,
      message: t('Missing translation for the default locale "{0}": "{1}" (domain {2})', locale, ref.name, ref.domain),
      source: 'symfony',
      code: 'translation-missing',
      data: { key: ref.name, domain: ref.domain },
    });
  }
  return diagnostics;
}
