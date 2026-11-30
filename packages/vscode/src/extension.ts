// Client VS Code : il se contente de lancer le serveur LSP et de lui transmettre la configuration.
import * as vscode from 'vscode';
import {
  LanguageClient,
  type LanguageClientOptions,
  type ServerOptions,
  TransportKind,
} from 'vscode-languageclient/node';

let client: LanguageClient | undefined;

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

  client = new LanguageClient('symfony', 'Symfony', serverOptions, clientOptions);
  // La commande symfony.refreshIndex est enregistrée par le client LSP (executeCommandProvider).
  await client.start();

  context.subscriptions.push(
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void client?.sendNotification('symfony/workspaceTrusted');
    }),
  );
}

export async function deactivate(): Promise<void> {
  await client?.stop();
  client = undefined;
}
