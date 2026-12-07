import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DeprecationIndex } from '../index/deprecationIndex';
import { EntityIndex } from '../index/entityIndex';
import { RouteIndex, type RouteInfo } from '../index/routeIndex';
import { type ServiceData, ServiceIndex } from '../index/serviceIndex';
import { findContainerXml, readContainerXml } from '../sources/services/containerXml';
import { readRemovedIds } from '../sources/services/removedIds';
import { deprecationLogFor, findDeprecationLog, readDeprecationLog } from '../sources/deprecations/deprecationLog';
import { loadStaticServices } from '../sources/services/staticServices';
import { TemplateIndex } from '../index/templateIndex';
import { type TranslationLocales, TranslationIndex } from '../index/translationIndex';
import { UsageIndex } from '../index/usageIndex';
import { ComponentIndex } from '../index/componentIndex';
import { TwigCallableIndex } from '../index/twigCallableIndex';
import { type ComponentClass, type ComponentConfig, parseComponentClasses, readComponentConfig } from '../sources/twig/components';
import { type TwigCallable, parseTwigCallables } from '../sources/twig/twigExtensions';
import {
  CORE_EXTENSIONS,
  builtinCallables,
  containerExtensionClasses,
  declarationsUncertain,
  extensionParent,
  listSourcePhpFiles,
  readClassCallables,
} from '../sources/twig/twigSources';
import { readTwigConfig } from '../sources/twigConfig';
import type { AssetCatalog, SymfonyContext } from '../features/symfonyContext';
import { assetMapperEnabled, listAssets, listStimulusControllers } from '../sources/assets/assets';
import { EnvIndex, envFilesSignature, loadEnvVariables } from '../sources/env/envFiles';
import { type EventConstant, EventIndex, builtinEvents, containerEventData, parseEventConstants, readVendorEventConstants } from '../sources/events/events';
import { type RoleDeclaration, RoleIndex, parseVoterAttributes, readSecurityRoles, roleLiterals } from '../sources/security/roles';
import { type SecurityConfig, emptySecurityConfig, readSecurityConfig } from '../sources/security/securityConfig';
import { extractUsages, loadUsageIndex, readFileUsages } from '../features/usages';
import type { ParsedDocument } from '../parsing/documents';
import type { Parsers } from '../parsing/parsers';
import { readComposerInfo } from '../sources/composer';
import { type EntityMappingDir, readDoctrineMappings } from '../sources/doctrine/doctrineConfig';
import { loadEntities } from '../sources/doctrine/entityLoader';
import { RepositoryResolver } from '../sources/doctrine/repositoryResolver';
import { ClassMemberReader } from '../sources/php/classMembers';
import { FormTypeResolver, formExtensionClasses } from '../sources/forms/formTypes';
import { loadConsoleRoutes } from '../sources/routing/consoleRoutes';
import { ControllerLocator } from '../sources/routing/controllerLocator';
import { type StaticRoutes, importsCovering, loadStaticRoutes, parseAttributeFile } from '../sources/routing/staticRoutes';
import { discoverTemplateRoots } from '../sources/templateRoots';
import { type ConfigConsole, loadConfigReference } from '../sources/config/configReference';
import { type ConfigReference, emptyConfigReference } from '../sources/config/configTree';
import { type CatalogueFile, parseCatalogueFileName, readCatalogueFile } from '../sources/translations/catalogues';
import { type TranslationConfig, readTranslationConfig } from '../sources/translations/translationConfig';
import { isUsageFile } from '../sources/usages/usageFiles';
import {
  type TranslationDir,
  discoverTranslationDirs,
  isRestrictedDir,
  loadCatalogueFiles,
} from '../sources/translations/translationFiles';
import type { SymfonyProject } from './detect';
import type { SymfonySettings } from './settings';
import type { ConsoleState } from './status';

export type FileChange = 'created' | 'changed' | 'deleted';

/** Fichiers dont le changement impose de recalculer les racines de templates. */
const TEMPLATE_CONFIG_FILES = ['config/packages/twig.yaml', 'config/bundles.php', 'vendor/composer/installed.json'];

/** Fichiers dont le changement impose de relire la configuration de routing (en plus de config/routes/**). */
const ROUTE_CONFIG_FILES = ['config/routes.yaml', 'config/routes.php', 'composer.json', 'vendor/composer/installed.json'];

/** Globs à surveiller côté client (didChangeWatchedFiles). */
export const WATCHED_GLOBS = [
  '**/*.twig',
  '**/src/**/*.php',
  '**/tests/**/*.php',
  '**/config/routes/**',
  '**/config/packages/**',
  '**/config/services*.yaml',
  '**/var/cache/dev/*.xml',
  '**/var/cache/dev/*Deprecations.log',
  '**/config/reference.php',
  '**/translations/**',
  ...[...new Set([...TEMPLATE_CONFIG_FILES, ...ROUTE_CONFIG_FILES])].map((f) => `**/${f}`),
];

export interface ServiceBuildStats {
  services: number;
  parameters: number;
  /** XML du conteneur lu (undefined : absent, analyse statique seule). */
  containerXml: string | undefined;
  /** Le XML existe mais n'a pas pu être lu. */
  containerError?: string;
  durationMs: number;
}

export interface EntityBuildStats {
  entities: number;
  mappingDirs: number;
  durationMs: number;
}

export interface TranslationBuildStats {
  keys: number;
  domains: number;
  files: number;
  defaultLocale: string;
  durationMs: number;
}

export interface TemplateBuildStats {
  templates: number;
  roots: number;
  durationMs: number;
}

export interface UsageBuildStats {
  usages: number;
  files: number;
  durationMs: number;
}

export interface TwigBuildStats {
  filters: number;
  functions: number;
  tests: number;
  /** Le cœur de Twig vient de la table embarquée (vendor/twig/twig illisible). */
  builtinCore: boolean;
  componentsEnabled: boolean;
  components: number;
  durationMs: number;
}

/** Fichiers dont le changement impose de relire la config Twig (globales, composants). */
const TWIG_CONFIG_FILES = ['config/packages/twig.yaml', 'config/packages/twig_component.yaml', 'composer.json', 'vendor/composer/installed.json'];

export interface ContextBuildStats {
  roles: number;
  events: number;
  /** Les événements des classes *Events viennent de la table embarquée (vendor/ illisible). */
  builtinEvents: boolean;
  durationMs: number;
}

/** Les assets (public/, assets/) ne sont pas suivis par le file watcher : relus au plus toutes les… */
const ASSET_CACHE_MS = 3000;

export interface DeprecationBuildStats {
  deprecations: number;
  /** Rattachées à un emplacement du projet. */
  located: number;
  logFile: string | undefined;
  durationMs: number;
}

export interface RouteBuildStats {
  routes: number;
  complete: boolean;
  unresolved: string[];
  durationMs: number;
}

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** État d'un projet Symfony : réglages et index. Les lectures renvoient toujours l'état courant. */
export class ProjectState {
  templates = TemplateIndex.empty();
  templatesReady = false;
  vendorAvailable = false;
  routes = RouteIndex.empty();
  routesReady = false;
  services = ServiceIndex.empty();
  servicesReady = false;
  translations = TranslationIndex.empty();
  translationsReady = false;
  entities = EntityIndex.empty();
  entitiesReady = false;
  repositories: RepositoryResolver | undefined;
  /** Membres des classes PHP (projet et vendor/) : propriétés des objets dans Twig. */
  members: ClassMemberReader | undefined;
  forms: FormTypeResolver | undefined;
  locator: ControllerLocator | undefined;
  usages = UsageIndex.empty();
  usagesReady = false;
  /** Filtres, fonctions et tests Twig. */
  callables = TwigCallableIndex.empty();
  twigReady = false;
  /** Variables globales Twig : `app` et `twig.globals`. */
  twigGlobals: string[] = ['app'];

  /** Dépréciations de la dernière compilation du conteneur. */
  config: ConfigReference = emptyConfigReference();
  configReady = false;
  private configGeneration = 0;
  deprecations = DeprecationIndex.empty();
  deprecationsReady = false;
  private deprecationGeneration = 0;

  /** Rôles et attributs de sécurité. */
  roles = RoleIndex.empty();
  /** Pare-feux, access_control et role_hierarchy (environnement dev). */
  security: SecurityConfig = emptySecurityConfig();
  /** Événements (conteneur, classes *Events). */
  events = EventIndex.empty();
  contextsReady = false;

  private contextGeneration = 0;
  private securityRoles: RoleDeclaration[] = [];
  private vendorEvents: EventConstant[] = [];
  /** Rôles (voters, littéraux) et constantes d'événements des fichiers de src/. */
  private sourceRoles = new Map<string, RoleDeclaration[]>();
  private sourceEvents = new Map<string, EventConstant[]>();
  private envCache: { signature: string; services: ServiceIndex; index: EnvIndex } | undefined;
  private assetCache: { at: number; catalog: Promise<AssetCatalog> } | undefined;
  private templateGeneration = 0;
  private usageGeneration = 0;
  private twigGeneration = 0;
  private twigCore: TwigCallable[][] = [];
  /** Extensions du conteneur, par fichier, dans l'ordre du XML. */
  private twigContainer = new Map<string, TwigCallable[]>();
  /** Callables et composants déclarés dans src/, par fichier (mis à jour à chaque enregistrement). */
  private twigProject = new Map<string, TwigCallable[]>();
  /** Le cœur vient de vendor/, le conteneur est lu et chaque extension a un fichier lisible. */
  private twigSourcesComplete = false;
  /** Fichiers d'extensions dont les déclarations ne sont pas toutes comprises (nom dynamique, parent). */
  private twigUncertain = new Set<string>();
  private componentClasses = new Map<string, ComponentClass[]>();
  private componentConfig: ComponentConfig = { enabled: false, anonymousDirectory: 'components', defaults: [] };
  private routeGeneration = 0;
  private serviceGeneration = 0;
  private translationGeneration = 0;
  private entityGeneration = 0;
  private entityMappings: EntityMappingDir[] = [];
  private entityFiles = new Set<string>();
  private parsersForForms: Parsers | undefined;
  private psr4: Awaited<ReturnType<typeof readComposerInfo>>['psr4'] = [];
  private translationConfig: TranslationConfig | undefined;
  private translationDirs: TranslationDir[] = [];
  private translationLocales: TranslationLocales = { defaultLocale: 'en', fallbacks: [] };
  private readonly catalogues = new Map<string, CatalogueFile>();
  private staticServices: ServiceData | undefined;
  private container: { data: ServiceData; file: string; removedIds: Set<string> } | undefined;
  private staticRoutes: StaticRoutes | undefined;
  private consoleRoutes: { routes: RouteInfo[]; ranAt: number } | undefined;
  /** Fichiers re-parsés après le dernier passage de la console : leur version statique fait foi. */
  private readonly changedSinceConsole = new Set<string>();

  /** Dossier du workspace qui contient le projet (racine ou dossier parent d'un monorepo). */
  folder = '';
  /** Tâches d'indexation en cours (barre d'état). */
  indexingCount = 0;
  /** Début de la première indexation et fin déjà signalée (mesure de performance). */
  startedAt = Date.now();
  readyLogged = false;
  /** Dernier passage de bin/console. */
  console: { state: ConsoleState; message?: string } = { state: 'not-run' };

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
    return isInside(this.root, file);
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
  // Services et paramètres

  /**
   * Relit la config des services et, selon `what`, le XML du conteneur. Si le XML est illisible,
   * l'index garde l'analyse statique et l'ancien XML éventuel ; l'erreur est dans les stats.
   */
  async rebuildServices(what: 'all' | 'static' | 'container' = 'all'): Promise<ServiceBuildStats | undefined> {
    const generation = ++this.serviceGeneration;
    const started = Date.now();
    let containerError: string | undefined;
    const [staticData, container] = await Promise.all([
      what === 'container' && this.staticServices ? this.staticServices : loadStaticServices(this.root),
      what === 'static'
        ? this.container
        : this.readContainer().catch((err: unknown) => {
            containerError = err instanceof Error ? err.message : String(err);
            return this.container;
          }),
    ]);
    if (generation !== this.serviceGeneration) return undefined;
    this.staticServices = staticData;
    this.container = container;
    this.services = ServiceIndex.merge({ staticData, ...(container ? { container: container.data, removedIds: container.removedIds } : {}) });
    this.servicesReady = true;
    return {
      services: this.services.serviceCount,
      parameters: this.services.parameterCount,
      containerXml: container?.file,
      ...(containerError ? { containerError } : {}),
      durationMs: Date.now() - started,
    };
  }

  private async readContainer(): Promise<{ data: ServiceData; file: string; removedIds: Set<string> } | undefined> {
    const file = await findContainerXml(this.root, this.settings);
    if (!file) return undefined;
    const [data, removedIds] = await Promise.all([readContainerXml(file), readRemovedIds(file)]);
    return { data, file, removedIds };
  }

  /** Effet d'un changement de fichier sur les services. */
  serviceImpact(file: string, change: FileChange): 'static' | 'container' | false {
    const rel = this.rel(file);
    if (/^var\/cache\/dev\/[^/]*DebugContainer\.xml$/.test(rel)) return 'container';
    if (this.settings.containerXmlPath && path.resolve(this.root, this.settings.containerXmlPath) === file) return 'container';
    if (/^config\/(services[^/]*\.yaml|packages\/.*\.yaml)$/.test(rel)) return 'static';
    // Prototype `App\: { resource: ../src/ }` : un fichier PHP ajouté ou supprimé change la liste.
    if (rel.startsWith('src/') && file.endsWith('.php') && change !== 'changed') return 'static';
    return false;
  }

  // -------------------------------------------------------------------------------------------
  // Dépréciations

  /** Relit le journal des dépréciations du conteneur (à appeler après rebuildServices). */
  async rebuildDeprecations(parsers: Parsers): Promise<DeprecationBuildStats | undefined> {
    const generation = ++this.deprecationGeneration;
    const started = Date.now();
    const logFile = await findDeprecationLog(this.root, this.container?.file);
    const logged = logFile ? await readDeprecationLog(logFile) : [];
    const locator = new ControllerLocator(parsers, (await readComposerInfo(this.root)).psr4);
    const index = await DeprecationIndex.build(
      logged,
      {
        projectRoot: this.root,
        dockerWorkdir: this.settings.dockerWorkdir,
        locate: (cls, method) => (method ? locator.locate(`${cls}::${method}`) : locator.locateClass(cls)),
        readText: (file) => readFile(file, 'utf8'),
      },
      logFile,
    );
    if (generation !== this.deprecationGeneration) return undefined;
    this.deprecations = index;
    this.deprecationsReady = true;
    return {
      deprecations: index.size,
      located: index.all().filter((e) => e.location).length,
      logFile,
      durationMs: Date.now() - started,
    };
  }

  /** Le fichier est le journal des dépréciations du conteneur. */
  // -------------------------------------------------------------------------------------------
  // Clés de configuration

  /** Options des extensions : config/reference.php, sinon console (si fournie), sinon table embarquée. */
  async rebuildConfig(console?: ConfigConsole): Promise<{ extensions: number; source: string; durationMs: number } | undefined> {
    const generation = ++this.configGeneration;
    const started = Date.now();
    const config = await loadConfigReference(this.root, console);
    if (generation !== this.configGeneration) return undefined;
    this.config = config;
    this.configReady = true;
    return { extensions: config.extensions.size, source: config.source, durationMs: Date.now() - started };
  }

  configImpact(file: string): boolean {
    return this.rel(file) === 'config/reference.php';
  }

  deprecationImpact(file: string): boolean {
    if (/^var\/cache\/dev\/[^/]*Deprecations\.log$/.test(this.rel(file))) return true;
    return !!this.settings.containerXmlPath && deprecationLogFor(path.resolve(this.root, this.settings.containerXmlPath)) === file;
  }

  // -------------------------------------------------------------------------------------------
  // Traductions

  /**
   * Relit la configuration du traducteur et tous les catalogues. Les `%paramètres%` de la config
   * sont résolus avec l'index des services : à appeler après rebuildServices.
   */
  async rebuildTranslations(): Promise<TranslationBuildStats | undefined> {
    const generation = ++this.translationGeneration;
    const started = Date.now();
    const config = await readTranslationConfig(this.root, (name) => this.services.getParameter(name)?.value);
    // Sans default_locale statique : valeur du conteneur compilé (ou défaut du noyau, `en`).
    const kernelLocale = this.services.getParameter('kernel.default_locale')?.value;
    const defaultLocale = config.defaultLocale ?? (typeof kernelLocale === 'string' ? kernelLocale : 'en');
    const locales: TranslationLocales = { defaultLocale, fallbacks: config.fallbacks };
    const dirs = await discoverTranslationDirs(this.root, config);
    const files = await loadCatalogueFiles(dirs, locales);
    if (generation !== this.translationGeneration) return undefined;

    this.translationConfig = config;
    this.translationDirs = dirs;
    this.translationLocales = locales;
    this.catalogues.clear();
    for (const f of files) this.catalogues.set(f.path, f);
    this.translations = TranslationIndex.build(files, locales);
    this.translationsReady = true;
    return {
      keys: this.translations.size,
      domains: this.translations.domains().length,
      files: files.length,
      defaultLocale,
      durationMs: Date.now() - started,
    };
  }

  /** `framework.translator.default_path` : où créer un catalogue. */
  get translationDefaultPath(): string {
    return this.translationConfig?.defaultPath ?? path.join(this.root, 'translations');
  }

  /** Catalogues lus, dans l'ordre de chargement (gestionnaire de traductions). */
  get catalogueFiles(): CatalogueFile[] {
    return this.orderedCatalogues();
  }

  /** Catalogues dans l'ordre de chargement de Symfony : par dossier, puis par chemin. */
  private orderedCatalogues(): CatalogueFile[] {
    const ordered: CatalogueFile[] = [];
    const remaining = new Map(this.catalogues);
    for (const dir of this.translationDirs) {
      const inDir = [...remaining.values()]
        .filter((c) => isInside(dir.dir, c.path))
        .map((c) => ({ c, rel: path.relative(dir.dir, c.path).split(path.sep).join('/') }))
        .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
      for (const { c } of inDir) {
        ordered.push(c);
        remaining.delete(c.path);
      }
    }
    return ordered;
  }

  /** Effet d'un changement de fichier sur les traductions (la config passe par les services). */
  translationImpact(file: string): 'rebuild' | 'file' | false {
    if (['config/bundles.php', 'vendor/composer/installed.json'].includes(this.rel(file))) return 'rebuild';
    if (!this.translationsReady || !parseCatalogueFileName(path.basename(file))) return false;
    if (this.translationDirs.some((d) => isInside(d.dir, file))) return 'file';
    // Dossier configuré qui n'existait pas encore (translations/ créé après le démarrage).
    const config = this.translationConfig;
    if (config && [config.defaultPath, ...config.paths].some((d) => isInside(d, file))) return 'rebuild';
    return false;
  }

  /** Relit un catalogue ; true si l'index a changé. */
  async updateTranslationFile(file: string, change: FileChange): Promise<boolean> {
    const dir = this.translationDirs.find((d) => isInside(d.dir, file));
    if (!dir) return false;
    const name = parseCatalogueFileName(path.basename(file));
    const { defaultLocale, fallbacks } = this.translationLocales;
    const wanted = !!name && (!isRestrictedDir(dir) || name.locale === defaultLocale || fallbacks.includes(name.locale));
    const catalogue = change !== 'deleted' && wanted ? await readCatalogueFile(file) : undefined;
    const before = this.catalogues.get(file);
    if (catalogue) this.catalogues.set(file, catalogue);
    else this.catalogues.delete(file);
    if (JSON.stringify(before) === JSON.stringify(catalogue)) return false;
    this.translations = TranslationIndex.build(this.orderedCatalogues(), this.translationLocales);
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Doctrine et formulaires

  /** Relit les entités (dossiers de mapping de doctrine.yaml) et réinitialise les types de formulaire. */
  async rebuildEntities(parsers: Parsers): Promise<EntityBuildStats | undefined> {
    const generation = ++this.entityGeneration;
    const started = Date.now();
    const [composer, mappings] = await Promise.all([
      readComposerInfo(this.root),
      readDoctrineMappings(this.root, (name) => this.services.getParameter(name)?.value),
    ]);
    const load = await loadEntities(parsers, composer.psr4, mappings);
    if (generation !== this.entityGeneration) return undefined;
    this.psr4 = composer.psr4;
    this.entityMappings = mappings;
    this.entityFiles = new Set(load.files);
    this.entities = load.index;
    this.repositories = new RepositoryResolver(parsers, composer.psr4, load.index);
    this.members = new ClassMemberReader(parsers, composer.psr4);
    this.entitiesReady = true;
    this.parsersForForms = parsers;
    this.resetForms();
    return { entities: load.index.size, mappingDirs: mappings.length, durationMs: Date.now() - started };
  }

  /** Les options des types de formulaire sont relues à la demande (cache vidé). */
  resetForms(): void {
    if (!this.parsersForForms) return;
    this.forms = new FormTypeResolver(this.parsersForForms, this.psr4, formExtensionClasses(this.services));
    if (this.repositories) this.repositories = new RepositoryResolver(this.parsersForForms, this.psr4, this.entities);
  }

  /** Effet d'un changement de fichier sur les entités : tout relire, ou rien. */
  entityImpact(file: string): 'rebuild' | false {
    const rel = this.rel(file);
    if (/^config\/packages\/(.+\/)?doctrine[^/]*\.ya?ml$/.test(rel) || rel === 'composer.json') return 'rebuild';
    if (!file.endsWith('.php')) return false;
    if (this.entityFiles.has(file)) return 'rebuild';
    return this.entityMappings.some((m) => isInside(m.dir, file)) ? 'rebuild' : false;
  }

  // -------------------------------------------------------------------------------------------
  // Usages (références inverses)

  /** Relit tous les fichiers sources du projet (PHP, Twig, YAML de config/). */
  async rebuildUsages(parsers: Parsers): Promise<UsageBuildStats | undefined> {
    const generation = ++this.usageGeneration;
    const load = await loadUsageIndex(parsers, this.root);
    if (generation !== this.usageGeneration) return undefined;
    this.usages = load.index;
    this.usagesReady = true;
    return { usages: load.index.size, files: load.files, durationMs: load.durationMs };
  }

  /** Relit un fichier modifié sur le disque ; true si le fichier fait partie des sources lues. */
  async updateUsageFile(parsers: Parsers, file: string, change: FileChange): Promise<boolean> {
    if (change === 'deleted') {
      // Un dossier supprimé n'est signalé qu'une fois : ses fichiers sont retirés avec lui.
      return this.usages.removeFile(file) || this.usages.removeDirectory(file);
    }
    if (!isUsageFile(this.root, file)) return false;
    const index = this.usages;
    const usages = await readFileUsages(parsers, file);
    if (index !== this.usages) return false; // index reconstruit entre-temps
    if (usages) index.setFile(file, usages);
    else index.removeFile(file);
    return true;
  }

  /** Document ouvert : son contenu (même non enregistré) remplace celui du disque. */
  setDocumentUsages(parsers: Parsers, doc: ParsedDocument): boolean {
    if (!doc.path || !isUsageFile(this.root, doc.path)) return false;
    this.usages.setFile(doc.path, extractUsages(parsers, doc));
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Twig : filtres, fonctions, tests, globales, composants

  /** Relit les extensions Twig (cœur, conteneur, src/) et les composants. À appeler après rebuildServices. */
  async rebuildTwig(parsers: Parsers): Promise<TwigBuildStats | undefined> {
    const generation = ++this.twigGeneration;
    const started = Date.now();
    const [composer, twigConfig] = await Promise.all([readComposerInfo(this.root), readTwigConfig(this.root)]);
    const core: TwigCallable[][] = [];
    for (const cls of CORE_EXTENSIONS) {
      const found = await readClassCallables(parsers, composer.psr4, cls);
      if (found) core.push(found.callables);
    }
    const builtinCore = core.length === 0;
    if (builtinCore) core.push(builtinCallables());
    const container = new Map<string, TwigCallable[]>();
    const uncertain = new Set<string>();
    let missing = 0;
    for (const cls of containerExtensionClasses(this.services)) {
      const found = await readClassCallables(parsers, composer.psr4, cls);
      if (!found) missing++;
      else if (!container.has(found.file)) {
        container.set(found.file, found.callables);
        if (found.uncertain) uncertain.add(found.file);
      }
    }
    const project = new Map<string, TwigCallable[]>();
    const components = new Map<string, ComponentClass[]>();
    for (const file of await listSourcePhpFiles(this.root)) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      const callables = parseTwigCallables(parsers, file, text);
      if (callables.length > 0) project.set(file, callables);
      const classes = parseComponentClasses(parsers, file, text);
      if (classes.length > 0) components.set(file, classes);
    }
    const componentConfig = await readComponentConfig(this.root, composer.installedPackages);
    if (generation !== this.twigGeneration) return undefined;
    this.twigCore = core;
    this.twigContainer = container;
    this.twigUncertain = uncertain;
    // Même texte que le conteneur, qui y ajoute les callables des classes parentes.
    for (const [file, callables] of container) if (project.has(file)) project.set(file, callables);
    this.twigSourcesComplete = !builtinCore && this.services.hasContainer && missing === 0;
    this.twigProject = project;
    this.componentClasses = components;
    this.componentConfig = componentConfig;
    this.twigGlobals = [...new Set(['app', ...twigConfig.globals])];
    this.remergeCallables();
    this.twigReady = true;
    return {
      filters: this.callables.all('filter').length,
      functions: this.callables.all('function').length,
      tests: this.callables.all('test').length,
      builtinCore,
      componentsEnabled: componentConfig.enabled,
      components: this.components.size,
      durationMs: Date.now() - started,
    };
  }

  /**
   * Index Twig complet : tout nom absent est vraiment inconnu de Twig (diagnostic). Il faut le cœur
   * lu dans vendor/, le conteneur compilé (extensions des bundles) et des extensions comprises.
   */
  get twigComplete(): boolean {
    return this.twigReady && this.twigSourcesComplete && this.twigUncertain.size === 0;
  }

  /** Ordre d'enregistrement : cœur, extensions du conteneur, puis celles de src/ seulement (version la plus récente d'un fichier). */
  private remergeCallables(): void {
    const groups: TwigCallable[][] = [...this.twigCore];
    for (const [file, callables] of this.twigContainer) groups.push(this.twigProject.get(file) ?? callables);
    for (const [file, callables] of this.twigProject) if (!this.twigContainer.has(file)) groups.push(callables);
    this.callables = TwigCallableIndex.build(groups);
  }

  /** Composants Twig (les anonymes suivent l'index des templates). */
  get components(): ComponentIndex {
    if (!this.componentConfig.enabled) return ComponentIndex.empty();
    return ComponentIndex.build(this.componentConfig, [...this.componentClasses.values()].flat(), this.templates);
  }

  /** Effet d'un changement de fichier sur Twig : tout relire, re-parser ce fichier, ou rien. */
  twigImpact(file: string): 'rebuild' | 'file' | false {
    const rel = this.rel(file);
    if (TWIG_CONFIG_FILES.includes(rel)) return 'rebuild';
    return this.twigReady && rel.startsWith('src/') && rel.endsWith('.php') ? 'file' : false;
  }

  /** Re-parse un fichier PHP de src/ ; true si les callables ou les composants ont changé. */
  async updateTwigFile(parsers: Parsers, file: string, change: FileChange): Promise<boolean> {
    let text = '';
    if (change !== 'deleted') {
      try {
        text = await readFile(file, 'utf8');
      } catch {
        text = '';
      }
    }
    const callables = parseTwigCallables(parsers, file, text);
    const classes = parseComponentClasses(parsers, file, text);
    if (this.twigContainer.has(file)) {
      // Re-parse du seul fichier : les callables hérités d'une classe parente sont perdus.
      if (declarationsUncertain(text, callables.length) || extensionParent(parsers, text)) this.twigUncertain.add(file);
      else this.twigUncertain.delete(file);
    }
    const before = JSON.stringify([this.twigProject.get(file) ?? [], this.componentClasses.get(file) ?? []]);
    if (callables.length > 0) this.twigProject.set(file, callables);
    else this.twigProject.delete(file);
    if (classes.length > 0) this.componentClasses.set(file, classes);
    else this.componentClasses.delete(file);
    if (JSON.stringify([callables, classes]) === before) return false;
    this.remergeCallables();
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Variables d'environnement, rôles, événements, assets (jalon 10)

  /** Relit la sécurité, les événements et les fichiers de src/. À appeler après rebuildServices. */
  async rebuildContexts(parsers: Parsers): Promise<ContextBuildStats | undefined> {
    const generation = ++this.contextGeneration;
    const started = Date.now();
    const composer = await readComposerInfo(this.root);
    const securityRoles = await readSecurityRoles(this.root);
    const security = await readSecurityConfig(this.root);
    const vendorEvents = await readVendorEventConstants(parsers, composer.psr4);
    const sourceRoles = new Map<string, RoleDeclaration[]>();
    const sourceEvents = new Map<string, EventConstant[]>();
    for (const file of await listSourcePhpFiles(this.root)) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      const facts = this.parseContextFile(parsers, file, text);
      if (facts.roles.length > 0) sourceRoles.set(file, facts.roles);
      if (facts.events.length > 0) sourceEvents.set(file, facts.events);
    }
    if (generation !== this.contextGeneration) return undefined;
    this.securityRoles = securityRoles;
    this.security = security;
    this.vendorEvents = vendorEvents;
    this.sourceRoles = sourceRoles;
    this.sourceEvents = sourceEvents;
    this.remergeContexts();
    this.contextsReady = true;
    return { roles: this.roles.size, events: this.events.size, builtinEvents: vendorEvents.length === 0, durationMs: Date.now() - started };
  }

  private parseContextFile(parsers: Parsers, file: string, text: string): { roles: RoleDeclaration[]; events: EventConstant[] } {
    return {
      roles: [...parseVoterAttributes(parsers, file, text), ...roleLiterals(file, text)],
      events: path.basename(file).endsWith('Events.php') ? parseEventConstants(parsers, file, text) : [],
    };
  }

  private remergeContexts(): void {
    this.roles = RoleIndex.build([...this.securityRoles, ...[...this.sourceRoles.values()].flat()]);
    const { listeners, aliases } = containerEventData(this.services);
    const constants = this.vendorEvents.length > 0 ? this.vendorEvents : builtinEvents();
    this.events = EventIndex.build({ constants: [...constants, ...[...this.sourceEvents.values()].flat()], listeners, aliases });
  }

  /** Effet d'un changement de fichier : tout relire (sécurité, composer), re-parser ce fichier, ou rien. */
  contextImpact(file: string): 'rebuild' | 'file' | false {
    const rel = this.rel(file);
    if (/^config\/packages\/([^/]+\/)?security\.ya?ml$/.test(rel) || rel === 'composer.json' || rel === 'vendor/composer/installed.json') {
      return 'rebuild';
    }
    return this.contextsReady && rel.startsWith('src/') && rel.endsWith('.php') ? 'file' : false;
  }

  /** Re-parse un fichier de src/ ; true si les rôles ou les événements ont changé. */
  async updateContextFile(parsers: Parsers, file: string, change: FileChange): Promise<boolean> {
    let text = '';
    if (change !== 'deleted') {
      try {
        text = await readFile(file, 'utf8');
      } catch {
        text = '';
      }
    }
    const facts = this.parseContextFile(parsers, file, text);
    const before = JSON.stringify([this.sourceRoles.get(file) ?? [], this.sourceEvents.get(file) ?? []]);
    if (facts.roles.length > 0) this.sourceRoles.set(file, facts.roles);
    else this.sourceRoles.delete(file);
    if (facts.events.length > 0) this.sourceEvents.set(file, facts.events);
    else this.sourceEvents.delete(file);
    if (JSON.stringify([facts.roles, facts.events]) === before) return false;
    this.remergeContexts();
    return true;
  }

  /** Variables des fichiers .env (relues s'ils ont changé) et défauts `env(NOM)` du conteneur. */
  async envIndex(): Promise<EnvIndex> {
    const signature = await envFilesSignature(this.root);
    const cached = this.envCache;
    if (cached && cached.signature === signature && cached.services === this.services) return cached.index;
    const services = this.services;
    const index = EnvIndex.build(await loadEnvVariables(this.root), services.parameterNames());
    this.envCache = { signature, services, index };
    return index;
  }

  /** Assets et contrôleurs Stimulus, relus au plus toutes les ASSET_CACHE_MS. */
  assetCatalog(): Promise<AssetCatalog> {
    const now = Date.now();
    if (this.assetCache && now - this.assetCache.at < ASSET_CACHE_MS) return this.assetCache.catalog;
    const catalog = (async () => {
      const { installedPackages } = await readComposerInfo(this.root);
      const assetMapper = await assetMapperEnabled(this.root, installedPackages);
      const [files, controllers] = await Promise.all([listAssets(this.root, assetMapper), listStimulusControllers(this.root)]);
      return { files, controllers };
    })();
    this.assetCache = { at: now, catalog };
    return catalog;
  }

  /** Contexte des fonctionnalités du jalon 10 (index courants). */
  symfonyContext(parsers: Parsers): SymfonyContext {
    return {
      parsers,
      projectRoot: this.root,
      env: () => this.envIndex(),
      roles: this.roles,
      security: this.security,
      events: this.events,
      assets: () => this.assetCatalog(),
    };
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
