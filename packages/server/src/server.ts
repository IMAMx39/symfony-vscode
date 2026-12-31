#!/usr/bin/env node
// Point d'entrée du serveur LSP Symfony. Aucune dépendance à l'API VS Code :
// lancé en stdio (`node dist/server.js --stdio`) par n'importe quel client LSP.
//
// Règle : le serveur ne bloque jamais. L'indexation tourne en tâche de fond et les requêtes
// répondent avec l'état courant des index.
//
// initializationOptions (facultatives) :
//   { workspaceTrusted: boolean }  — autorise l'exécution de bin/console (code PHP du projet).
//                                    Absent = non approuvé. Notification `symfony/workspaceTrusted`
//                                    quand l'utilisateur approuve le dossier en cours de session.

import { readFile } from 'node:fs/promises';
import {
  type CodeAction,
  CodeActionKind,
  type CodeLens,
  CodeLensRefreshRequest,
  type CompletionItem,
  type Definition,
  type Diagnostic,
  DidChangeConfigurationNotification,
  DidChangeWatchedFilesNotification,
  FileChangeType,
  type Hover,
  type InitializeParams,
  type InitializeResult,
  type Location,
  type LocationLink,
  type Position,
  ProposedFeatures,
  type Range,
  ResponseError,
  TextDocumentSyncKind,
  TextDocuments,
  type WorkspaceEdit,
  type WorkspaceFolder,
  createConnection,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { setLocale, t } from './i18n';
import { runConsole } from './console/executor';
import { assetCompletion, assetDefinition } from './features/assets';
import { type StimulusContext, stimulusCompletion, stimulusDefinition, stimulusHover } from './features/stimulus';
import { addTranslationActions, createTemplateAction } from './features/codeActions';
import { symfonyCodeLenses } from './features/codeLens';
import { type ConfigKeyContext, configDiagnostics, configKeyCompletion, configKeyDefinition, configKeyHover } from './features/configKeys';
import { type DeprecationItem, deprecationDiagnostics, deprecationItems } from './features/deprecations';
import { injectedImplementation, injectedServiceHover } from './features/injectedService';
import { matchUrl, parseUrlInput } from './features/urlMatch';
import { doctrineDiagnostics } from './features/doctrineDiagnostics';
import { doctrineCompletion } from './features/doctrineCompletion';
import { doctrineDefinition } from './features/doctrineDefinition';
import { envCompletion, envDefinition, envHover } from './features/envVariables';
import { eventCompletion, eventDefinition, eventHover } from './features/events';
import type { DoctrineContext } from './features/doctrineReferences';
import { formCompletion } from './features/formCompletion';
import { formDefinition } from './features/formDefinition';
import type { FormContext } from './features/formReferences';
import { securityCodeLenses } from './features/securityAccess';
import { roleCompletion, roleDefinition, roleHover } from './features/securityRoles';
import type { SymfonyContext } from './features/symfonyContext';
import { routeCompletion } from './features/routeCompletion';
import { routeDefinition } from './features/routeDefinition';
import { routeDiagnostics } from './features/routeDiagnostics';
import { routeHover } from './features/routeHover';
import { routeParameterCompletion, routeParameterDiagnostics } from './features/routeParameters';
import type { RouteContext } from './features/routeReferences';
import { SERVICE_TRIGGER_CHARACTERS, serviceCompletion } from './features/serviceCompletion';
import { serviceDefinition } from './features/serviceDefinition';
import { serviceDiagnostics } from './features/serviceDiagnostics';
import { serviceHover } from './features/serviceHover';
import type { ServiceContext } from './features/serviceReferences';
import { type ReferenceContext, type ReferenceTarget, symfonyReferences } from './features/symfonyReferences';
import { TEMPLATE_TRIGGER_CHARACTERS, templateCompletion } from './features/templateCompletion';
import { templateDefinition } from './features/templateDefinition';
import { templateDiagnostics } from './features/templateDiagnostics';
import type { TemplateContext } from './features/templateReferences';
import { translationCompletion } from './features/translationCompletion';
import { translationDefinition } from './features/translationDefinition';
import { translationDiagnostics } from './features/translationDiagnostics';
import { translationHover } from './features/translationHover';
import { type TranslationEditRequest, type TranslationTable, type TranslationTableContext, translationEdit, translationTable } from './features/translationTable';
import { TWIG_TRIGGER_CHARACTERS, twigCompletion } from './features/twigCompletion';
import type { TwigContext } from './features/twigContext';
import { twigDefinition } from './features/twigDefinition';
import { twigHover } from './features/twigMembers';
import { type RenameContext, prepareSymfonyRename, symfonyRename } from './features/rename';
import { workspaceSymbols } from './features/workspaceSymbols';
import { symfonyInlayHints } from './features/inlayHints';
import { twigCallableHover } from './features/twigCallableHover';
import { twigCallableDiagnostics } from './features/twigDiagnostics';
import { collectDiagnosis, formatDiagnosis } from './features/diagnose';
import { componentHover } from './features/twigComponents';
import type { TranslationContext } from './features/translationReferences';
import type { Usage } from './index/usageIndex';
import { DocumentTrees, type ParsedDocument } from './parsing/documents';
import { Parsers, bundledAssets } from './parsing/parsers';
import { findSymfonyProjects } from './project/detect';
import { type FileChange, ProjectState, WATCHED_GLOBS } from './project/projectState';
import { DEFAULT_SETTINGS, type SymfonySettings, normalizeSettings } from './project/settings';
import { type ProjectStatus, type StatusNotification, formatStatus } from './project/status';
import { pathToUri, uriToPath } from './project/uri';

export const REFRESH_COMMAND = 'symfony.refreshIndex';
/** Renvoie l'état des index en texte (VS Code l'affiche via la commande symfony.showStatus). */
export const STATUS_COMMAND = 'symfony.status';
/**
 * Routes correspondant à une URL : arguments `[url]` (URL, chemin, éventuellement précédé d'une
 * méthode `POST /x`), réponse MatchUrlResult. Le client choisit la route et ouvre l'emplacement.
 */
export const MATCH_URL_COMMAND = 'symfony.matchUrl';
/** Dépréciations de la compilation du conteneur de chaque projet : réponse DeprecationItem[]. */
export const DEPRECATIONS_COMMAND = 'symfony.deprecations';
/** Gestionnaire de traductions : tableau (sans argument) et modification d'une cellule. */
export const TRANSLATION_TABLE_COMMAND = 'symfony.translationTable';
export const SET_TRANSLATION_COMMAND = 'symfony.setTranslation';
/** Diagnostic de la configuration de chaque projet : rapport Markdown (lance `bin/console --version`). */
export const DIAGNOSE_COMMAND = 'symfony.diagnose';
/** Notification serveur → client : état des index (StatusNotification), pour une barre d'état. */
const STATUS_NOTIFICATION = 'symfony/status';
const TRUST_NOTIFICATION = 'symfony/workspaceTrusted';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

const state = {
  folders: [] as WorkspaceFolder[],
  supportsConfiguration: false,
  supportsConfigurationRegistration: false,
  supportsWatchedFilesRegistration: false,
  supportsDefinitionLinks: false,
  supportsImplementationLinks: false,
  supportsCodeLensRefresh: false,
  supportsInlayHintRefresh: false,
  /** Le client sait créer un fichier depuis un WorkspaceEdit (« Créer le template »…). */
  supportsCreateFile: false,
  /** Le client a approuvé le dossier : bin/console peut être exécuté. */
  consoleAllowed: false,
  projects: new Map<string, ProjectState>(),
  /** Réglage symfony.projectRoot lu pour chaque dossier du workspace (détection faite). */
  folderProjectRoots: new Map<string, string>(),
  parsers: undefined as Parsers | undefined,
};

const trees = new DocumentTrees(() => state.parsers);
let parsersReady: Promise<Parsers> | undefined;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------------------------
// Cycle de vie

connection.onInitialize((params: InitializeParams): InitializeResult => {
  setLocale(params.locale);
  const caps = params.capabilities;
  state.supportsConfiguration = caps.workspace?.configuration === true;
  state.supportsConfigurationRegistration = caps.workspace?.didChangeConfiguration?.dynamicRegistration === true;
  state.supportsWatchedFilesRegistration = caps.workspace?.didChangeWatchedFiles?.dynamicRegistration === true;
  state.supportsDefinitionLinks = caps.textDocument?.definition?.linkSupport === true;
  state.supportsImplementationLinks = caps.textDocument?.implementation?.linkSupport === true;
  state.supportsCodeLensRefresh = caps.workspace?.codeLens?.refreshSupport === true;
  state.supportsInlayHintRefresh = caps.workspace?.inlayHint?.refreshSupport === true;
  const workspaceEdit = caps.workspace?.workspaceEdit;
  state.supportsCreateFile = workspaceEdit?.documentChanges === true && (workspaceEdit.resourceOperations ?? []).includes('create');
  const options = params.initializationOptions as { workspaceTrusted?: unknown } | undefined;
  state.consoleAllowed = options?.workspaceTrusted === true;
  state.folders = params.workspaceFolders ?? (params.rootUri ? [{ uri: params.rootUri, name: 'root' }] : []);
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      // `.` : champs DQL (`p.|`) du QueryBuilder Doctrine.
      completionProvider: {
        triggerCharacters: [...new Set([...TEMPLATE_TRIGGER_CHARACTERS, ...SERVICE_TRIGGER_CHARACTERS, ...TWIG_TRIGGER_CHARACTERS, '.'])],
      },
      definitionProvider: true,
      // Service réellement injecté dans un paramètre typé par une interface.
      implementationProvider: true,
      hoverProvider: true,
      referencesProvider: true,
      renameProvider: { prepareProvider: true },
      workspaceSymbolProvider: true,
      inlayHintProvider: true,
      codeLensProvider: { resolveProvider: false },
      codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
      executeCommandProvider: { commands: [REFRESH_COMMAND, STATUS_COMMAND, MATCH_URL_COMMAND, DEPRECATIONS_COMMAND, TRANSLATION_TABLE_COMMAND, SET_TRANSLATION_COMMAND, DIAGNOSE_COMMAND] },
    },
    serverInfo: { name: 'symfony-language-server', version: '0.0.1' },
  };
});

connection.onInitialized(() => {
  if (state.supportsConfigurationRegistration) {
    connection.client.register(DidChangeConfigurationNotification.type, { section: 'symfony' }).catch((err: unknown) => {
      connection.console.warn(`Could not register for configuration changes: ${String(err)}`);
    });
  }
  if (state.supportsWatchedFilesRegistration) {
    connection.client
      .register(DidChangeWatchedFilesNotification.type, { watchers: WATCHED_GLOBS.map((globPattern) => ({ globPattern })) })
      .catch((err: unknown) => connection.console.warn(`Could not register file watchers: ${String(err)}`));
  } else {
    connection.console.warn('Client does not support file watching: the index will not follow file changes.');
  }
  // Ne pas attendre : le serveur répond immédiatement avec l'état courant.
  parsersReady = loadParsers();
  parsersReady.catch(() => undefined); // déjà logué ; les consommateurs gèrent l'échec
  void detectProjects().catch((err: unknown) => connection.console.error(errorMessage(err)));
});

async function loadParsers(): Promise<Parsers> {
  const started = Date.now();
  try {
    state.parsers = await Parsers.load(bundledAssets(__dirname));
  } catch (err) {
    connection.console.error(errorMessage(err));
    throw err;
  }
  connection.console.info(`tree-sitter ready (${state.parsers.languages().join(', ')}) in ${Date.now() - started} ms`);
  scheduleValidateAll();
  return state.parsers;
}

connection.onNotification(TRUST_NOTIFICATION, () => {
  if (state.consoleAllowed) return;
  state.consoleAllowed = true;
  connection.console.info('Workspace trusted: running bin/console.');
  for (const project of state.projects.values()) {
    if (project.settings.runConsoleOnStartup && project.routesReady) void track(project, runConsoleRoutes(project));
  }
});

// ---------------------------------------------------------------------------------------------
// Projets et réglages

async function readSettings(root: string): Promise<SymfonySettings> {
  if (!state.supportsConfiguration) return { ...DEFAULT_SETTINGS };
  const raw: unknown = await connection.workspace.getConfiguration({ scopeUri: pathToUri(root), section: 'symfony' });
  return normalizeSettings(raw);
}

connection.onDidChangeConfiguration(() => {
  void (async () => {
    // symfony.projectRoot modifié : le dossier est redétecté.
    for (const folder of folderRoots()) {
      if (!state.folderProjectRoots.has(folder)) continue; // détection initiale en cours
      try {
        const { projectRoot } = await readSettings(folder);
        if (state.folderProjectRoots.get(folder) === projectRoot) continue;
        for (const [root, p] of state.projects) if (p.folder === folder) state.projects.delete(root);
        await detectFolder(folder);
      } catch (err) {
        connection.console.error(`Failed to re-detect ${folder}: ${errorMessage(err)}`);
      }
    }
    for (const project of state.projects.values()) {
      try {
        project.settings = await readSettings(project.root);
      } catch (err) {
        connection.console.error(`Failed to read settings for ${project.root}: ${String(err)}`);
      }
    }
    scheduleValidateAll(); // symfony.diagnostics.* a pu changer
    scheduleCodeLensRefresh(); // symfony.codeLens a pu changer
    scheduleStatus();
  })();
});

/** Dossiers locaux du workspace (les dossiers distants ou virtuels sont hors périmètre). */
function folderRoots(): string[] {
  const roots: string[] = [];
  for (const folder of state.folders) {
    try {
      roots.push(uriToPath(folder.uri));
    } catch {
      // dossier distant / virtuel
    }
  }
  return roots;
}

async function detectProjects(): Promise<void> {
  for (const folder of folderRoots()) await detectFolder(folder);
  scheduleStatus();
}

/** Projets Symfony du dossier : à la racine, dans un sous-dossier (monorepo), ou symfony.projectRoot. */
async function detectFolder(folder: string): Promise<void> {
  const { projectRoot } = await readSettings(folder);
  state.folderProjectRoots.set(folder, projectRoot);
  const projects = await findSymfonyProjects(folder, projectRoot);
  if (projects.length === 0) {
    const hint = projectRoot ? ` (symfony.projectRoot: ${projectRoot})` : '';
    connection.console.info(`No Symfony project detected in ${folder}${hint}`);
    return;
  }
  for (const project of projects) {
    const projectState = new ProjectState(project, await readSettings(project.root));
    projectState.folder = folder;
    state.projects.set(project.root, projectState);
    connection.console.info(
      `Symfony project detected: ${project.root} (symfony/framework-bundle ${project.frameworkBundleConstraint}, executor: ${projectState.settings.executor})`,
    );
    void track(projectState, rebuildTemplates(projectState));
    void track(projectState, indexServices(projectState, 'all'));
    void track(projectState, indexRoutes(projectState, { console: 'startup' }));
    void track(projectState, indexUsages(projectState));
  }
}

// ---------------------------------------------------------------------------------------------
// État des index (barre d'état du client, commande symfony.status)

function heapMb(): number {
  return Math.round(process.memoryUsage().heapUsed / (1024 * 1024));
}

/** Suit une tâche d'indexation ; logue la durée totale quand le projet est indexé la première fois. */
async function track(project: ProjectState, work: Promise<unknown>): Promise<void> {
  project.indexingCount++;
  scheduleStatus();
  try {
    await work;
  } finally {
    project.indexingCount--;
    scheduleStatus();
    if (project.indexingCount === 0 && !project.readyLogged) {
      project.readyLogged = true;
      connection.console.info(
        `Indexing complete in ${Date.now() - project.startedAt} ms (server heap ${heapMb()} MB) — ${project.root}`,
      );
    }
  }
}

function projectStatus(p: ProjectState): ProjectStatus {
  return {
    root: p.root,
    indexing: p.indexingCount > 0,
    templates: p.templates.size,
    routes: p.routes.size,
    routeSource: p.hasConsoleRoutes ? 'debug:router' : 'static',
    routesComplete: p.routes.complete,
    services: p.services.serviceCount,
    parameters: p.services.parameterCount,
    containerXml: p.services.hasContainer,
    translations: p.translations.size,
    defaultLocale: p.translations.defaultLocale,
    entities: p.entities.size,
    usages: p.usages.size,
    deprecations: p.deprecations.size,
    configExtensions: p.config.extensions.size,
    configSource: p.config.source,
    console: p.console,
  };
}

function currentStatus(): StatusNotification {
  const projects = [...state.projects.values()].map(projectStatus);
  return { indexing: projects.some((p) => p.indexing), projects, heapMb: heapMb() };
}

function scheduleStatus(): void {
  debounce('status', 100, () => void connection.sendNotification(STATUS_NOTIFICATION, currentStatus()));
}

async function rebuildTemplates(project: ProjectState): Promise<void> {
  try {
    const stats = await project.rebuildTemplates();
    if (!stats) return; // supplantée par une reconstruction plus récente
    connection.console.info(
      `Templates indexed: ${stats.templates} templates (${stats.roots} roots) in ${stats.durationMs} ms — ${project.root}`,
    );
    scheduleValidateAll();
    scheduleCodeLensRefresh();
  } catch (err) {
    connection.console.error(`Template indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/**
 * Services et paramètres : XML du conteneur (s'il existe) + analyse statique de la config.
 * Puis les traductions, dont la config (`default_locale: '%app.locale%'`…) dépend des paramètres.
 */
async function indexServices(project: ProjectState, what: 'all' | 'static' | 'container'): Promise<void> {
  try {
    const stats = await project.rebuildServices(what);
    if (!stats) return; // supplantée : la reconstruction plus récente réindexera les traductions
    if (stats.containerError) connection.console.warn(`Container XML ignored: ${stats.containerError}`);
    const source = stats.containerXml ? `container XML + config` : 'config only, no container XML: run cache:warmup';
    connection.console.info(
      `Services indexed: ${stats.services} services, ${stats.parameters} parameters (${source}) in ${stats.durationMs} ms — ${project.root}`,
    );
  } catch (err) {
    connection.console.error(`Service indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
  await indexTranslations(project);
  await indexEntities(project);
  await indexTwig(project);
  await indexContexts(project);
  await indexDeprecations(project);
  await indexConfig(project, 'startup');
}

/**
 * Options des extensions (clés de configuration) : config/reference.php ; sans lui, la console
 * (dossier approuvé, et au démarrage seulement si runConsoleOnStartup), sinon la table embarquée.
 */
async function indexConfig(project: ProjectState, when: 'startup' | 'refresh'): Promise<void> {
  try {
    const useConsole = state.consoleAllowed && (when === 'refresh' || project.settings.runConsoleOnStartup);
    const console = useConsole
      ? async (args: readonly string[]) => {
          const result = await runConsole(project.settings, project.root, [...args, '--no-ansi'], { timeoutMs: 60_000 });
          return { stdout: result.stdout, stderr: result.stderr };
        }
      : undefined;
    const stats = await project.rebuildConfig(console);
    if (!stats) return;
    scheduleStatus();
    connection.console.info(`Config reference indexed: ${stats.extensions} extensions (${stats.source}) in ${stats.durationMs} ms — ${project.root}`);
    scheduleValidateAll();
  } catch (err) {
    connection.console.error(`Config reference indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/** Dépréciations de la compilation du conteneur (journal à côté du XML). */
async function indexDeprecations(project: ProjectState): Promise<void> {
  try {
    const parsers = await (parsersReady ?? Promise.reject(new Error('tree-sitter not initialized')));
    const stats = await project.rebuildDeprecations(parsers);
    if (!stats) return;
    if (stats.logFile) {
      connection.console.info(
        `Container deprecations: ${stats.deprecations} (${stats.located} located in the project) in ${stats.durationMs} ms — ${project.root}`,
      );
    }
    scheduleValidateAll();
    scheduleStatus();
  } catch (err) {
    connection.console.error(`Deprecation indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/** Rôles (security.yaml, voters), événements (conteneur, classes *Events) ; .env et assets sont lus à la demande. */
async function indexContexts(project: ProjectState): Promise<void> {
  try {
    const parsers = await (parsersReady ?? Promise.reject(new Error('tree-sitter not initialized')));
    const stats = await project.rebuildContexts(parsers);
    if (!stats) return;
    const builtin = stats.builtinEvents ? ' (event classes from the embedded table, no vendor/)' : '';
    connection.console.info(`Security roles and events indexed: ${stats.roles} roles, ${stats.events} events${builtin} in ${stats.durationMs} ms — ${project.root}`);
    scheduleCodeLensRefresh(); // « qui peut accéder » dépend de security.yaml
  } catch (err) {
    connection.console.error(`Role and event indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/** Filtres, fonctions et tests Twig (cœur, extensions du conteneur, src/), globales et composants UX. */
async function indexTwig(project: ProjectState): Promise<void> {
  try {
    const parsers = await (parsersReady ?? Promise.reject(new Error('tree-sitter not initialized')));
    const stats = await project.rebuildTwig(parsers);
    if (!stats) return;
    const core = stats.builtinCore ? ', Twig core from the embedded table (no vendor/)' : '';
    const components = stats.componentsEnabled ? `, ${stats.components} UX components` : '';
    connection.console.info(
      `Twig indexed: ${stats.filters} filters, ${stats.functions} functions, ${stats.tests} tests${components}${core} in ${stats.durationMs} ms — ${project.root}`,
    );
    scheduleValidateAll(); // diagnostic des filtres, fonctions et tests inconnus
  } catch (err) {
    connection.console.error(`Twig indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/** Entités Doctrine (mapping par attributs) ; réinitialise aussi les types de formulaire. */
async function indexEntities(project: ProjectState): Promise<void> {
  try {
    const parsers = await (parsersReady ?? Promise.reject(new Error('tree-sitter not initialized')));
    const stats = await project.rebuildEntities(parsers);
    if (!stats) return;
    connection.console.info(
      `Doctrine entities indexed: ${stats.entities} entities (${stats.mappingDirs} mapping dir(s)) in ${stats.durationMs} ms — ${project.root}`,
    );
  } catch (err) {
    connection.console.error(`Doctrine entity indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/** Catalogues de traduction (XLIFF, YAML, JSON) de l'application, des bundles et des composants. */
async function indexTranslations(project: ProjectState): Promise<void> {
  try {
    const stats = await project.rebuildTranslations();
    if (!stats) return;
    connection.console.info(
      `Translations indexed: ${stats.keys} keys in ${stats.domains} domains (${stats.files} files, default locale ${stats.defaultLocale}) in ${stats.durationMs} ms — ${project.root}`,
    );
    scheduleValidateAll();
  } catch (err) {
    connection.console.error(`Translation indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/** Index statique des routes, puis debug:router si autorisé. */
async function indexRoutes(project: ProjectState, options: { console: 'startup' | 'always' | 'never' }): Promise<void> {
  try {
    const parsers = await (parsersReady ?? Promise.reject(new Error('tree-sitter not initialized')));
    const stats = await project.rebuildStaticRoutes(parsers);
    if (!stats) return;
    const completeness = stats.complete ? 'complete' : `incomplete, ${stats.unresolved.length} unresolved resource(s)`;
    connection.console.info(`Routes indexed: ${stats.routes} routes (static, ${completeness}) in ${stats.durationMs} ms — ${project.root}`);
    scheduleValidateAll();
    scheduleCodeLensRefresh();
  } catch (err) {
    connection.console.error(`Static route indexing failed for ${project.root}: ${errorMessage(err)}`);
    return;
  }
  if (options.console === 'never') return;
  if (options.console === 'startup' && !project.settings.runConsoleOnStartup) {
    project.console = { state: 'disabled' };
    return;
  }
  if (!state.consoleAllowed) {
    project.console = { state: 'untrusted' };
    connection.console.info('Workspace not trusted: bin/console is not run (static routes only).');
    return;
  }
  await runConsoleRoutes(project);
}

async function runConsoleRoutes(project: ProjectState): Promise<boolean> {
  try {
    const stats = await project.refreshConsoleRoutes();
    project.console = { state: 'ok' };
    connection.console.info(`Routes from debug:router: ${stats.routes} routes in ${stats.durationMs} ms — ${project.root}`);
    scheduleValidateAll();
    scheduleCodeLensRefresh();
    return true;
  } catch (err) {
    project.console = { state: 'failed', message: errorMessage(err).split(/\r?\n/)[0] ?? '' };
    connection.console.warn(`debug:router failed, using static routes only: ${errorMessage(err)}`);
    return false;
  }
}

/** Usages (références inverses) : tous les fichiers sources, puis les documents ouverts par-dessus. */
async function indexUsages(project: ProjectState): Promise<void> {
  try {
    const parsers = await (parsersReady ?? Promise.reject(new Error('tree-sitter not initialized')));
    const stats = await project.rebuildUsages(parsers);
    if (!stats) return;
    for (const document of documents.all()) {
      const doc = trees.get(document);
      if (doc?.path && projectFor(doc.path) === project) project.setDocumentUsages(parsers, doc);
    }
    connection.console.info(`Usages indexed: ${stats.usages} usages in ${stats.files} files in ${stats.durationMs} ms — ${project.root}`);
    scheduleCodeLensRefresh();
  } catch (err) {
    connection.console.error(`Usage indexing failed for ${project.root}: ${errorMessage(err)}`);
  }
}

/** Les CodeLens et les inlay hints dépendent des index : le client les redemande pour les éditeurs visibles. */
function scheduleCodeLensRefresh(): void {
  if (!state.supportsCodeLensRefresh && !state.supportsInlayHintRefresh) return;
  debounce('codelens', 300, () => {
    if (state.supportsCodeLensRefresh) connection.sendRequest(CodeLensRefreshRequest.type).catch(() => undefined);
    if (state.supportsInlayHintRefresh) connection.languages.inlayHint.refresh().catch(() => undefined);
  });
}

/** Projet contenant le fichier (le plus profond en cas d'imbrication). */
function projectFor(file: string | undefined): ProjectState | undefined {
  if (!file) return undefined;
  let best: ProjectState | undefined;
  for (const p of state.projects.values()) {
    if (p.contains(file) && (!best || p.root.length > best.root.length)) best = p;
  }
  return best;
}

function templateContextFor(doc: ParsedDocument): TemplateContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers) return undefined;
  return { parsers: state.parsers, index: project.templates, projectRoot: project.root, vendorAvailable: project.vendorAvailable };
}

function routeContextFor(doc: ParsedDocument): RouteContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers) return undefined;
  const locator = project.locator;
  return {
    parsers: state.parsers,
    routes: project.routes,
    projectRoot: project.root,
    locateController: async (c) => locator?.locate(c),
  };
}

function translationContextFor(doc: ParsedDocument): TranslationContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers) return undefined;
  return { parsers: state.parsers, translations: project.translations, projectRoot: project.root };
}

function doctrineContextFor(doc: ParsedDocument): DoctrineContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers || !project.repositories) return undefined;
  return { parsers: state.parsers, entities: project.entities, repositories: project.repositories, projectRoot: project.root };
}

function formContextFor(doc: ParsedDocument): FormContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers || !project.forms) return undefined;
  return { parsers: state.parsers, forms: project.forms, projectRoot: project.root };
}

function twigContextFor(doc: ParsedDocument): TwigContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers || doc.grammar !== 'twig') return undefined;
  return {
    parsers: state.parsers,
    projectRoot: project.root,
    templates: project.templates,
    usages: project.usages,
    callables: project.callables,
    components: project.components,
    globals: project.twigGlobals,
    readText,
    ...(project.members ? { types: { members: project.members, entities: project.entities, repositories: project.repositories } } : {}),
  };
}

function configContext(project: ProjectState): ConfigKeyContext {
  return { projectRoot: project.root, config: project.config };
}

function withConfig<T>(fn: (ctx: ConfigKeyContext, doc: ParsedDocument, position: Position) => T | null): Provider<T> {
  return (doc, position) => {
    const project = doc.grammar === 'yaml' ? projectFor(doc.path) : undefined;
    return project?.configReady ? fn(configContext(project), doc, position) : null;
  };
}

function symfonyContextFor(doc: ParsedDocument): SymfonyContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers) return undefined;
  return project.symfonyContext(state.parsers);
}

function referenceContext(project: ProjectState, parsers: Parsers): ReferenceContext {
  return {
    parsers,
    usages: project.usages,
    templates: project.templates,
    routes: project.routes,
    translations: project.translations,
    services: project.services,
  };
}

/** Ce qui compte pour les compteurs : type, nom et domaine des usages (pas leurs positions). */
function usageSignature(usages: readonly Usage[]): string {
  return usages.map((u) => [u.kind, u.name, u.domain ?? ''].join(' ')).join('\n');
}

/** Prend en compte le contenu (même non enregistré) d'un document ouvert dans l'index des usages. */
function syncDocumentUsages(project: ProjectState, doc: ParsedDocument): void {
  if (!state.parsers || !project.usagesReady || !doc.path) return;
  const before = usageSignature(project.usages.usagesIn(doc.path));
  if (!project.setDocumentUsages(state.parsers, doc)) return;
  if (usageSignature(project.usages.usagesIn(doc.path)) !== before) scheduleCodeLensRefresh();
}

function serviceContextFor(doc: ParsedDocument): ServiceContext | undefined {
  const project = projectFor(doc.path);
  if (!project || !state.parsers) return undefined;
  const locator = project.locator;
  return {
    parsers: state.parsers,
    services: project.services,
    projectRoot: project.root,
    locateClass: async (c) => locator?.locateClass(c),
  };
}

// ---------------------------------------------------------------------------------------------
// Commande « Symfony: Refresh index »

/** Réponse à `symfony.matchUrl`. */
export interface MatchUrlResult {
  /** Chemin analysé (undefined : saisie refusée). */
  path?: string;
  method?: string;
  matches: Array<{
    project: string;
    name: string;
    path: string;
    methods: string[];
    controller?: string;
    params: Record<string, string>;
    methodAllowed: boolean;
    redirect: boolean;
    /** Ordre de debug:router (celui du matcher de Symfony) ; sinon ordre de l'analyse statique. */
    orderReliable: boolean;
    uri?: string;
    range?: { start: Position; end: Position };
  }>;
}

async function matchUrlCommand(input: unknown): Promise<MatchUrlResult> {
  const url = typeof input === 'string' ? parseUrlInput(input) : undefined;
  if (!url) return { matches: [] };
  const result: MatchUrlResult = { path: url.path, ...(url.method ? { method: url.method } : {}), matches: [] };
  for (const project of state.projects.values()) {
    for (const m of matchUrl(project.routes.all(), url)) {
      const r = m.route;
      const loc = r.controllerLocation ?? (r.controller ? await project.locator?.locate(r.controller) : undefined) ?? r.declaration;
      const position = loc ? { line: loc.line, character: loc.character } : undefined;
      result.matches.push({
        project: project.root,
        name: r.name,
        path: r.path,
        methods: r.methods,
        ...(r.controller ? { controller: r.controller } : {}),
        params: m.params,
        methodAllowed: m.methodAllowed,
        redirect: m.redirect,
        orderReliable: project.routes.hasConsoleData,
        ...(loc && position ? { uri: pathToUri(loc.path), range: { start: position, end: position } } : {}),
      });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Gestionnaire de traductions

function translationTableContext(project: ProjectState): TranslationTableContext {
  return {
    projectRoot: project.root,
    catalogues: project.catalogueFiles,
    translations: project.translations,
    usages: project.usages,
    defaultPath: project.translationDefaultPath,
  };
}

/** Réponse à `symfony.setTranslation` : fichier modifié (le client l'enregistre) ou erreur. */
export interface SetTranslationResult {
  applied: boolean;
  uri?: string;
  created?: boolean;
  error?: string;
}

async function setTranslationCommand(input: unknown): Promise<SetTranslationResult> {
  const request = (input ?? {}) as Partial<TranslationEditRequest> & { project?: unknown };
  const { domain, locale, key, value } = request;
  if (typeof domain !== 'string' || typeof locale !== 'string' || typeof key !== 'string' || typeof value !== 'string') {
    return { applied: false, error: t('Expected arguments: { project, domain, locale, key, value }') };
  }
  const project = [...state.projects.values()].find((p) => p.root === request.project) ?? (state.projects.size === 1 ? [...state.projects.values()][0] : undefined);
  if (!project) return { applied: false, error: t('Unknown Symfony project') };
  if (!project.translationsReady) return { applied: false, error: t('The translation index is still being built') };
  const result = await translationEdit(translationTableContext(project), { domain, locale, key, value }, readText);
  if ('error' in result) return { applied: false, error: result.error };
  const { applied, failureReason } = await connection.workspace.applyEdit({ label: t('Translation {0}/{1}: {2}', domain, locale, key), edit: result.edit });
  return { applied, uri: pathToUri(result.file), created: result.created, ...(failureReason ? { error: failureReason } : {}) };
}

async function diagnoseCommand(): Promise<string> {
  const projects = await Promise.all(
    [...state.projects.values()].map((project) =>
      collectDiagnosis({
        root: project.root,
        detection: project.settings.projectRoot !== '' ? 'setting' : 'auto',
        settings: project.settings,
        frameworkConstraint: project.project.frameworkBundleConstraint,
        services: project.services,
        status: projectStatus(project),
        twigComplete: project.twigComplete,
        trusted: state.consoleAllowed,
      }),
    ),
  );
  return formatDiagnosis({ folders: state.folders.map((f) => uriToPath(f.uri)), projects });
}

connection.onExecuteCommand(async ({ command, arguments: args }) => {
  if (command === STATUS_COMMAND) return formatStatus(currentStatus());
  if (command === DIAGNOSE_COMMAND) return diagnoseCommand();
  if (command === TRANSLATION_TABLE_COMMAND) {
    const tables: TranslationTable[] = [];
    for (const project of state.projects.values()) if (project.translationsReady) tables.push(translationTable(translationTableContext(project)));
    return tables;
  }
  if (command === SET_TRANSLATION_COMMAND) return setTranslationCommand(args?.[0]);
  if (command === MATCH_URL_COMMAND) return matchUrlCommand(args?.[0]);
  if (command === DEPRECATIONS_COMMAND) {
    const items: DeprecationItem[] = [];
    for (const project of state.projects.values()) items.push(...deprecationItems(project.deprecations, project.root));
    return items;
  }
  if (command !== REFRESH_COMMAND) return null;
  const summaries: string[] = [];
  for (const project of state.projects.values()) {
    let warmup = '';
    if (state.consoleAllowed) {
      try {
        await runConsole(project.settings, project.root, ['cache:warmup', '--no-interaction'], { timeoutMs: 300_000 });
      } catch (err) {
        warmup = ` (${t('cache:warmup failed: {0}', errorMessage(err).split('\n')[0]!)})`;
        connection.console.warn(`cache:warmup failed for ${project.root}: ${errorMessage(err)}`);
      }
    }
    await track(project, rebuildTemplates(project));
    await track(project, indexServices(project, 'all'));
    await track(project, indexRoutes(project, { console: state.consoleAllowed ? 'always' : 'never' }));
    await track(project, indexUsages(project));
    await track(project, indexConfig(project, 'refresh'));
    const source = project.hasConsoleRoutes ? 'debug:router' : t('static analysis');
    summaries.push(
      t(
        '{0} routes ({1}), {2} templates, {3} services, {4} translation keys, {5} entities',
        project.routes.size,
        source,
        project.templates.size,
        project.services.serviceCount,
        project.translations.size,
        project.entities.size,
      ) + warmup,
    );
  }
  const message = summaries.length
    ? `${t('Symfony index refreshed: {0}.', summaries.join(' ; '))}${state.consoleAllowed ? '' : ` ${t('Untrusted folder: bin/console was not run.')}`}`
    : t('No Symfony project detected.');
  void connection.window.showInformationMessage(message);
  return message;
});

// ---------------------------------------------------------------------------------------------
// Surveillance des fichiers

const pending = new Map<string, ReturnType<typeof setTimeout>>();

function debounce(key: string, delayMs: number, fn: () => void): void {
  clearTimeout(pending.get(key));
  pending.set(
    key,
    setTimeout(() => {
      pending.delete(key);
      fn();
    }, delayMs),
  );
}

const FILE_CHANGE: Record<FileChangeType, FileChange> = {
  [FileChangeType.Created]: 'created',
  [FileChangeType.Changed]: 'changed',
  [FileChangeType.Deleted]: 'deleted',
};

/** Chemins des documents ouverts : leur contenu dans l'éditeur fait foi pour les usages. */
function openDocumentPaths(): Set<string> {
  const paths = new Set<string>();
  for (const document of documents.all()) {
    try {
      paths.add(uriToPath(document.uri));
    } catch {
      // document non local
    }
  }
  return paths;
}

connection.onDidChangeWatchedFiles(({ changes }) => {
  let indexChanged = false;
  const fileUpdates: Array<Promise<boolean>> = [];
  const usageUpdates: Array<Promise<boolean>> = [];
  const open = openDocumentPaths();
  for (const change of changes) {
    let file: string;
    try {
      file = uriToPath(change.uri);
    } catch {
      continue;
    }
    const project = projectFor(file);
    if (!project) continue;
    const kind = FILE_CHANGE[change.type];

    const templates = project.applyFileChange(file, kind);
    if (templates === 'rebuild') debounce(`templates:${project.root}`, 300, () => void track(project, rebuildTemplates(project)));
    else indexChanged ||= templates;

    const services = project.serviceImpact(file, kind);
    if (services) debounce(`services:${services}:${project.root}`, 500, () => void track(project, indexServices(project, services)));

    const routes = project.routeImpact(file);
    if (routes === 'rebuild') {
      debounce(`routes:${project.root}`, 300, () => void track(project, indexRoutes(project, { console: 'never' })));
    } else if (routes === 'file' && state.parsers) {
      fileUpdates.push(project.updateRouteFile(state.parsers, file, kind).catch(() => false));
    }

    if (file.endsWith('.php')) project.members?.fileChanged(file);
    if (project.entityImpact(file) === 'rebuild') debounce(`entities:${project.root}`, 300, () => void track(project, indexEntities(project)));
    else if (file.endsWith('.php')) project.resetForms();

    const translations = project.translationImpact(file);
    if (translations === 'rebuild') {
      debounce(`translations:${project.root}`, 300, () => void track(project, indexTranslations(project)));
    } else if (translations === 'file') {
      fileUpdates.push(project.updateTranslationFile(file, kind).catch(() => false));
    }

    const twig = project.twigImpact(file);
    if (twig === 'rebuild') {
      debounce(`twig:${project.root}`, 300, () => void track(project, indexTwig(project)));
    } else if (twig === 'file' && state.parsers) {
      fileUpdates.push(project.updateTwigFile(state.parsers, file, kind).catch(() => false));
    }

    if (project.configImpact(file)) debounce(`config:${project.root}`, 500, () => void track(project, indexConfig(project, 'refresh')));
    if (project.deprecationImpact(file)) debounce(`deprecations:${project.root}`, 500, () => void track(project, indexDeprecations(project)));

    const contexts = project.contextImpact(file);
    if (contexts === 'rebuild') {
      debounce(`contexts:${project.root}`, 300, () => void track(project, indexContexts(project)));
    } else if (contexts === 'file' && state.parsers) {
      fileUpdates.push(project.updateContextFile(state.parsers, file, kind).catch(() => false));
    }

    if (state.parsers && project.usagesReady && !open.has(file)) {
      usageUpdates.push(project.updateUsageFile(state.parsers, file, kind).catch(() => false));
    }
  }
  if (usageUpdates.length) {
    void Promise.all(usageUpdates).then((changed) => {
      if (changed.some(Boolean)) {
        scheduleCodeLensRefresh();
        scheduleStatus();
      }
    });
  }
  if (indexChanged) scheduleValidateAll();
  if (fileUpdates.length) {
    void Promise.all(fileUpdates).then((changed) => {
      if (changed.some(Boolean)) {
        scheduleValidateAll();
        scheduleCodeLensRefresh();
        scheduleStatus(); // le gestionnaire de traductions se rafraîchit sur symfony/status
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Fonctionnalités (chaque feature est une fonction pure de features/, composée ici)

type Provider<T> = (doc: ParsedDocument, position: Position) => T | null | Promise<T | null>;

function withTemplates<T>(fn: (ctx: TemplateContext, doc: ParsedDocument, position: Position) => T | null): Provider<T> {
  return (doc, position) => {
    const ctx = templateContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withRoutes<T>(fn: (ctx: RouteContext, doc: ParsedDocument, position: Position) => T | null | Promise<T | null>): Provider<T> {
  return (doc, position) => {
    const ctx = routeContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withTranslations<T>(fn: (ctx: TranslationContext, doc: ParsedDocument, position: Position) => T | null): Provider<T> {
  return (doc, position) => {
    const ctx = translationContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withDoctrine<T>(fn: (ctx: DoctrineContext, doc: ParsedDocument, position: Position) => Promise<T | null>): Provider<T> {
  return (doc, position) => {
    const ctx = doctrineContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withForms<T>(fn: (ctx: FormContext, doc: ParsedDocument, position: Position) => Promise<T | null>): Provider<T> {
  return (doc, position) => {
    const ctx = formContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withServices<T>(fn: (ctx: ServiceContext, doc: ParsedDocument, position: Position) => T | null | Promise<T | null>): Provider<T> {
  return (doc, position) => {
    const ctx = serviceContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withTwig<T>(fn: (ctx: TwigContext, doc: ParsedDocument, position: Position) => Promise<T | null>): Provider<T> {
  return (doc, position) => {
    const ctx = twigContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withSymfony<T>(fn: (ctx: SymfonyContext, doc: ParsedDocument, position: Position) => Promise<T | null>): Provider<T> {
  return (doc, position) => {
    const ctx = symfonyContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

function withStimulus<T>(fn: (ctx: StimulusContext, doc: ParsedDocument, position: Position) => Promise<T | null>): Provider<T> {
  return (doc, position) => {
    const twig = twigContextFor(doc);
    const symfony = twig ? symfonyContextFor(doc) : undefined;
    return twig && symfony ? fn({ ...twig, assets: symfony.assets }, doc, position) : null;
  };
}

// Jalon 10 en tête : `%env(…)%` passe avant les `%paramètres%`, asset('…') et is_granted('…') avant Twig.
const completionProviders: Array<Provider<CompletionItem[]>> = [
  withSymfony(envCompletion),
  withSymfony(roleCompletion),
  withSymfony(eventCompletion),
  withSymfony(assetCompletion),
  withStimulus(stimulusCompletion),
  withConfig(configKeyCompletion),
  withTemplates(templateCompletion),
  withRoutes(routeCompletion),
  withRoutes(routeParameterCompletion),
  withServices(serviceCompletion),
  withTranslations(translationCompletion),
  withDoctrine(doctrineCompletion),
  withForms(formCompletion),
  withTwig(twigCompletion),
];
const definitionProviders: Array<Provider<LocationLink[]>> = [
  withSymfony(envDefinition),
  withSymfony(roleDefinition),
  withSymfony(eventDefinition),
  withSymfony(assetDefinition),
  withStimulus(stimulusDefinition),
  withTemplates(templateDefinition),
  withRoutes(routeDefinition),
  withServices(serviceDefinition),
  withTranslations(translationDefinition),
  withDoctrine(doctrineDefinition),
  withForms(formDefinition),
  withTwig(twigDefinition),
  withConfig(configKeyDefinition),
];
const hoverProviders: Array<Provider<Hover>> = [
  withRoutes(routeHover),
  withServices(serviceHover),
  withTranslations(translationHover),
  withSymfony(roleHover),
  withServices(injectedServiceHover),
  withConfig(configKeyHover),
  withSymfony(envHover),
  withSymfony(eventHover),
  withStimulus(stimulusHover),
  withTwig(componentHover),
  withTwig(twigCallableHover),
  withTwig(twigHover),
];

function parsedDocument(uri: string): ParsedDocument | undefined {
  const document = documents.get(uri);
  return document ? trees.get(document) : undefined;
}

/** Premier fournisseur qui répond (les contextes sont exclusifs : une chaîne est un template OU une route). */
async function firstResult<T>(providers: Array<Provider<T>>, uri: string, position: Position): Promise<T | null> {
  const doc = parsedDocument(uri);
  if (!doc) return null;
  for (const provide of providers) {
    const result = await provide(doc, position);
    if (result) return result;
  }
  return null;
}

connection.onCompletion(({ textDocument, position }) => firstResult(completionProviders, textDocument.uri, position));
connection.onHover(({ textDocument, position }) => firstResult(hoverProviders, textDocument.uri, position));
connection.onDefinition(async ({ textDocument, position }): Promise<Definition | LocationLink[] | null> => {
  const links = await firstResult(definitionProviders, textDocument.uri, position);
  if (!links || state.supportsDefinitionLinks) return links;
  return links.map((l) => ({ uri: l.targetUri, range: l.targetRange }));
});

connection.onImplementation(async ({ textDocument, position }): Promise<Definition | LocationLink[] | null> => {
  const doc = parsedDocument(textDocument.uri);
  const ctx = doc ? serviceContextFor(doc) : undefined;
  const links = doc && ctx ? await injectedImplementation(ctx, doc, position) : null;
  if (!links || state.supportsImplementationLinks) return links;
  return links.map((l) => ({ uri: l.targetUri, range: l.targetRange }));
});

// Références inverses : aussi depuis un fichier non parsé (route XML, catalogue XLIFF).
connection.onReferences(({ textDocument, position, context }): Location[] | null => {
  let file: string;
  try {
    file = uriToPath(textDocument.uri);
  } catch {
    return null;
  }
  const project = projectFor(file);
  if (!project || !state.parsers) return null;
  const doc = parsedDocument(textDocument.uri);
  if (doc) syncDocumentUsages(project, doc);
  const target = { path: file, ...(doc ? { doc } : {}) };
  return symfonyReferences(referenceContext(project, state.parsers), target, position, context.includeDeclaration);
});

// Inlay hints : traduction après une clé, chemin après un nom de route (réglages symfony.inlayHints.*).
connection.languages.inlayHint.on(({ textDocument, range }) => {
  const doc = parsedDocument(textDocument.uri);
  const project = doc ? projectFor(doc.path) : undefined;
  if (!doc || !project || !state.parsers) return null;
  return symfonyInlayHints({ parsers: state.parsers, translations: project.translations, routes: project.routes }, doc, range, project.settings.inlayHints);
});

// Symboles du workspace (Ctrl+T) : routes, templates, services, paramètres, clés, composants, événements.
connection.onWorkspaceSymbol(({ query }) =>
  workspaceSymbols(
    [...state.projects.values()].map((p) => ({
      projectRoot: p.root,
      routes: p.routes,
      templates: p.templates,
      services: p.services,
      translations: p.translations,
      components: p.components,
      events: p.events,
    })),
    query,
  ),
);

/** Fichier, projet et document d'une requête sur un symbole Symfony (aussi un fichier non parsé). */
function symbolRequest(uri: string): { project: ProjectState; target: ReferenceTarget } | undefined {
  let file: string;
  try {
    file = uriToPath(uri);
  } catch {
    return undefined;
  }
  const project = projectFor(file);
  if (!project || !state.parsers) return undefined;
  const doc = parsedDocument(uri);
  if (doc) syncDocumentUsages(project, doc);
  return { project, target: { path: file, ...(doc ? { doc } : {}) } };
}

function renameContext(project: ProjectState, parsers: Parsers): RenameContext {
  return { ...referenceContext(project, parsers), projectRoot: project.root, readText };
}

// Renommer (F2) : route, clé de traduction, service, paramètre. Un refus est renvoyé en erreur
// (message affiché par le client).
connection.onPrepareRename(async ({ textDocument, position }): Promise<{ range: Range; placeholder: string } | null> => {
  const request = symbolRequest(textDocument.uri);
  if (!request || !state.parsers) return null;
  const result = await prepareSymfonyRename(renameContext(request.project, state.parsers), request.target, position);
  if (result && 'error' in result) throw new ResponseError(-32803, result.error);
  return result;
});

connection.onRenameRequest(async ({ textDocument, position, newName }): Promise<WorkspaceEdit | null> => {
  const request = symbolRequest(textDocument.uri);
  if (!request || !state.parsers) return null;
  const result = await symfonyRename(renameContext(request.project, state.parsers), request.target, position, newName);
  if (!result) return null;
  if ('error' in result) throw new ResponseError(-32803, result.error);
  if (result.skipped > 0) {
    const n = result.skipped;
    void connection.window.showInformationMessage(
      n === 1
        ? t('1 usage with an unknown (variable) domain was not renamed: check it by hand.')
        : t('{0} usages with an unknown (variable) domain were not renamed: check them by hand.', n),
    );
  }
  return result.edit;
});

/** Texte d'un fichier : celui de l'éditeur s'il est ouvert, sinon celui du disque. */
async function readText(file: string): Promise<string> {
  for (const document of documents.all()) {
    try {
      if (uriToPath(document.uri) === file) return document.getText();
    } catch {
      // document non local
    }
  }
  return readFile(file, 'utf8');
}

/** Valeur d'une donnée de diagnostic (renvoyée telle quelle par le client). */
function dataField(data: unknown, name: string): string | undefined {
  const value = typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[name] : undefined;
  return typeof value === 'string' ? value : undefined;
}

connection.onCodeAction(async ({ textDocument, context }): Promise<CodeAction[]> => {
  let file: string;
  try {
    file = uriToPath(textDocument.uri);
  } catch {
    return [];
  }
  const project = projectFor(file);
  if (!project) return [];
  const actions: CodeAction[] = [];
  for (const diagnostic of context.diagnostics) {
    if (diagnostic.source !== 'symfony') continue;
    if (diagnostic.code === 'template-not-found' && state.supportsCreateFile) {
      const name = dataField(diagnostic.data, 'template');
      const action = name ? createTemplateAction({ templates: project.templates, projectRoot: project.root }, name, diagnostic) : undefined;
      if (action) actions.push(action);
    } else if (diagnostic.code === 'translation-missing') {
      const key = dataField(diagnostic.data, 'key');
      const domain = dataField(diagnostic.data, 'domain');
      if (key === undefined || domain === undefined) continue;
      const ctx = { translations: project.translations, projectRoot: project.root, defaultPath: project.translationDefaultPath };
      const found = await addTranslationActions(ctx, key, domain, diagnostic, readText);
      // Création de fichier : seulement si le client la gère.
      actions.push(...found.filter((a) => state.supportsCreateFile || !a.edit?.documentChanges));
    }
  }
  return actions;
});

connection.onCodeLens(({ textDocument }): CodeLens[] => {
  const doc = parsedDocument(textDocument.uri);
  const project = projectFor(doc?.path);
  if (!doc?.path || !project || !state.parsers || !project.settings.codeLens || project.isVendorFile(doc.path)) return [];
  syncDocumentUsages(project, doc);
  const lenses = symfonyCodeLenses(referenceContext(project, state.parsers), doc);
  // « Qui peut accéder à cette page ? », sous les routes de chaque action.
  if (project.contextsReady && project.settings.accessCodeLens) lenses.push(...securityCodeLenses({ routes: project.routes, security: project.security }, doc));
  return lenses;
});

// ---------------------------------------------------------------------------------------------
// Diagnostics (calculés après une courte pause de frappe)

function validate(uri: string): void {
  const doc = parsedDocument(uri);
  if (!doc?.path) return;
  const project = projectFor(doc.path);
  if (!project || project.isVendorFile(doc.path)) {
    // Hors projet (ex. symfony.projectRoot modifié) : on efface d'éventuels diagnostics anciens.
    void connection.sendDiagnostics({ uri, version: doc.version, diagnostics: [] });
    return;
  }
  syncDocumentUsages(project, doc);
  // Index pas encore construit : pas de diagnostic de cette famille plutôt que des faux positifs.
  if (!project.templatesReady && !project.routesReady && !project.translationsReady) return;
  const enabled = project.settings.diagnostics;
  const diagnostics: Diagnostic[] = [];
  const templateCtx = project.templatesReady && enabled.templates ? templateContextFor(doc) : undefined;
  const routeCtx = project.routesReady && enabled.routes ? routeContextFor(doc) : undefined;
  const translationCtx = project.translationsReady && enabled.translations ? translationContextFor(doc) : undefined;
  const serviceCtx = project.servicesReady && enabled.services ? serviceContextFor(doc) : undefined;
  if (templateCtx) diagnostics.push(...templateDiagnostics(templateCtx, doc));
  if (routeCtx) diagnostics.push(...routeDiagnostics(routeCtx, doc), ...routeParameterDiagnostics(routeCtx, doc));
  if (translationCtx) diagnostics.push(...translationDiagnostics(translationCtx, doc));
  if (serviceCtx) diagnostics.push(...serviceDiagnostics(serviceCtx, doc));
  if (project.deprecationsReady && enabled.deprecations) diagnostics.push(...deprecationDiagnostics(project.deprecations, doc.path));
  if (project.configReady && enabled.config && doc.grammar === 'yaml') diagnostics.push(...configDiagnostics(configContext(project), doc));
  if (project.twigComplete && enabled.twig && doc.grammar === 'twig') diagnostics.push(...twigCallableDiagnostics({ callables: project.callables, complete: true }, doc));

  const doctrineCtx = doc.grammar === 'php' && project.entitiesReady && enabled.doctrine ? doctrineContextFor(doc) : undefined;
  if (!doctrineCtx || doctrineCtx.entities.size === 0) {
    void connection.sendDiagnostics({ uri, version: doc.version, diagnostics });
    return;
  }
  void (async () => {
    // Analyse asynchrone (lecture des repositories) : sur un arbre à part, celui du cache pouvant
    // être libéré par une nouvelle version du document pendant l'attente.
    const own: ParsedDocument = { ...doc, tree: doctrineCtx.parsers.parse('php', doc.text) };
    try {
      diagnostics.push(...(await doctrineDiagnostics(doctrineCtx, own)));
    } catch (err) {
      connection.console.error(`Doctrine diagnostics failed for ${uri}: ${errorMessage(err)}`);
    } finally {
      own.tree.delete();
    }
    // Une version plus récente sera validée à son tour.
    if (documents.get(uri)?.version === doc.version) void connection.sendDiagnostics({ uri, version: doc.version, diagnostics });
  })();
}

function scheduleValidate(uri: string, delayMs = 200): void {
  debounce(`validate:${uri}`, delayMs, () => {
    try {
      validate(uri);
    } catch (err) {
      connection.console.error(`Validation failed for ${uri}: ${errorMessage(err)}`);
    }
  });
}

function scheduleValidateAll(): void {
  for (const document of documents.all()) scheduleValidate(document.uri, 50);
}

documents.onDidOpen(({ document }) => scheduleValidate(document.uri, 0));
documents.onDidChangeContent(({ document }) => scheduleValidate(document.uri));
documents.onDidClose(({ document }) => {
  clearTimeout(pending.get(`validate:${document.uri}`));
  pending.delete(`validate:${document.uri}`);
  trees.delete(document.uri);
  // Modifications abandonnées : le fichier sur le disque fait de nouveau foi pour les usages.
  try {
    const file = uriToPath(document.uri);
    const project = projectFor(file);
    if (project?.usagesReady && state.parsers) {
      void project.updateUsageFile(state.parsers, file, 'changed').then((changed) => {
        if (changed) scheduleCodeLensRefresh();
      });
    }
  } catch {
    // document non local
  }
  void connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
});

// ---------------------------------------------------------------------------------------------

// Une erreur inattendue ne doit jamais faire tomber le serveur.
process.on('unhandledRejection', (reason) => {
  connection.console.error(`Unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
});

documents.listen(connection);
connection.listen();
