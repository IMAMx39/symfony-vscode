// Client VS Code : il lance le serveur LSP, lui transmet la configuration et affiche l'état des
// index (barre d'état, commande « Symfony: Show index status »).
import * as vscode from 'vscode';
import {
  LanguageClient,
  type LanguageClientOptions,
  type ServerOptions,
  type Location,
  type Position,
  TransportKind,
} from 'vscode-languageclient/node';

/** Notification `symfony/status` du serveur (voir packages/server/src/project/status.ts). */
interface StatusNotification {
  indexing: boolean;
  heapMb: number;
  projects: Array<{
    root: string;
    indexing: boolean;
    templates: number;
    routes: number;
    routeSource: 'debug:router' | 'static';
    services: number;
    translations: number;
    entities: number;
    console: { state: string; message?: string };
  }>;
}

let client: LanguageClient | undefined;

function updateStatusBar(item: vscode.StatusBarItem, status: StatusNotification): void {
  if (status.projects.length === 0) {
    item.hide();
    return;
  }
  const consoleFailed = status.projects.some((p) => p.console.state === 'failed');
  const icon = status.indexing ? '$(sync~spin)' : consoleFailed ? '$(warning)' : '$(check)';
  item.text = `${icon} Symfony`;
  const lines = status.projects.map((p) => {
    const source = p.routeSource === 'debug:router' ? 'debug:router' : 'statique';
    const consoleText = p.console.state === 'failed' ? `\n$(warning) bin/console : ${p.console.message ?? 'échec'}` : '';
    return `**${p.root}**${p.indexing ? ' (indexation…)' : ''}\n\n${p.routes} routes (${source}) · ${p.templates} templates · ${p.services} services · ${p.translations} traductions · ${p.entities} entités${consoleText}`;
  });
  item.tooltip = new vscode.MarkdownString(`${lines.join('\n\n---\n\n')}\n\n*Cliquer pour le détail*`, true);
  item.show();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const serverModule = context.asAbsolutePath('dist/server/server.js');
  const outputChannel = vscode.window.createOutputChannel('Symfony', { log: true });

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.stdio },
    debug: {
      module: serverModule,
      transport: TransportKind.stdio,
      options: { execArgv: ['--nolazy', '--inspect=6009'] },
    },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'php' },
      { scheme: 'file', language: 'twig' },
      { scheme: 'file', pattern: '**/*.twig' },
      { scheme: 'file', language: 'yaml' },
      { scheme: 'file', language: 'xml' },
    ],
    // La configuration est tirée par le serveur (workspace/configuration) ; il s'abonne
    // lui-même aux changements via un enregistrement dynamique.
    outputChannel,
    // bin/console exécute le code PHP du projet : seulement dans un dossier approuvé.
    initializationOptions: { workspaceTrusted: vscode.workspace.isTrusted },
  };

  const statusBar = vscode.window.createStatusBarItem('symfony.status', vscode.StatusBarAlignment.Left, 0);
  statusBar.name = 'Symfony';
  statusBar.command = 'symfony.showStatus';
  context.subscriptions.push(statusBar);

  client = new LanguageClient('symfony', 'Symfony', serverOptions, clientOptions);
  // Les commandes symfony.refreshIndex et symfony.status sont enregistrées par le client LSP
  // (executeCommandProvider du serveur).
  client.onNotification('symfony/status', (status: StatusNotification) => updateStatusBar(statusBar, status));
  await client.start();

  context.subscriptions.push(
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void client?.sendNotification('symfony/workspaceTrusted');
    }),
    // Clic sur un CodeLens du serveur : arguments LSP (uri, position, emplacements) convertis pour
    // la vue « références » native de VS Code.
    vscode.commands.registerCommand('symfony.showReferences', async (uri: string, position: Position, locations: Location[]) => {
      const p2c = client!.protocol2CodeConverter;
      await vscode.commands.executeCommand(
        'editor.action.showReferences',
        p2c.asUri(uri),
        p2c.asPosition(position),
        locations.map((l) => p2c.asLocation(l)),
      );
    }),
    vscode.commands.registerCommand('symfony.showStatus', async () => {
      const text = await vscode.commands.executeCommand<string | null>('symfony.status');
      const refresh = 'Rafraîchir l’index';
      const logs = 'Afficher les logs';
      const choice = await vscode.window.showInformationMessage(
        'État de l’index Symfony',
        { modal: true, detail: text ?? 'Serveur Symfony indisponible.' },
        refresh,
        logs,
      );
      if (choice === refresh) await vscode.commands.executeCommand('symfony.refreshIndex');
      else if (choice === logs) outputChannel.show();
    }),
  );
}

export async function deactivate(): Promise<void> {
  await client?.stop();
  client = undefined;
}
