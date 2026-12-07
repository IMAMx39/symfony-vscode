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
import { TranslationsPanel } from './translationsPanel';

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

/** Réponse de la commande serveur `symfony.matchUrl` (voir packages/server/src/server.ts). */
interface MatchUrlResult {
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
    orderReliable: boolean;
    uri?: string;
    range?: { start: Position; end: Position };
  }>;
}

/** Élément de la réponse de la commande serveur `symfony.deprecations`. */
interface DeprecationItem {
  message: string;
  count: number;
  kind: 'file' | 'class' | 'config' | 'unlocated';
  uri?: string;
  range?: { start: Position; end: Position };
  project: string;
}

let client: LanguageClient | undefined;

async function openLocation(uri: string, range: { start: Position; end: Position } | undefined): Promise<void> {
  const p2c = client!.protocol2CodeConverter;
  const options: vscode.TextDocumentShowOptions = range ? { selection: p2c.asRange(range) } : {};
  await vscode.window.showTextDocument(p2c.asUri(uri), options);
}

/** « Symfony: Go to route from URL » : URL (presse-papiers proposé) → route → action du contrôleur. */
async function goToRouteFromUrl(): Promise<void> {
  const clipboard = (await vscode.env.clipboard.readText()).trim();
  const looksLikeUrl = clipboard.length < 2000 && /^((GET|POST|PUT|PATCH|DELETE|HEAD)\s+)?(https?:\/\/|\/)\S*$/i.test(clipboard);
  const input = await vscode.window.showInputBox({
    title: 'Symfony : aller à la route d’une URL',
    prompt: 'URL ou chemin, éventuellement précédé de la méthode (https://localhost:8000/blog/hello, /contact, POST /contact)',
    value: looksLikeUrl ? clipboard : '',
    ignoreFocusOut: true,
  });
  if (!input?.trim()) return;
  const result = await vscode.commands.executeCommand<MatchUrlResult | null>('symfony.matchUrl', input);
  if (!result?.path) {
    void vscode.window.showWarningMessage(`URL non reconnue : ${input}`);
    return;
  }
  const request = `${result.method ? `${result.method} ` : ''}${result.path}`;
  if (result.matches.length === 0) {
    void vscode.window.showInformationMessage(`Aucune route ne correspond à ${request}.`);
    return;
  }
  // Route retenue par Symfony : la première qui accepte la méthode (ordre de debug:router).
  const chosen = result.matches.find((m) => m.methodAllowed);
  const items = result.matches.map((m) => {
    const notes = [
      m === chosen && m.orderReliable ? '$(check) choisie par Symfony' : '',
      m.methodAllowed ? '' : `$(error) ${result.method ?? ''} non acceptée`,
      m.redirect ? '$(arrow-right) redirection (barre oblique finale)' : '',
      Object.keys(m.params).length ? Object.entries(m.params).map(([k, v]) => `${k}=${v}`).join(', ') : '',
    ].filter(Boolean);
    return {
      label: m.name,
      description: `${m.methods.length ? m.methods.join('|') : 'ANY'} ${m.path}`,
      detail: [m.controller ?? 'contrôleur inconnu', ...notes].join('  ·  '),
      match: m,
    };
  });
  const located = result.matches.filter((m) => m.uri);
  if (result.matches.length === 1 && located.length === 1) {
    await openLocation(located[0]!.uri!, located[0]!.range);
    return;
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: `Routes pour ${request}`,
    placeHolder: result.matches[0]!.orderReliable ? 'Dans l’ordre du routeur de Symfony' : 'Ordre de l’analyse statique (lancer debug:router pour l’ordre exact)',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return;
  if (picked.match.uri) await openLocation(picked.match.uri, picked.match.range);
  else void vscode.window.showInformationMessage(`Emplacement de la route ${picked.match.name} inconnu.`);
}

/** « Symfony: Show deprecations » : toutes les dépréciations de la compilation du conteneur. */
async function showDeprecations(): Promise<void> {
  const items = await vscode.commands.executeCommand<DeprecationItem[] | null>('symfony.deprecations');
  if (!items?.length) {
    void vscode.window.showInformationMessage(
      'Aucune dépréciation à la dernière compilation du conteneur (ou cache absent : lancer « Symfony: Refresh index »).',
    );
    return;
  }
  const picks = items.map((d) => {
    const where = d.uri
      ? `${vscode.workspace.asRelativePath(client!.protocol2CodeConverter.asUri(d.uri))}:${(d.range?.start.line ?? 0) + 1}`
      : 'sans emplacement dans le projet';
    return { label: d.message, description: d.count > 1 ? `×${d.count}` : '', detail: where, item: d };
  });
  const picked = await vscode.window.showQuickPick(picks, {
    title: `${items.length} dépréciation(s) à la compilation du conteneur`,
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return;
  if (picked.item.uri) {
    await openLocation(picked.item.uri, picked.item.range);
    return;
  }
  const copy = 'Copier le message';
  const choice = await vscode.window.showInformationMessage(picked.item.message, { modal: true }, copy);
  if (choice === copy) await vscode.env.clipboard.writeText(picked.item.message);
}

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
  client.onNotification('symfony/status', (status: StatusNotification) => {
    updateStatusBar(statusBar, status);
    TranslationsPanel.indexChanged();
  });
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
    vscode.commands.registerCommand('symfony.goToRouteFromUrl', goToRouteFromUrl),
    vscode.commands.registerCommand('symfony.showDeprecations', showDeprecations),
    vscode.commands.registerCommand('symfony.showTranslations', () => {
      if (client) TranslationsPanel.show(context, client);
    }),
    vscode.commands.registerCommand('symfony.diagnoseConfiguration', async () => {
      const report = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Symfony : diagnostic de la configuration…' },
        () => vscode.commands.executeCommand<string | null>('symfony.diagnose'),
      );
      const content = report ?? '# Diagnostic Compass for Symfony\n\nServeur Symfony indisponible : voir la sortie « Symfony ».\n';
      const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
      await vscode.window.showTextDocument(doc, { preview: false });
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
