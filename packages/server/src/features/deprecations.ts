// Dépréciations de la compilation du conteneur : diagnostics « Deprecated » dans les fichiers du
// projet, et liste complète pour la commande « Symfony: Show deprecations ».

import { type Diagnostic, DiagnosticSeverity, DiagnosticTag, type Range } from 'vscode-languageserver';
import type { DeprecationIndex, DeprecationKind } from '../index/deprecationIndex';
import { pathToUri } from '../project/uri';

function withCount(message: string, count: number): string {
  return count > 1 ? `${message} (×${count})` : message;
}

export function deprecationDiagnostics(index: DeprecationIndex, file: string): Diagnostic[] {
  return index.forFile(file).map((e) => ({
    range: e.location!.range,
    severity: DiagnosticSeverity.Warning,
    tags: [DiagnosticTag.Deprecated],
    source: 'symfony',
    code: 'deprecation',
    message: withCount(e.message, e.count),
  }));
}

/** Élément de la réponse à la commande `symfony.deprecations` (sans emplacement : uri absente). */
export interface DeprecationItem {
  message: string;
  count: number;
  kind: DeprecationKind;
  uri?: string;
  range?: Range;
  /** Racine du projet concerné (workspace à plusieurs projets). */
  project: string;
}

export function deprecationItems(index: DeprecationIndex, project: string): DeprecationItem[] {
  return index.all().map((e) => ({
    message: e.message,
    count: e.count,
    kind: e.kind,
    ...(e.location ? { uri: pathToUri(e.location.path), range: e.location.range } : {}),
    project,
  }));
}
