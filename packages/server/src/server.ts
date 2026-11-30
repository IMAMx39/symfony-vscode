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

import {
  type CompletionItem,
  type Definition,
  type Diagnostic,
  DidChangeConfigurationNotification,
  DidChangeWatchedFilesNotification,
  FileChangeType,
  type Hover,
  type InitializeParams,
  type InitializeResult,
  type LocationLink,
  type Position,
  ProposedFeatures,
  TextDocumentSyncKind,
  TextDocuments,
  type WorkspaceFolder,
  createConnection,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { runConsole } from './console/executor';
import { doctrineCompletion } from './features/doctrineCompletion';
import { doctrineDefinition } from './features/doctrineDefinition';
import type { DoctrineContext } from './features/doctrineReferences';
import { formCompletion } from './features/formCompletion';
import { formDefinition } from './features/formDefinition';
import type { FormContext } from './features/formReferences';
import { routeCompletion } from './features/routeCompletion';
import { routeDefinition } from './features/routeDefinition';
import { routeDiagnostics } from './features/routeDiagnostics';
import { routeHover } from './features/routeHover';
import type { RouteContext } from './features/routeReferences';
import { SERVICE_TRIGGER_CHARACTERS, serviceCompletion } from './features/serviceCompletion';
import { serviceDefinition } from './features/serviceDefinition';
import { serviceHover } from './features/serviceHover';
import type { ServiceContext } from './features/serviceReferences';
import { TEMPLATE_TRIGGER_CHARACTERS, templateCompletion } from './features/templateCompletion';
import { templateDefinition } from './features/templateDefinition';
import { templateDiagnostics } from './features/templateDiagnostics';
import type { TemplateContext } from './features/templateReferences';
import { translationCompletion } from './features/translationCompletion';
import { translationDefinition } from './features/translationDefinition';
import { translationDiagnostics } from './features/translationDiagnostics';
import { translationHover } from './features/translationHover';
import type { TranslationContext } from './features/translationReferences';
import { DocumentTrees, type ParsedDocument } from './parsing/documents';
import { Parsers, bundledAssets } from './parsing/parsers';
import { detectSymfonyProject } from './project/detect';
import { type FileChange, ProjectState, WATCHED_GLOBS } from './project/projectState';
import { DEFAULT_SETTINGS, type SymfonySettings, normalizeSettings } from './project/settings';
import { pathToUri, uriToPath } from './project/uri';

export const REFRESH_COMMAND = 'symfony.refreshIndex';
const TRUST_NOTIFICATION = 'symfony/workspaceTrusted';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

const state = {
  folders: [] as WorkspaceFolder[],
  supportsConfiguration: false,
  supportsConfigurationRegistration: false,
  supportsWatchedFilesRegistration: false,
  supportsDefinitionLinks: false,
  /** Le client a approuvé le dossier : bin/console peut être exécuté. */
  consoleAllowed: false,
  projects: new Map<string, ProjectState>(),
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
  const caps = params.capabilities;
  state.supportsConfiguration = caps.workspace?.configuration === true;
  state.supportsConfigurationRegistration = caps.workspace?.didChangeConfiguration?.dynamicRegistration === true;
  state.supportsWatchedFilesRegistration = caps.workspace?.didChangeWatchedFiles?.dynamicRegistration === true;
  state.supportsDefinitionLinks = caps.textDocument?.definition?.linkSupport === true;
  const options = params.initializationOptions as { workspaceTrusted?: unknown } | undefined;
  state.consoleAllowed = options?.workspaceTrusted === true;
  state.folders = params.workspaceFolders ?? (params.rootUri ? [{ uri: params.rootUri, name: 'root' }] : []);
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      // `.` : champs DQL (`p.|`) du QueryBuilder Doctrine.
      completionProvider: { triggerCharacters: [...new Set([...TEMPLATE_TRIGGER_CHARACTERS, ...SERVICE_TRIGGER_CHARACTERS, '.'])] },
      definitionProvider: true,
      hoverProvider: true,
      executeCommandProvider: { commands: [REFRESH_COMMAND] },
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
    if (project.settings.runConsoleOnStartup && project.routesReady) void runConsoleRoutes(project);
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
    for (const project of state.projects.values()) {
      try {
        project.settings = await readSettings(project.root);
      } catch (err) {
        connection.console.error(`Failed to read settings for ${project.root}: ${String(err)}`);
      }
    }
  })();
});

async function detectProjects(): Promise<void> {
  for (const folder of state.folders) {
    let root: string;
    try {
      root = uriToPath(folder.uri);
    } catch {
      continue; // dossier distant / virtuel : hors périmètre
    }
    const project = await detectSymfonyProject(root);
    if (!project) {
      connection.console.info(`No Symfony project detected in ${root}`);
      continue;
    }
    const projectState = new ProjectState(project, await readSettings(root));
    state.projects.set(root, projectState);
    connection.console.info(
      `Symfony project detected: ${root} (symfony/framework-bundle ${project.frameworkBundleConstraint}, executor: ${projectState.settings.executor})`,
    );
    void rebuildTemplates(projectState);
    void indexServices(projectState, 'all');
    void indexRoutes(projectState, { console: 'startup' });
  }
}

async function rebuildTemplates(project: ProjectState): Promise<void> {
  try {
    const stats = await project.rebuildTemplates();
    if (!stats) return; // supplantée par une reconstruction plus récente
    connection.console.info(
      `Templates indexed: ${stats.templates} templates (${stats.roots} roots) in ${stats.durationMs} ms — ${project.root}`,
    );
    scheduleValidateAll();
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
  } catch (err) {
    connection.console.error(`Static route indexing failed for ${project.root}: ${errorMessage(err)}`);
    return;
  }
  if (options.console === 'never') return;
  if (options.console === 'startup' && !project.settings.runConsoleOnStartup) return;
  if (!state.consoleAllowed) {
    connection.console.info('Workspace not trusted: bin/console is not run (static routes only).');
    return;
  }
  await runConsoleRoutes(project);
}

async function runConsoleRoutes(project: ProjectState): Promise<boolean> {
  try {
    const stats = await project.refreshConsoleRoutes();
    connection.console.info(`Routes from debug:router: ${stats.routes} routes in ${stats.durationMs} ms — ${project.root}`);
    scheduleValidateAll();
    return true;
  } catch (err) {
    connection.console.warn(`debug:router failed, using static routes only: ${errorMessage(err)}`);
    return false;
  }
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

connection.onExecuteCommand(async ({ command }) => {
  if (command !== REFRESH_COMMAND) return null;
  const summaries: string[] = [];
  for (const project of state.projects.values()) {
    let warmup = '';
    if (state.consoleAllowed) {
      try {
        await runConsole(project.settings, project.root, ['cache:warmup', '--no-interaction'], { timeoutMs: 300_000 });
      } catch (err) {
        warmup = ` (cache:warmup a échoué : ${errorMessage(err).split('\n')[0]})`;
        connection.console.warn(`cache:warmup failed for ${project.root}: ${errorMessage(err)}`);
      }
    }
    await rebuildTemplates(project);
    await indexServices(project, 'all');
    await indexRoutes(project, { console: state.consoleAllowed ? 'always' : 'never' });
    const source = project.hasConsoleRoutes ? 'debug:router' : 'analyse statique';
    summaries.push(
      `${project.routes.size} routes (${source}), ${project.templates.size} templates, ${project.services.serviceCount} services, ` +
        `${project.translations.size} clés de traduction, ${project.entities.size} entités${warmup}`,
    );
  }
  const message = summaries.length
    ? `Index Symfony rafraîchi : ${summaries.join(' ; ')}.${state.consoleAllowed ? '' : ' Dossier non approuvé : bin/console non exécuté.'}`
    : 'Aucun projet Symfony détecté.';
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

connection.onDidChangeWatchedFiles(({ changes }) => {
  let indexChanged = false;
  const fileUpdates: Array<Promise<boolean>> = [];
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
    if (templates === 'rebuild') debounce(`templates:${project.root}`, 300, () => void rebuildTemplates(project));
    else indexChanged ||= templates;

    const services = project.serviceImpact(file, kind);
    if (services) debounce(`services:${services}:${project.root}`, 500, () => void indexServices(project, services));

    const routes = project.routeImpact(file);
    if (routes === 'rebuild') {
      debounce(`routes:${project.root}`, 300, () => void indexRoutes(project, { console: 'never' }));
    } else if (routes === 'file' && state.parsers) {
      fileUpdates.push(project.updateRouteFile(state.parsers, file, kind).catch(() => false));
    }

    if (project.entityImpact(file) === 'rebuild') debounce(`entities:${project.root}`, 300, () => void indexEntities(project));
    else if (file.endsWith('.php')) project.resetForms();

    const translations = project.translationImpact(file);
    if (translations === 'rebuild') {
      debounce(`translations:${project.root}`, 300, () => void indexTranslations(project));
    } else if (translations === 'file') {
      fileUpdates.push(project.updateTranslationFile(file, kind).catch(() => false));
    }
  }
  if (indexChanged) scheduleValidateAll();
  if (fileUpdates.length) {
    void Promise.all(fileUpdates).then((changed) => {
      if (changed.some(Boolean)) scheduleValidateAll();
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

const completionProviders: Array<Provider<CompletionItem[]>> = [
  withTemplates(templateCompletion),
  withRoutes(routeCompletion),
  withServices(serviceCompletion),
  withTranslations(translationCompletion),
  withDoctrine(doctrineCompletion),
  withForms(formCompletion),
];
const definitionProviders: Array<Provider<LocationLink[]>> = [
  withTemplates(templateDefinition),
  withRoutes(routeDefinition),
  withServices(serviceDefinition),
  withTranslations(translationDefinition),
  withDoctrine(doctrineDefinition),
  withForms(formDefinition),
];
const hoverProviders: Array<Provider<Hover>> = [withRoutes(routeHover), withServices(serviceHover), withTranslations(translationHover)];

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

// ---------------------------------------------------------------------------------------------
// Diagnostics (calculés après une courte pause de frappe)

function validate(uri: string): void {
  const doc = parsedDocument(uri);
  if (!doc?.path) return;
  const project = projectFor(doc.path);
  if (!project || project.isVendorFile(doc.path)) return;
  // Index pas encore construit : pas de diagnostic de cette famille plutôt que des faux positifs.
  if (!project.templatesReady && !project.routesReady && !project.translationsReady) return;
  const diagnostics: Diagnostic[] = [];
  const templateCtx = project.templatesReady ? templateContextFor(doc) : undefined;
  const routeCtx = project.routesReady ? routeContextFor(doc) : undefined;
  const translationCtx = project.translationsReady ? translationContextFor(doc) : undefined;
  if (templateCtx) diagnostics.push(...templateDiagnostics(templateCtx, doc));
  if (routeCtx) diagnostics.push(...routeDiagnostics(routeCtx, doc));
  if (translationCtx) diagnostics.push(...translationDiagnostics(translationCtx, doc));
  void connection.sendDiagnostics({ uri, version: doc.version, diagnostics });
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
  void connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
});

// ---------------------------------------------------------------------------------------------

// Une erreur inattendue ne doit jamais faire tomber le serveur.
process.on('unhandledRejection', (reason) => {
  connection.console.error(`Unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
});

documents.listen(connection);
connection.listen();
