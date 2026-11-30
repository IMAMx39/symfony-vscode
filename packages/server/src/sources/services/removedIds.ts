// Services retirés du conteneur compilé (privés inlinés ou inutilisés) : absents du XML de debug,
// ils existent pourtant dans la configuration. Symfony les liste dans
// var/cache/<env>/ContainerXXX/removed-ids.php ; le dossier courant est celui que charge le
// fichier PHP voisin du XML (`include __DIR__.'/ContainerXXX/…'`).

import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** ID des clés `'id' => true` d'un removed-ids.php. */
export function parseRemovedIds(php: string): Set<string> {
  const ids = new Set<string>();
  for (const m of php.matchAll(/'((?:[^'\\]|\\.)*)'\s*=>/g)) {
    ids.add(m[1]!.replace(/\\(['\\])/g, '$1'));
  }
  return ids;
}

/** removed-ids.php du conteneur courant, ou un ensemble vide si introuvable. */
export async function readRemovedIds(containerXml: string): Promise<Set<string>> {
  try {
    const loader = await readFile(containerXml.replace(/\.xml$/i, '.php'), 'utf8');
    const dir = /__DIR__\s*\.\s*'\/(Container\w+)\//.exec(loader)?.[1];
    if (!dir) return new Set();
    return parseRemovedIds(await readFile(path.join(path.dirname(containerXml), dir, 'removed-ids.php'), 'utf8'));
  } catch {
    return new Set();
  }
}
