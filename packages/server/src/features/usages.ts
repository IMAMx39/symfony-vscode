// Usages d'un document pour l'index des références inverses : les mêmes détections que la
// complétion et la définition (templates, routes, clés de traduction, services, paramètres),
// limitées aux valeurs connues statiquement.

import { readFile } from 'node:fs/promises';
import type { Node } from 'web-tree-sitter';
import { normalizeTemplateName } from '../index/templateIndex';
import { type Usage, UsageIndex } from '../index/usageIndex';
import { type ParsedDocument, parseDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { stringNodeAt } from '../parsing/stringReferences';
import { pathToUri } from '../project/uri';
import { fileScope } from '../sources/php/phpNames';
import { listUsageFiles } from '../sources/usages/usageFiles';
import { findRouteReferences, isCertainRouteReference } from './routeReferences';
import { findSymbolReferences } from './serviceReferences';
import { findTemplateReferences } from './templateReferences';
import { findTranslationReferences } from './translationReferences';
import { templateCallVariables } from './twigVariables';

/** `App\X::method` de la méthode qui contient le nœud (attributs compris) ; undefined hors méthode de classe. */
function enclosingMethod(node: Node, namespace: string): string | undefined {
  let method: Node | null = node;
  while (method && method.type !== 'method_declaration') method = method.parent;
  const name = method?.childForFieldName('name')?.text;
  let cls: Node | null = method?.parent ?? null;
  while (cls && cls.type !== 'class_declaration') cls = cls.parent;
  const className = cls?.childForFieldName('name')?.text;
  if (!name || !className) return undefined;
  return `${namespace ? `${namespace}\\${className}` : className}::${name}`;
}

function byPosition(a: Usage, b: Usage): number {
  return a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;
}

export function extractUsages(parsers: Parsers, doc: ParsedDocument): Usage[] {
  const file = doc.path;
  if (!file) return [];
  const usages: Usage[] = [];

  let namespace: string | undefined;
  for (const ref of findTemplateReferences(parsers, doc)) {
    if (ref.dynamic || ref.name === '') continue;
    const node = stringNodeAt(doc, ref.range.start);
    const variables = node ? templateCallVariables(doc, node) : undefined;
    let caller: string | undefined;
    if (node && doc.grammar === 'php') {
      namespace ??= fileScope(doc.tree.rootNode).namespace;
      caller = enclosingMethod(node, namespace);
    }
    usages.push({
      kind: 'template',
      name: normalizeTemplateName(ref.name),
      path: file,
      range: ref.range,
      ...(variables ? { variables } : {}),
      ...(caller ? { caller } : {}),
    });
  }
  for (const ref of findRouteReferences(parsers, doc)) {
    if (!ref.dynamic && ref.name !== '' && isCertainRouteReference(ref)) usages.push({ kind: 'route', name: ref.name, path: file, range: ref.range });
  }
  for (const ref of findTranslationReferences(parsers, doc)) {
    if (ref.kind !== 'key' || ref.dynamic || ref.name === '') continue;
    usages.push({ kind: 'translation', name: ref.name, ...(ref.domain !== undefined ? { domain: ref.domain } : {}), path: file, range: ref.range });
  }
  for (const ref of findSymbolReferences(parsers, doc)) {
    if (!ref.unclosed && ref.name !== '') usages.push({ kind: ref.kind, name: ref.name, path: file, range: ref.range });
  }
  return usages.sort(byPosition);
}

/** Usages d'un fichier lu sur le disque ; undefined s'il est illisible. L'arbre est libéré aussitôt. */
export async function readFileUsages(parsers: Parsers, file: string): Promise<Usage[] | undefined> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
  const doc = parseDocument(parsers, pathToUri(file), text, 0);
  if (!doc) return [];
  try {
    // Chemin tel que listé (l'aller-retour par une URI peut changer la casse du lecteur).
    return extractUsages(parsers, { ...doc, path: file });
  } finally {
    doc.tree.delete();
  }
}

export interface UsageLoad {
  index: UsageIndex;
  files: number;
  durationMs: number;
}

/** Lit tous les fichiers du projet concernés par les usages (voir sources/usages/usageFiles.ts). */
export async function loadUsageIndex(parsers: Parsers, root: string): Promise<UsageLoad> {
  const started = Date.now();
  const files = await listUsageFiles(root);
  const index = UsageIndex.empty();
  for (const file of files) {
    const usages = await readFileUsages(parsers, file);
    if (usages) index.setFile(file, usages);
  }
  return { index, files: files.length, durationMs: Date.now() - started };
}
