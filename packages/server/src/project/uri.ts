import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Convertit une URI `file:` (y compris au format VS Code `file:///c%3A/...`) en chemin local
 * normalisé. Sous Windows, la lettre de lecteur est mise en majuscule : VS Code l'envoie en
 * minuscule, Node la produit en majuscule, et l'index compare des chemins exacts.
 */
export function uriToPath(uri: string): string {
  if (!uri.startsWith('file:')) throw new Error(`URI non locale : ${uri}`);
  return normalizeFsPath(fileURLToPath(uri));
}

export function normalizeFsPath(fsPath: string): string {
  const normalized = path.normalize(fsPath);
  return /^[a-z]:/.test(normalized) ? normalized[0]!.toUpperCase() + normalized.slice(1) : normalized;
}

export function pathToUri(fsPath: string): string {
  return pathToFileURL(fsPath).href;
}
