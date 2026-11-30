import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export interface SymfonyProject {
  /** Racine absolue du projet (dossier de composer.json). */
  root: string;
  /** Contrainte de version de symfony/framework-bundle, ex. "7.4.*". */
  frameworkBundleConstraint: string;
}

const FRAMEWORK_BUNDLE = 'symfony/framework-bundle';

function constraintIn(section: unknown): string | undefined {
  if (typeof section !== 'object' || section === null) return undefined;
  const value = (section as Record<string, unknown>)[FRAMEWORK_BUNDLE];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Un dossier est un projet Symfony si son composer.json requiert symfony/framework-bundle
 * (dans `require` ou `require-dev`). Ne lève jamais : renvoie null en cas de doute.
 */
export async function detectSymfonyProject(root: string): Promise<SymfonyProject | null> {
  let composer: unknown;
  try {
    composer = JSON.parse(await readFile(path.join(root, 'composer.json'), 'utf8'));
  } catch {
    return null;
  }
  if (typeof composer !== 'object' || composer === null) return null;
  const c = composer as Record<string, unknown>;
  const constraint = constraintIn(c['require']) ?? constraintIn(c['require-dev']);
  return constraint === undefined ? null : { root, frameworkBundleConstraint: constraint };
}

/** Dossiers jamais parcourus pour chercher un projet. */
const SKIPPED_DIRS = new Set(['vendor', 'node_modules', 'var']);

/**
 * Projets Symfony d'un dossier du workspace : le dossier lui-même, sinon ses sous-dossiers jusqu'à
 * `maxDepth` niveaux (monorepo : backend/, apps/admin/…), dans l'ordre des noms. On ne descend pas
 * dans un projet trouvé, ni dans vendor/, node_modules/, var/ et les dossiers cachés.
 * `projectRoot` (réglage symfony.projectRoot, relatif au dossier ou absolu) désigne le projet.
 */
export async function findSymfonyProjects(folder: string, projectRoot = '', maxDepth = 2): Promise<SymfonyProject[]> {
  if (projectRoot !== '') {
    const project = await detectSymfonyProject(path.resolve(folder, projectRoot));
    return project ? [project] : [];
  }
  const found: SymfonyProject[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    const project = await detectSymfonyProject(dir);
    if (project) {
      found.push(project);
      return;
    }
    if (depth >= maxDepth) return;
    let names: string[];
    try {
      names = (await readdir(dir, { withFileTypes: true }))
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIPPED_DIRS.has(e.name))
        .map((e) => e.name)
        .sort();
    } catch {
      return;
    }
    for (const name of names) await visit(path.join(dir, name), depth + 1);
  };
  await visit(path.resolve(folder), 0);
  return found;
}
