#!/usr/bin/env node
// Point d'entrée du serveur LSP Symfony. Aucune dépendance à l'API VS Code :
// lancé en stdio (`node dist/server.js --stdio`) par n'importe quel client LSP.
//
// Règle : le serveur ne bloque jamais. L'indexation tourne en tâche de fond et les requêtes
// répondent avec l'état courant des index.

import {
  type CompletionItem,
  type Definition,
  DidChangeConfigurationNotification,
  DidChangeWatchedFilesNotification,
  FileChangeType,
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
import { TEMPLATE_TRIGGER_CHARACTERS, templateCompletion } from './features/templateCompletion';
import { templateDefinition } from './features/templateDefinition';
import { templateDiagnostics } from './features/templateDiagnostics';
import type { TemplateContext } from './features/templateReferences';
import { DocumentTrees, type ParsedDocument } from './parsing/documents';
import { Parsers, bundledAssets } from './parsing/parsers';
import { detectSymfonyProject } from './project/detect';
import { type FileChange, ProjectState, WATCHED_GLOBS } from './project/projectState';
import { DEFAULT_SETTINGS, type SymfonySettings, normalizeSettings } from './project/settings';
import { pathToUri, uriToPath } from './project/uri';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

const state = {
  folders: [] as WorkspaceFolder[],
  supportsConfiguration: false,
  supportsConfigurationRegistration: false,
  supportsWatchedFilesRegistration: false,
  supportsDefinitionLinks: false,
  projects: new Map<string, ProjectState>(),
  parsers: undefined as Parsers | undefined,
};

const trees = new DocumentTrees(() => state.parsers);

// ---------------------------------------------------------------------------------------------
// Cycle de vie

connection.onInitialize((params: InitializeParams): InitializeResult => {
  const caps = params.capabilities;
  state.supportsConfiguration = caps.workspace?.configuration === true;
  state.supportsConfigurationRegistration = caps.workspace?.didChangeConfiguration?.dynamicRegistration === true;
  state.supportsWatchedFilesRegistration = caps.workspace?.didChangeWatchedFiles?.dynamicRegistration === true;
  state.supportsDefinitionLinks = caps.textDocument?.definition?.linkSupport === true;
  state.folders = params.workspaceFolders ?? (params.rootUri ? [{ uri: params.rootUri, name: 'root' }] : []);
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { triggerCharacters: TEMPLATE_TRIGGER_CHARACTERS },
      definitionProvider: true,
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
  void bootstrap();
});

async function bootstrap(): Promise<void> {
  const results = await Promise.allSettled([detectProjects(), loadParsers()]);
  for (const r of results) {
    if (r.status === 'rejected') connection.console.error(r.reason instanceof Error ? r.reason.message : String(r.reason));
  }
}

async function loadParsers(): Promise<void> {
  const started = Date.now();
  state.parsers = await Parsers.load(bundledAssets(__dirname));
  connection.console.info(`tree-sitter ready (${state.parsers.languages().join(', ')}) in ${Date.now() - started} ms`);
  scheduleValidateAll();
}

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
    connection.console.error(`Template indexing failed for ${project.root}: ${String(err)}`);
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
  return {
    parsers: state.parsers,
    index: project.templates,
    projectRoot: project.root,
    vendorAvailable: project.vendorAvailable,
  };
}

// ---------------------------------------------------------------------------------------------
// Surveillance des fichiers

const pendingRebuilds = new Map<ProjectState, ReturnType<typeof setTimeout>>();

function scheduleRebuild(project: ProjectState): void {
  clearTimeout(pendingRebuilds.get(project));
  pendingRebuilds.set(
    project,
    setTimeout(() => {
      pendingRebuilds.delete(project);
      void rebuildTemplates(project);
    }, 300),
  );
}

const FILE_CHANGE: Record<FileChangeType, FileChange> = {
  [FileChangeType.Created]: 'created',
  [FileChangeType.Changed]: 'changed',
  [FileChangeType.Deleted]: 'deleted',
};

connection.onDidChangeWatchedFiles(({ changes }) => {
  let indexChanged = false;
  for (const change of changes) {
    let file: string;
    try {
      file = uriToPath(change.uri);
    } catch {
      continue;
    }
    const project = projectFor(file);
    if (!project) continue;
    const result = project.applyFileChange(file, FILE_CHANGE[change.type]);
    if (result === 'rebuild') scheduleRebuild(project);
    else indexChanged ||= result;
  }
  if (indexChanged) scheduleValidateAll();
});

// ---------------------------------------------------------------------------------------------
// Fonctionnalités (chaque feature est une fonction pure de features/, composée ici)

type CompletionProvider = (doc: ParsedDocument, position: Position) => CompletionItem[] | null;
type DefinitionProvider = (doc: ParsedDocument, position: Position) => LocationLink[] | null;

function withTemplates<T>(fn: (ctx: TemplateContext, doc: ParsedDocument, position: Position) => T | null) {
  return (doc: ParsedDocument, position: Position): T | null => {
    const ctx = templateContextFor(doc);
    return ctx ? fn(ctx, doc, position) : null;
  };
}

const completionProviders: CompletionProvider[] = [withTemplates(templateCompletion)];
const definitionProviders: DefinitionProvider[] = [withTemplates(templateDefinition)];

function parsedDocument(uri: string): ParsedDocument | undefined {
  const document = documents.get(uri);
  return document ? trees.get(document) : undefined;
}

connection.onCompletion(({ textDocument, position }) => {
  const doc = parsedDocument(textDocument.uri);
  if (!doc) return null;
  for (const provide of completionProviders) {
    const items = provide(doc, position);
    if (items) return items;
  }
  return null;
});

connection.onDefinition(({ textDocument, position }): Definition | LocationLink[] | null => {
  const doc = parsedDocument(textDocument.uri);
  if (!doc) return null;
  for (const provide of definitionProviders) {
    const links = provide(doc, position);
    if (!links) continue;
    return state.supportsDefinitionLinks ? links : links.map((l) => ({ uri: l.targetUri, range: l.targetRange }));
  }
  return null;
});

// ---------------------------------------------------------------------------------------------
// Diagnostics (calculés après une courte pause de frappe)

const pendingValidations = new Map<string, ReturnType<typeof setTimeout>>();

function validate(uri: string): void {
  const doc = parsedDocument(uri);
  if (!doc) return;
  const project = projectFor(doc.path);
  // Index pas encore construit : on ne publie rien plutôt que des faux positifs.
  if (!project?.templatesReady || !doc.path || project.isVendorFile(doc.path)) return;
  const ctx = templateContextFor(doc);
  if (!ctx) return;
  void connection.sendDiagnostics({ uri, version: doc.version, diagnostics: templateDiagnostics(ctx, doc) });
}

function scheduleValidate(uri: string, delayMs = 200): void {
  clearTimeout(pendingValidations.get(uri));
  pendingValidations.set(
    uri,
    setTimeout(() => {
      pendingValidations.delete(uri);
      try {
        validate(uri);
      } catch (err) {
        connection.console.error(`Validation failed for ${uri}: ${String(err)}`);
      }
    }, delayMs),
  );
}

function scheduleValidateAll(): void {
  for (const document of documents.all()) scheduleValidate(document.uri, 50);
}

documents.onDidOpen(({ document }) => scheduleValidate(document.uri, 0));
documents.onDidChangeContent(({ document }) => scheduleValidate(document.uri));
documents.onDidClose(({ document }) => {
  clearTimeout(pendingValidations.get(document.uri));
  pendingValidations.delete(document.uri);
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
