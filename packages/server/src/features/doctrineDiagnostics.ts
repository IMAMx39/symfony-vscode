// Diagnostic : champ d'entité inconnu dans les critères findBy() et le DQL du QueryBuilder.
// Seulement quand l'entité est connue ; un chemin qui traverse une association (`p.category.name`,
// refusé par Doctrine sans jointure) ou s'arrête sur un objet embarqué (`p.price`) n'est pas signalé.

import { type Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { type DoctrineContext, findDoctrineFieldUses } from './doctrineReferences';

function shortName(fqcn: string): string {
  return fqcn.slice(fqcn.lastIndexOf('\\') + 1);
}

export async function doctrineDiagnostics(ctx: DoctrineContext, doc: ParsedDocument): Promise<Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];
  for (const use of await findDoctrineFieldUses(ctx, doc)) {
    const entity = ctx.entities.entity(use.entity);
    if (!entity) continue;
    if (entity.fields.some((f) => f.name === use.path || f.name.startsWith(`${use.path}.`))) continue;
    const first = use.path.split('.')[0]!;
    if (use.path.includes('.') && ctx.entities.field(use.entity, first)?.kind === 'association') continue;
    diagnostics.push({
      severity: DiagnosticSeverity.Warning,
      range: use.range,
      message: t('Unknown field for entity {0}: "{1}"', shortName(entity.fqcn), use.path),
      source: 'symfony',
      code: 'doctrine-field-not-found',
    });
  }
  return diagnostics;
}
