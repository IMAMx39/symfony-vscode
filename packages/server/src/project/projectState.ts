import path from 'node:path';
import { TemplateIndex } from '../index/templateIndex';
import { discoverTemplateRoots } from '../sources/templateRoots';
import type { SymfonyProject } from './detect';
import type { SymfonySettings } from './settings';

export type FileChange = 'created' | 'changed' | 'deleted';

/** Fichiers dont le changement impose de recalculer les racines de templates. */
const TEMPLATE_CONFIG_FILES = ['config/packages/twig.yaml', 'config/bundles.php', 'vendor/composer/installed.json'];

/** Globs à surveiller côté client (didChangeWatchedFiles). */
export const WATCHED_GLOBS = ['**/*.twig', ...TEMPLATE_CONFIG_FILES.map((f) => `**/${f}`)];

export interface TemplateBuildStats {
  templates: number;
  roots: number;
  durationMs: number;
}

/** État d'un projet Symfony : réglages et index. Les lectures renvoient toujours l'état courant. */
export class ProjectState {
  templates = TemplateIndex.empty();
  templatesReady = false;
  vendorAvailable = false;
  private generation = 0;

  constructor(
    readonly project: SymfonyProject,
    public settings: SymfonySettings,
  ) {}

  get root(): string {
    return this.project.root;
  }

  contains(file: string): boolean {
    const rel = path.relative(this.root, file);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /** Fichier de vendor/ : on n'y publie pas de diagnostics. */
  isVendorFile(file: string): boolean {
    return path.relative(this.root, file).split(path.sep)[0] === 'vendor';
  }

  /**
   * Reconstruit l'index des templates. Si une reconstruction plus récente démarre entre-temps,
   * celle-ci est abandonnée (renvoie undefined) : le dernier état demandé gagne.
   */
  async rebuildTemplates(): Promise<TemplateBuildStats | undefined> {
    const generation = ++this.generation;
    const started = Date.now();
    const { roots, vendorAvailable } = await discoverTemplateRoots(this.root);
    const index = await TemplateIndex.build(roots);
    if (generation !== this.generation) return undefined;
    this.templates = index;
    this.vendorAvailable = vendorAvailable;
    this.templatesReady = true;
    return { templates: index.size, roots: roots.length, durationMs: Date.now() - started };
  }

  /**
   * Applique un changement de fichier signalé par le client.
   * Renvoie 'rebuild' si l'index doit être reconstruit, true si l'index a changé.
   */
  applyFileChange(file: string, change: FileChange): 'rebuild' | boolean {
    const rel = path.relative(this.root, file).split(path.sep).join('/');
    if (TEMPLATE_CONFIG_FILES.includes(rel)) return 'rebuild';
    if (!file.endsWith('.twig')) return change === 'deleted' ? this.templates.removeDirectory(file) : false;
    if (change === 'created') return this.templates.addFile(file);
    if (change === 'deleted') return this.templates.removeFile(file);
    return false;
  }
}
