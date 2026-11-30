import { fileURLToPath, pathToFileURL } from 'node:url';

/** Convertit une URI `file:` (y compris au format VS Code `file:///c%3A/...`) en chemin local. */
export function uriToPath(uri: string): string {
  if (!uri.startsWith('file:')) throw new Error(`URI non locale : ${uri}`);
  return fileURLToPath(uri);
}

export function pathToUri(fsPath: string): string {
  return pathToFileURL(fsPath).href;
}
