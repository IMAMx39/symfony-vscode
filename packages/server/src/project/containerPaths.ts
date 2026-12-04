// Chemins écrits par PHP (journal des dépréciations…) : avec l'exécuteur docker, ce sont des
// chemins du conteneur (`/var/www/html/src/X.php`), à convertir en chemins de l'hôte.

import path from 'node:path';
import { normalizeFsPath } from './uri';

/**
 * Racine du projet dans le conteneur, déduite des chemins de vendor/ : ce qui précède le premier
 * `/vendor/` (la valeur la plus fréquente). Undefined si aucun chemin POSIX ne passe par vendor/.
 */
export function inferContainerRoot(paths: readonly string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const p of paths) {
    if (!p.startsWith('/')) continue; // chemin Windows : projet local
    const i = p.indexOf('/vendor/');
    if (i <= 0) continue;
    const root = p.slice(0, i);
    counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  let best: string | undefined;
  for (const [root, n] of counts) if (best === undefined || n > counts.get(best)!) best = root;
  return best;
}

/**
 * Chemin local d'un fichier écrit par PHP. `containerRoot` (réglage symfony.dockerWorkdir, sinon
 * racine déduite) est remplacé par la racine du projet ; un chemin local est seulement normalisé.
 */
export function toLocalPath(file: string, projectRoot: string, containerRoot: string | undefined): string {
  const root = containerRoot?.replace(/\/+$/, '');
  if (root && (file === root || file.startsWith(`${root}/`))) {
    return path.join(projectRoot, ...file.slice(root.length).split('/').filter(Boolean));
  }
  // Chemin d'un autre système (POSIX sous Windows) : laissé tel quel, il ne sera pas trouvé.
  if (path.sep === '\\' && file.startsWith('/')) return file;
  return normalizeFsPath(file);
}
