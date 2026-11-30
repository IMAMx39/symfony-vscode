import path from 'node:path';
import { RouteIndex, type RouteInfo } from '../index/routeIndex';
import { TemplateIndex } from '../index/templateIndex';
import type { Parsers } from '../parsing/parsers';
import { readComposerInfo } from '../sources/composer';
import { loadConsoleRoutes } from '../sources/routing/consoleRoutes';
import { ControllerLocator } from '../sources/routing/controllerLocator';
import { type StaticRoutes, importsCovering, loadStaticRoutes, parseAttributeFile } from '../sources/routing/staticRoutes';
import { discoverTemplateRoots } from '../sources/templateRoots';
import type { SymfonyProject } from './detect';
import type { SymfonySettings } from './settings';

export type FileChange = 'created' | 'changed' | 'deleted';

/** Fichiers dont le changement impose de recalculer les racines de templates. */
const TEMPLATE_CONFIG_FILES = ['config/packages/twig.yaml', 'config/bundles.php', 'vendor/composer/installed.json'];

/** Fichiers dont le changement impose de relire la configuration de routing (en plus de config/routes/**). */
const ROUTE_CONFIG_FILES = ['config/routes.yaml', 'config/routes.php', 'composer.json', 'vendor/composer/installed.json'];

/** Globs à surveiller côté client (didChangeWatchedFiles). */
export const WATCHED_GLOBS = [
  '**/*.twig',
  '**/src/**/*.php',
  '**/config/routes/**',
  ...[...new Set([...TEMPLATE_CONFIG_FILES, ...ROUTE_CONFIG_FILES])].map((f) => `**/${f}`),
];

export interface TemplateBuildStats {
  templates: number;
  roots: number;
  durationMs: number;
}

export interface RouteBuildStats {
  routes: number;
  complete: boolean;
  unresolved: string[];
  durationMs: number;
}

/** État d'un projet Symfony : réglages et index. Les lectures renvoient toujours l'état courant. */
export class ProjectState {
  templates = TemplateIndex.empty();
  templatesReady = false;
  vendorAvailable = false;
  routes = RouteIndex.empty();
  routesReady = false;
  locator: ControllerLocator | undefined;

  private templateGeneration = 0;
  private routeGeneration = 0;
  private staticRoutes: StaticRoutes | undefined;
  private consoleRoutes: { routes: RouteInfo[]; ranAt: number } | undefined;
  /** Fichiers re-parsés après le dernier passage de la console : leur version statique fait foi. */
  private readonly changedSinceConsole = new Set<string>();

  constructor(
    readonly project: SymfonyProject,
    public settings: SymfonySettings,
  ) {}

  get root(): string {
    return this.project.root;
  }

  get hasConsoleRoutes(): boolean {
    return this.consoleRoutes !== undefined;
  }

  private rel(file: string): string {
    return path.relative(this.root, file).split(path.sep).join('/');
  }

  contains(file: string): boolean {
    const rel = path.relative(this.root, file);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /** Fichier de vendor/ : on n'y publie pas de diagnostics. */
  isVendorFile(file: string): boolean {
    return this.rel(file).split('/')[0] === 'vendor';
  }

  // -------------------------------------------------------------------------------------------
  // Templates

  /**
   * Reconstruit l'index des templates. Si une reconstruction plus récente démarre entre-temps,
   * celle-ci est abandonnée (renvoie undefined) : le dernier état demandé gagne.
   */
  async rebuildTemplates(): Promise<TemplateBuildStats | undefined> {
    const generation = ++this.templateGeneration;
    const started = Date.now();
    const { roots, vendorAvailable } = await discoverTemplateRoots(this.root);
    const index = await TemplateIndex.build(roots);
    if (generation !== this.templateGeneration) return undefined;
    this.templates = index;
    this.vendorAvailable = vendorAvailable;
    this.templatesReady = true;
    return { templates: index.size, roots: roots.length, durationMs: Date.now() - started };
  }

  // -------------------------------------------------------------------------------------------
  // Routes

  private remergeRoutes(): void {
    if (!this.staticRoutes) return;
    const staticRoutes = [...this.staticRoutes.byFile.values()].flat();
    const preferStatic = new Set<string>();
    for (const file of this.changedSinceConsole) {
      for (const r of this.staticRoutes.byFile.get(file) ?? []) preferStatic.add(r.name);
    }
    this.routes = RouteIndex.merge({
      staticRoutes,
      staticComplete: this.staticRoutes.complete,
      ...(this.consoleRoutes ? { console: this.consoleRoutes.routes } : {}),
      preferStatic,
    });
  }

  /** Relit toute la configuration de routing (sans exécuter PHP). */
  async rebuildStaticRoutes(parsers: Parsers): Promise<RouteBuildStats | undefined> {
    const generation = ++this.routeGeneration;
    const started = Date.now();
    const [result, composer] = await Promise.all([loadStaticRoutes(this.root, parsers), readComposerInfo(this.root)]);
    if (generation !== this.routeGeneration) return undefined;
    this.staticRoutes = result;
    this.locator = new ControllerLocator(parsers, composer.psr4);
    this.remergeRoutes();
    this.routesReady = true;
    return {
      routes: this.routes.size,
      complete: result.complete,
      unresolved: result.unresolved,
      durationMs: Date.now() - started,
    };
  }

  /** Exécute debug:router ; rejette (ConsoleError) en cas d'échec, l'index statique reste en place. */
  async refreshConsoleRoutes(): Promise<{ routes: number; durationMs: number }> {
    const started = Date.now();
    const routes = await loadConsoleRoutes(this.settings, this.root);
    this.consoleRoutes = { routes, ranAt: Date.now() };
    this.changedSinceConsole.clear();
    this.remergeRoutes();
    return { routes: routes.length, durationMs: Date.now() - started };
  }

  /** Re-parse un fichier PHP couvert par un import d'attributs ; true si l'index a changé. */
  async updateRouteFile(parsers: Parsers, file: string, change: FileChange): Promise<boolean> {
    if (!this.staticRoutes) return false;
    const routes = change === 'deleted' ? [] : await parseAttributeFile(parsers, file, this.staticRoutes.attributeImports);
    const before = JSON.stringify(this.staticRoutes.byFile.get(file) ?? []);
    if (routes.length > 0) this.staticRoutes.byFile.set(file, routes);
    else this.staticRoutes.byFile.delete(file);
    if (JSON.stringify(routes) === before) return false;
    if (this.consoleRoutes) this.changedSinceConsole.add(file);
    this.remergeRoutes();
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Changements de fichiers

  /**
   * Applique un changement de fichier à l'index des templates.
   * Renvoie 'rebuild' si l'index doit être reconstruit, true si l'index a changé.
   */
  applyFileChange(file: string, change: FileChange): 'rebuild' | boolean {
    if (TEMPLATE_CONFIG_FILES.includes(this.rel(file))) return 'rebuild';
    if (!file.endsWith('.twig')) return change === 'deleted' ? this.templates.removeDirectory(file) : false;
    if (change === 'created') return this.templates.addFile(file);
    if (change === 'deleted') return this.templates.removeFile(file);
    return false;
  }

  /** Effet d'un changement de fichier sur les routes : tout relire, re-parser ce fichier, ou rien. */
  routeImpact(file: string): 'rebuild' | 'file' | false {
    const rel = this.rel(file);
    if (ROUTE_CONFIG_FILES.includes(rel) || rel.startsWith('config/routes/') || this.staticRoutes?.configFiles.includes(file)) {
      return 'rebuild';
    }
    if (file.endsWith('.php') && this.staticRoutes && importsCovering(this.staticRoutes.attributeImports, file).length > 0) {
      return 'file';
    }
    return false;
  }
}
