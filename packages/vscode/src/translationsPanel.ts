// Gestionnaire de traductions (« Symfony: Show translations ») : webview qui affiche le tableau
// clés × locales du serveur (commande `symfony.translationTable`) et modifie une cellule par
// `symfony.setTranslation`. Le serveur applique la modification (workspace/applyEdit, annulable) ;
// le client enregistre ensuite le fichier. La vue se rafraîchit sur `symfony/status`.
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { LanguageClient, Location, Range } from 'vscode-languageclient/node';

/** Réponse de `symfony.translationTable` (voir packages/server/src/features/translationTable.ts). */
interface TranslationTable {
  root: string;
  defaultLocale: string;
  locales: string[];
  domains: Array<{
    domain: string;
    catalogues: Record<string, string[]>;
    rows: Array<{
      key: string;
      cells: Record<string, { value: string; file: string; uri: string; range: Range }>;
      usages: Location[];
      declared: boolean;
    }>;
  }>;
}

/** Réponse de `symfony.setTranslation`. */
interface SetTranslationResult {
  applied: boolean;
  uri?: string;
  created?: boolean;
  error?: string;
}

type WebviewMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'open'; uri: string; range?: Range }
  | { type: 'usages'; key: string; locations: Location[] }
  | { type: 'set'; id: number; project: string; domain: string; locale: string; key: string; value: string };

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export class TranslationsPanel {
  private static current: TranslationsPanel | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  static show(context: vscode.ExtensionContext, client: LanguageClient): void {
    if (TranslationsPanel.current) {
      TranslationsPanel.current.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel('symfony.translations', vscode.l10n.t('Symfony translations'), vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    });
    TranslationsPanel.current = new TranslationsPanel(panel, context, client);
  }

  /** Index modifié (notification symfony/status) : nouveau tableau, regroupé. */
  static indexChanged(): void {
    TranslationsPanel.current?.scheduleRefresh();
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    private readonly client: LanguageClient,
  ) {
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'images', 'icon.png');
    panel.webview.html = this.html(context);
    panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
    panel.webview.onDidReceiveMessage((m: WebviewMessage) => void this.onMessage(m), undefined, this.disposables);
  }

  private dispose(): void {
    TranslationsPanel.current = undefined;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    for (const d of this.disposables) d.dispose();
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.sendTables(), 300);
  }

  private async sendTables(): Promise<void> {
    try {
      const tables = (await vscode.commands.executeCommand<TranslationTable[] | null>('symfony.translationTable')) ?? [];
      await this.panel.webview.postMessage({ type: 'data', tables });
    } catch (err) {
      await this.panel.webview.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  private async onMessage(message: WebviewMessage): Promise<void> {
    const p2c = this.client.protocol2CodeConverter;
    switch (message.type) {
      case 'ready':
      case 'refresh':
        await this.sendTables();
        return;
      case 'open':
        await vscode.window.showTextDocument(p2c.asUri(message.uri), {
          viewColumn: vscode.ViewColumn.Beside,
          ...(message.range ? { selection: p2c.asRange(message.range) } : {}),
        });
        return;
      case 'usages': {
        const items = message.locations.map((l) => {
          const uri = p2c.asUri(l.uri);
          return { label: `${vscode.workspace.asRelativePath(uri)}:${l.range.start.line + 1}`, uri, range: p2c.asRange(l.range) };
        });
        const picked = items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { placeHolder: vscode.l10n.t('Usages of "{0}"', message.key) });
        if (picked) await vscode.window.showTextDocument(picked.uri, { viewColumn: vscode.ViewColumn.Beside, selection: picked.range });
        return;
      }
      case 'set':
        await this.setTranslation(message);
        return;
    }
  }

  private async setTranslation(message: Extract<WebviewMessage, { type: 'set' }>): Promise<void> {
    const { id, project, domain, locale, key, value } = message;
    let result: SetTranslationResult | null | undefined;
    try {
      result = await vscode.commands.executeCommand<SetTranslationResult | null>('symfony.setTranslation', { project, domain, locale, key, value });
    } catch (err) {
      result = { applied: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (result?.applied && result.uri) {
      // Enregistré tout de suite : le serveur relit le catalogue sur disque (file watcher).
      const doc = await vscode.workspace.openTextDocument(this.client.protocol2CodeConverter.asUri(result.uri));
      await doc.save();
      await this.panel.webview.postMessage({ type: 'saved', id, file: vscode.workspace.asRelativePath(doc.uri), created: !!result.created });
      return;
    }
    const error = result?.error ?? vscode.l10n.t('change rejected');
    void vscode.window.showErrorMessage(vscode.l10n.t('Translation not saved: {0}', error));
    await this.panel.webview.postMessage({ type: 'failed', id, error });
  }

  private html(context: vscode.ExtensionContext): string {
    const webview = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', file)).toString();
    const csp = [`default-src 'none'`, `style-src ${webview.cspSource}`, `script-src 'nonce-${nonce}'`, `img-src ${webview.cspSource}`].join('; ');
    return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media('translations.css')}">
<title>${escapeHtml(vscode.l10n.t('Symfony translations'))}</title>
</head>
<body data-l10n="${escapeHtml(JSON.stringify(vscode.l10n.bundle ?? {}))}">
<header class="toolbar">
  <select id="project" title="${escapeHtml(vscode.l10n.t('Project'))}" hidden></select>
  <select id="domain" title="${escapeHtml(vscode.l10n.t('Domain'))}"></select>
  <input id="search" type="search" placeholder="${escapeHtml(vscode.l10n.t('Search for a key or a value'))}" spellcheck="false">
  <label><input id="missing" type="checkbox"> ${escapeHtml(vscode.l10n.t('Missing only'))}</label>
  <span id="summary" class="summary"></span>
  <button id="refresh" title="${escapeHtml(vscode.l10n.t('Refresh'))}">↻</button>
</header>
<main id="content"><p class="empty">${escapeHtml(vscode.l10n.t('Loading translations…'))}</p></main>
<script nonce="${nonce}" src="${media('translations.js')}"></script>
</body>
</html>`;
  }
}
