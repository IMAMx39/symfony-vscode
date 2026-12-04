// Aides communes aux modifications de fichiers du projet (code actions, gestionnaire de traductions).

import path from 'node:path';
import type { Position, WorkspaceEdit } from 'vscode-languageserver';
import { pathToUri } from '../project/uri';

export function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Chemin relatif à la racine, avec des `/`. */
export function relativePath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

/** Fichier du projet hors vendor/. */
export function isProjectFile(root: string, file: string): boolean {
  return isInside(root, file) && relativePath(root, file).split('/')[0] !== 'vendor';
}

/** Position LSP d'un offset (UTF-16) du texte. */
export function positionAt(text: string, offset: number): Position {
  const before = text.slice(0, offset);
  const line = before.split('\n').length - 1;
  return { line, character: offset - (before.lastIndexOf('\n') + 1) };
}

/** Création d'un fichier, avec son contenu éventuel. */
export function createFileEdit(file: string, content: string): WorkspaceEdit {
  const uri = pathToUri(file);
  const at = { line: 0, character: 0 };
  return {
    documentChanges: [
      { kind: 'create', uri, options: { ignoreIfExists: true } },
      ...(content ? [{ textDocument: { uri, version: null }, edits: [{ range: { start: at, end: at }, newText: content }] }] : []),
    ],
  };
}
