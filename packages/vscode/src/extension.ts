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
    title: vscode.l10n.t('Symfony: go to the route of a URL'),
    prompt: vscode.l10n.t('URL or path, optionally preceded by the method (https://localhost:8000/blog/hello, /contact, POST /contact)'),
    value: looksLikeUrl ? clipboard : '',
    ignoreFocusOut: true,
  });
  if (!input?.trim()) return;
  const result = await vscode.commands.executeCommand<MatchUrlResult | null>('symfony.matchUrl', input);
  if (!result?.path) {
    void vscode.window.showWarningMessage(vscode.l10n.t('URL not recognized: {0}', input));
    return;
  }
  const request = `${result.method ? `${result.method} ` : ''}${result.path}`;
  if (result.matches.length === 0) {
    void vscode.window.showInformationMessage(vscode.l10n.t('No route matches {0}.', request));
    return;
  }
  // Route retenue par Symfony : la première qui accepte la méthode (ordre de debug:router).
  const chosen = result.matches.find((m) => m.methodAllowed);
  const items = result.matches.map((m) => {
    const notes = [
      m === chosen && m.orderReliable ? `$(check) ${vscode.l10n.t('chosen by Symfony')}` : '',
      m.methodAllowed ? '' : `$(error) ${vscode.l10n.t('{0} not accepted', result.method ?? '')}`,
      m.redirect ? `$(arrow-right) ${vscode.l10n.t('redirect (trailing slash)')}` : '',
      Object.keys(m.params).length ? Object.entries(m.params).map(([k, v]) => `${k}=${v}`).join(', ') : '',
    ].filter(Boolean);
    return {
      label: m.name,
      description: `${m.methods.length ? m.methods.join('|') : 'ANY'} ${m.path}`,
      detail: [m.controller ?? vscode.l10n.t('unknown controller'), ...notes].join('  ·  '),
      match: m,
    };
  });
  const located = result.matches.filter((m) => m.uri);
  if (result.matches.length === 1 && located.length === 1) {
    await openLocation(located[0]!.uri!, located[0]!.range);
    return;
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Routes for {0}', request),
    placeHolder: result.matches[0]!.orderReliable ? vscode.l10n.t('In the order of the Symfony router') : vscode.l10n.t('Order of the static analysis (run debug:router for the exact order)'),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return;
  if (picked.match.uri) await openLocation(picked.match.uri, picked.match.range);
  else void vscode.window.showInformationMessage(vscode.l10n.t('Unknown location for route {0}.', picked.match.name));
}

/** « Symfony: Show deprecations » : toutes les dépréciations de la compilation du conteneur. */
async function showDeprecations(): Promise<void> {
  const items = await vscode.commands.executeCommand<DeprecationItem[] | null>('symfony.deprecations');
  if (!items?.length) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t('No deprecation in the last container compilation (or no cache: run "Symfony: Refresh index").'),
    );
    return;
  }
  const picks = items.map((d) => {
    const where = d.uri
      ? `${vscode.workspace.asRelativePath(client!.protocol2CodeConverter.asUri(d.uri))}:${(d.range?.start.line ?? 0) + 1}`
      : vscode.l10n.t('no location in the project');
    return { label: d.message, description: d.count > 1 ? `×${d.count}` : '', detail: where, item: d };
  });
  const picked = await vscode.window.showQuickPick(picks, {
    title: vscode.l10n.t('{0} deprecation(s) from the container compilation', items.length),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return;
  if (picked.item.uri) {
    await openLocation(picked.item.uri, picked.item.range);
    return;
  }
  const copy = vscode.l10n.t('Copy message');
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
    const source = p.routeSource === 'debug:router' ? 'debug:router' : vscode.l10n.t('static');
    const consoleText = p.console.state === 'failed' ? `\n$(warning) bin/console: ${p.console.message ?? vscode.l10n.t('failed')}` : '';
    return `**${p.root}**${p.indexing ? ` (${vscode.l10n.t('indexing…')})` : ''}\n\n${vscode.l10n.t('{0} routes ({1}) · {2} templates · {3} services · {4} translations · {5} entities', p.routes, source, p.templates, p.services, p.translations, p.entities)}${consoleText}`;
  });
  item.tooltip = new vscode.MarkdownString(`${lines.join('\n\n---\n\n')}\n\n*${vscode.l10n.t('Click for details')}*`, true);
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
        { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Symfony: diagnosing the configuration…') },
        () => vscode.commands.executeCommand<string | null>('symfony.diagnose'),
      );
      const content = report ?? `# Compass for Symfony\n\n${vscode.l10n.t('Symfony server unavailable: see the "Symfony" output.')}\n`;
      const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
      await vscode.window.showTextDocument(doc, { preview: false });
    }),
    vscode.commands.registerCommand('symfony.showStatus', async () => {
      const text = await vscode.commands.executeCommand<string | null>('symfony.status');
      const refresh = vscode.l10n.t('Refresh index');
      const logs = vscode.l10n.t('Show logs');
      const choice = await vscode.window.showInformationMessage(
        vscode.l10n.t('Symfony index status'),
        { modal: true, detail: text ?? vscode.l10n.t('Symfony server unavailable.') },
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
