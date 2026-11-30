#!/usr/bin/env node
// Point d'entrée du serveur LSP Symfony. Aucune dépendance à l'API VS Code :
// lancé en stdio (`node dist/server.js --stdio`) par n'importe quel client LSP.

import {
  DidChangeConfigurationNotification,
  type InitializeParams,
  type InitializeResult,
  ProposedFeatures,
  TextDocumentSyncKind,
  TextDocuments,
  type WorkspaceFolder,
  createConnection,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parsers, bundledWasmPaths } from './parsing/parsers';
import { type SymfonyProject, detectSymfonyProject } from './project/detect';
import { DEFAULT_SETTINGS, type SymfonySettings, normalizeSettings } from './project/settings';
import { pathToUri, uriToPath } from './project/uri';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

interface ProjectState {
  project: SymfonyProject;
  settings: SymfonySettings;
}

const state = {
  folders: [] as WorkspaceFolder[],
  supportsConfiguration: false,
  supportsConfigurationRegistration: false,
  projects: new Map<string, ProjectState>(),
  parsers: undefined as Parsers | undefined,
};

connection.onInitialize((params: InitializeParams): InitializeResult => {
  const workspaceCaps = params.capabilities.workspace;
  state.supportsConfiguration = workspaceCaps?.configuration === true;
  state.supportsConfigurationRegistration = workspaceCaps?.didChangeConfiguration?.dynamicRegistration === true;
  state.folders = params.workspaceFolders ?? (params.rootUri ? [{ uri: params.rootUri, name: 'root' }] : []);
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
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
  // Ne pas attendre : le serveur répond immédiatement avec l'état courant.
  void bootstrap();
});

connection.onDidChangeConfiguration(() => {
  void reloadSettings();
});

async function readSettings(root: string): Promise<SymfonySettings> {
  if (!state.supportsConfiguration) return { ...DEFAULT_SETTINGS };
  const raw: unknown = await connection.workspace.getConfiguration({ scopeUri: pathToUri(root), section: 'symfony' });
  return normalizeSettings(raw);
}

async function reloadSettings(): Promise<void> {
  for (const entry of state.projects.values()) {
    try {
      entry.settings = await readSettings(entry.project.root);
    } catch (err) {
      connection.console.error(`Failed to read settings for ${entry.project.root}: ${String(err)}`);
    }
  }
}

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
    const settings = await readSettings(root);
    state.projects.set(root, { project, settings });
    connection.console.info(
      `Symfony project detected: ${root} (symfony/framework-bundle ${project.frameworkBundleConstraint}, executor: ${settings.executor})`,
    );
  }
}

async function loadParsers(): Promise<void> {
  const started = Date.now();
  state.parsers = await Parsers.load(bundledWasmPaths(__dirname));
  connection.console.info(`tree-sitter ready (${state.parsers.languages().join(', ')}) in ${Date.now() - started} ms`);
}

async function bootstrap(): Promise<void> {
  const results = await Promise.allSettled([detectProjects(), loadParsers()]);
  for (const r of results) {
    if (r.status === 'rejected') {
      connection.console.error(r.reason instanceof Error ? r.reason.message : String(r.reason));
    }
  }
}

// Une erreur inattendue ne doit jamais faire tomber le serveur.
process.on('unhandledRejection', (reason) => {
  connection.console.error(`Unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
});

documents.listen(connection);
connection.listen();
