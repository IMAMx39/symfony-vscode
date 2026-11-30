import { readFile } from 'node:fs/promises';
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
