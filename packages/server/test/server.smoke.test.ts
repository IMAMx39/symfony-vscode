// Test de bout en bout du serveur BUNDLÉ (dist/server.js), lancé en stdio comme le fait VS Code.
// `npm test` lance le build avant vitest.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApplyWorkspaceEditRequest,
  CodeActionRequest,
  CodeLensRefreshRequest,
  CodeLensRequest,
  CompletionRequest,
  ConfigurationRequest,
  ExecuteCommandRequest,
  HoverRequest,
  ImplementationRequest,
  InlayHintRequest,
  PrepareRenameRequest,
  RenameRequest,
  type WorkspaceEdit,
  WorkspaceSymbolRequest,
  type MarkupContent,
  DefinitionRequest,
  type Diagnostic,
  DidChangeWatchedFilesNotification,
  DidOpenTextDocumentNotification,
  ExitNotification,
  FileChangeType,
  type InitializeParams,
  InitializeRequest,
  InitializedNotification,
  type LocationLink,
  LogMessageNotification,
  type ProtocolConnection,
  PublishDiagnosticsNotification,
  ReferencesRequest,
  RegistrationRequest,
  ShutdownRequest,
  type ApplyWorkspaceEditParams,
} from 'vscode-languageserver-protocol';
import { StreamMessageReader, StreamMessageWriter, createProtocolConnection } from 'vscode-languageserver-protocol/node';
import { pathToUri, uriToPath } from '../src/project/uri';
import { fixtureRoot, fixtureVendor, serverRoot } from './helpers';

/** Faux bin/console (node) : debug:router renvoie les données figées, sans PHP. */
const fakeConsoleSettings = {
  executor: 'local',
  phpPath: process.execPath,
  consolePath: path.join(serverRoot, 'test/console/fake-console.cjs'),
};

const serverJs = path.join(serverRoot, 'dist/server.js');

interface Session {
  child: ChildProcess;
  connection: ProtocolConnection;
  logs: string[];
  registrations: string[];
  /** Notifications symfony/status reçues. */
  statuses: Array<{ indexing: boolean; projects: Array<{ root: string; indexing: boolean; routes: number }> }>;
  /** Demandes workspace/codeLens/refresh reçues. */
  codeLensRefreshes: number;
  waitForLog(re: RegExp, timeoutMs?: number): Promise<string>;
  waitForDiagnostics(uri: string, predicate: (d: Diagnostic[]) => boolean): Promise<Diagnostic[]>;
}

function waitUntil<T>(probe: () => T | undefined, describe: () => string, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = (): void => {
      const value = probe();
      if (value !== undefined) return resolve(value);
      if (Date.now() - started > timeoutMs) return reject(new Error(describe()));
      setTimeout(tick, 20);
    };
    tick();
  });
}

function startServer(settings: Record<string, unknown> = { executor: 'local' }): Session {
  const child = spawn(process.execPath, [serverJs, '--stdio'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const connection = createProtocolConnection(new StreamMessageReader(child.stdout!), new StreamMessageWriter(child.stdin!));
  const logs: string[] = [];
  const registrations: string[] = [];
  const statuses: Session['statuses'] = [];
  const diagnostics = new Map<string, Diagnostic[]>();
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => (stderr += d.toString()));

  connection.onNotification(LogMessageNotification.type, ({ message }) => {
    logs.push(message);
  });
  connection.onNotification(PublishDiagnosticsNotification.type, (p) => {
    diagnostics.set(p.uri, p.diagnostics);
  });
  connection.onRequest(ConfigurationRequest.type, (params) => params.items.map(() => settings));
  connection.onNotification('symfony/status', (status: Session['statuses'][number]) => {
    statuses.push(status);
  });
  connection.onRequest(CodeLensRefreshRequest.type, () => {
    session.codeLensRefreshes++;
  });
  connection.onRequest(RegistrationRequest.type, (p) => {
    registrations.push(...p.registrations.map((r) => r.method));
  });
  connection.listen();

  const context = () => `Logs :\n${logs.join('\n')}\nstderr :\n${stderr}`;
  const session: Session = {
    codeLensRefreshes: 0,
    child,
    connection,
    logs,
    registrations,
    statuses,
    waitForLog: (re, timeoutMs) =>
      waitUntil(() => logs.find((l) => re.test(l)), () => `log ${re} non reçu.\n${context()}`, timeoutMs),
    waitForDiagnostics: (uri, predicate) =>
      waitUntil(
        () => {
          const d = diagnostics.get(uri);
          return d && predicate(d) ? d : undefined;
        },
        () => `diagnostics attendus pour ${uri} : ${JSON.stringify(diagnostics.get(uri))}\n${context()}`,
      ),
  };
  return session;
}

async function initialize(s: Session, folder: string, initializationOptions?: unknown, locale = 'fr'): Promise<void> {
  const uri = pathToUri(folder);
  const params: InitializeParams = {
    processId: process.pid,
    locale,
    rootUri: uri,
    workspaceFolders: [{ uri, name: path.basename(folder) }],
    capabilities: {
      workspace: {
        configuration: true,
        workspaceFolders: true,
        didChangeConfiguration: { dynamicRegistration: true },
        didChangeWatchedFiles: { dynamicRegistration: true },
        codeLens: { refreshSupport: true },
        workspaceEdit: { documentChanges: true, resourceOperations: ['create'] },
      },
      textDocument: { definition: { linkSupport: true }, publishDiagnostics: {} },
    },
    ...(initializationOptions !== undefined ? { initializationOptions } : {}),
  };
  await s.connection.sendRequest(InitializeRequest.type, params);
  await s.connection.sendNotification(InitializedNotification.type, {});
}

async function open(s: Session, file: string, languageId: string, text: string): Promise<string> {
  const uri = pathToUri(file);
  await s.connection.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri, languageId, version: 1, text },
  });
  return uri;
}

async function completionLabels(s: Session, uri: string, line: number, character: number): Promise<string[]> {
  const res = await s.connection.sendRequest(CompletionRequest.type, { textDocument: { uri }, position: { line, character } });
  const items = Array.isArray(res) ? res : (res?.items ?? []);
  return items.map((i) => i.label);
}

describe('serveur LSP (bundle)', () => {
  let session: Session | undefined;
  const tmpDirs: string[] = [];
  afterEach(async () => {
    for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('le bundle existe (lancer `npm run build`)', () => {
    expect(existsSync(serverJs)).toBe(true);
  });

  it('répond en anglais par défaut (locale du client)', async () => {
    session = startServer();
    await initialize(session, fixtureRoot, undefined, 'en');
    await session.waitForLog(/Templates indexed: \d+ templates/);
    const status = await session.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.status' });
    expect(status).toContain('Server memory:');
    const uri = await open(session, path.join(fixtureRoot, 'templates/en.html.twig'), 'twig', "{{ include('nope.html.twig') }}");
    const diagnostics = await session.waitForDiagnostics(uri, (d) => d.length > 0);
    expect(diagnostics[0]!.message).toBe('Template not found: "nope.html.twig"');
  });

  it('logue « Symfony project detected » et initialise tree-sitter sur la fixture', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    const detected = await session.waitForLog(/Symfony project detected/);
    expect(detected).toContain(fixtureRoot);
    await session.waitForLog(/tree-sitter ready \(php, twig, yaml\)/);
    await session.waitForLog(/Templates indexed: \d+ templates/);
    expect(session.logs.some((l) => /error/i.test(l))).toBe(false);
    expect(session.registrations).toContain('workspace/didChangeWatchedFiles');
  });

  it('ne détecte rien hors projet Symfony', async () => {
    session = startServer();
    const notSymfony = path.join(serverRoot, 'test');
    await initialize(session, notSymfony);
    await session.waitForLog(/No Symfony project detected/);
    expect(session.logs.some((l) => /Symfony project detected/.test(l) && !/No Symfony/.test(l))).toBe(false);
  });

  it('templates : complétion, définition et diagnostics via LSP', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Templates indexed/);

    const file = path.join(fixtureRoot, 'src/Controller/SmokeController.php');
    const text = "<?php\n$this->render('');\n$this->render('base.html.twig');\n$this->render('nope.html.twig');\n";
    const uri = await open(session, file, 'php', text);

    const diags = await session.waitForDiagnostics(uri, (d) => d.length > 0);
    expect(diags.map((d) => [d.range.start.line, d.code])).toEqual([[3, 'template-not-found']]);

    const labels = await completionLabels(session, uri, 1, 15);
    expect(labels).toContain('base.html.twig');
    expect(labels).toContain('@Admin/dashboard.html.twig');

    const def = (await session.connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri },
      position: { line: 2, character: 17 },
    })) as LocationLink[];
    expect(def[0]?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'templates/base.html.twig')));
  });

  it('templates : un fichier créé (didChangeWatchedFiles) est ajouté à l’index', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'sf-smoke-'));
    tmpDirs.push(project);
    writeFileSync(path.join(project, 'composer.json'), JSON.stringify({ require: { 'symfony/framework-bundle': '7.4.*' } }));
    mkdirSync(path.join(project, 'templates'));
    writeFileSync(path.join(project, 'templates/base.html.twig'), '');

    session = startServer();
    await initialize(session, project);
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Templates indexed: 1 templates/);

    const uri = await open(session, path.join(project, 'templates/page.html.twig'), 'twig', "{% extends '' %}");
    expect(await completionLabels(session, uri, 0, 12)).toEqual(['base.html.twig']);

    const created = path.join(project, 'templates/nouveau.html.twig');
    writeFileSync(created, '');
    await session.connection.sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: [{ uri: pathToUri(created), type: FileChangeType.Created }],
    });
    const labels = await waitForLabels(session, uri, (l) => l.includes('nouveau.html.twig'));
    expect(labels).toEqual(['base.html.twig', 'nouveau.html.twig']);
  });
});

describe('serveur LSP : routes', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  const twigFile = path.join(fixtureRoot, 'templates/smoke.html.twig');
  const twigText = "{{ path('blog_show', {slug: 'x'}) }}\n{{ url('nope') }}\n";

  it('dossier non approuvé : index statique seul, console jamais exécutée', async () => {
    // Réglages pointant vers le faux bin/console : s'il était lancé, le log « debug:router » apparaîtrait.
    session = startServer(fakeConsoleSettings);
    await initialize(session, fixtureRoot);
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Routes indexed: 12 routes \(static, complete\)/);
    await session.waitForLog(/Workspace not trusted/);

    const uri = await open(session, twigFile, 'twig', twigText);
    const diags = await session.waitForDiagnostics(uri, (d) => d.length > 0);
    expect(diags.map((d) => [d.range.start.line, d.code])).toEqual([[1, 'route-not-found']]);
    expect(session.logs.some((l) => /debug:router:/.test(l))).toBe(false);
  });

  it('dossier approuvé : debug:router au démarrage ; survol et définition', async () => {
    session = startServer(fakeConsoleSettings);
    await initialize(session, fixtureRoot, { workspaceTrusted: true });
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Routes from debug:router: 12 routes/);

    const uri = await open(session, twigFile, 'twig', twigText);
    const hover = await session.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 0, character: 12 } });
    expect((hover?.contents as MarkupContent).value).toContain('`GET|HEAD` `/blog/{slug}`');

    const def = (await session.connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri },
      position: { line: 0, character: 12 },
    })) as LocationLink[];
    expect(def[0]?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'src/Controller/BlogController.php')));
    expect(def[0]?.targetSelectionRange.start.line).toBe(26);

    expect(await completionLabels(session, uri, 0, 9)).toContain('legacy_page');
  });

  it('notification symfony/workspaceTrusted : la console est lancée en cours de session', async () => {
    session = startServer(fakeConsoleSettings);
    await initialize(session, fixtureRoot);
    await session.waitForLog(/Workspace not trusted/);
    await session.connection.sendNotification('symfony/workspaceTrusted');
    await session.waitForLog(/Routes from debug:router: 12 routes/);
  });

  it('commande symfony.refreshIndex', async () => {
    session = startServer(fakeConsoleSettings);
    await initialize(session, fixtureRoot, { workspaceTrusted: true });
    await session.waitForLog(/Routes from debug:router/);
    const message = await session.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.refreshIndex', arguments: [] });
    expect(message).toMatch(
      /^Index Symfony rafraîchi : 12 routes \(debug:router\), \d+ templates, \d+ services, \d+ clés de traduction, 2 entités\.$/,
    );
  });

  it('un contrôleur modifié (didChangeWatchedFiles) met à jour les routes', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'sf-smoke-routes-'));
    try {
      writeFileSync(
        path.join(project, 'composer.json'),
        JSON.stringify({ require: { 'symfony/framework-bundle': '7.4.*' }, autoload: { 'psr-4': { 'App\\': 'src/' } } }),
      );
      mkdirSync(path.join(project, 'config'));
      writeFileSync(path.join(project, 'config/routes.yaml'), 'controllers:\n    resource: ../src/Controller/\n    type: attribute\n');
      mkdirSync(path.join(project, 'src/Controller'), { recursive: true });
      const controller = path.join(project, 'src/Controller/AController.php');
      const php = (name: string) =>
        `<?php\nnamespace App\\Controller;\nclass AController { #[Route('/a', name: '${name}')] public function a() {} }\n`;
      writeFileSync(controller, php('first'));

      session = startServer();
      await initialize(session, project);
      await session.waitForLog(/Routes indexed: 1 routes/);
      const uri = await open(session, path.join(project, 'templates/x.html.twig'), 'twig', "{{ path('') }}");
      expect(await completionLabels(session, uri, 0, 9)).toEqual(['first']);

      writeFileSync(controller, php('renamed'));
      await session.connection.sendNotification(DidChangeWatchedFilesNotification.type, {
        changes: [{ uri: pathToUri(controller), type: FileChangeType.Changed }],
      });
      const started = Date.now();
      let labels: string[] = [];
      while (Date.now() - started < 5000) {
        labels = await completionLabels(session, uri, 0, 9);
        if (labels.includes('renamed')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(labels).toEqual(['renamed']);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe('serveur LSP : services et paramètres', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('YAML : complétion « @ » et « % », survol et définition', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Services indexed: \d+ services/);
    await session.waitForLog(/Routes indexed/); // le localisateur de classes est prêt

    const file = path.join(fixtureRoot, 'config/packages/smoke.yaml');
    const text = "services:\n    x:\n        arguments: ['@app.mailer', '%app.default_locale%']\n";
    const uri = await open(session, file, 'yaml', text);

    expect(await completionLabels(session, uri, 2, 22)).toContain('app.mailer');
    expect(await completionLabels(session, uri, 2, 37)).toContain('app.default_locale');

    const hover = await session.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 2, character: 40 } });
    expect((hover?.contents as MarkupContent).value).toContain('`fr`');

    const def = (await session.connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri },
      position: { line: 2, character: 22 },
    })) as LocationLink[];
    expect(def[0]?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'src/Service/Mailer.php')));
  });
});

describe('serveur LSP : traductions', () => {
  let session: Session | undefined;
  const tmpDirs: string[] = [];
  afterEach(async () => {
    for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('Twig : complétion, survol, définition et diagnostic « traduction absente »', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Translations indexed: \d+ keys in \d+ domains \(\d+ files, default locale fr\)/);

    const file = path.join(fixtureRoot, 'templates/smoke-trans.html.twig');
    const uri = await open(session, file, 'twig', "{{ ''|trans }}\n{{ 'nope.key'|trans }}\n{{ 'home.title'|trans }}");

    expect(await completionLabels(session, uri, 0, 4)).toContain('home.title');

    const hover = await session.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 2, character: 6 } });
    expect((hover?.contents as MarkupContent).value).toContain('Bienvenue');

    const def = (await session.connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri },
      position: { line: 2, character: 6 },
    })) as LocationLink[];
    expect(def[0]?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'translations/messages.fr.yaml')));

    const diagnostics = await session.waitForDiagnostics(uri, (d) => d.some((x) => x.code === 'translation-missing'));
    expect(diagnostics.map((d) => [d.code, d.range.start.line])).toEqual([['translation-missing', 1]]);
  });

  it('un catalogue modifié (didChangeWatchedFiles) met à jour l’index', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'sf-smoke-'));
    tmpDirs.push(project);
    writeFileSync(path.join(project, 'composer.json'), JSON.stringify({ require: { 'symfony/framework-bundle': '7.4.*' } }));
    mkdirSync(path.join(project, 'translations'));
    const catalogue = path.join(project, 'translations/messages.en.yaml');
    writeFileSync(catalogue, 'hello: Hello\n');

    session = startServer();
    await initialize(session, project);
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Translations indexed: 1 keys/);

    const uri = await open(session, path.join(project, 'templates/page.html.twig'), 'twig', "{{ ''|trans }}");
    expect(await completionLabels(session, uri, 0, 4)).toEqual(['hello']);

    writeFileSync(catalogue, 'hello: Hello\nbye: Bye\n');
    await session.connection.sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: [{ uri: pathToUri(catalogue), type: FileChangeType.Changed }],
    });
    const started = Date.now();
    let labels: string[] = [];
    while (Date.now() - started < 5000) {
      labels = await completionLabels(session, uri, 0, 4);
      if (labels.includes('bye')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(labels).toEqual(['bye', 'hello']);
  });
});

describe('serveur LSP : Doctrine et formulaires', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('PHP : champs findBy et DQL, options de FormType, définition', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    await session.waitForLog(/tree-sitter ready/);
    await session.waitForLog(/Doctrine entities indexed: 2 entities \(1 mapping dir\(s\)\)/);

    const repo = path.join(fixtureRoot, 'src/Repository/ProductRepository.php');
    const repoText = [
      '<?php',
      'namespace App\\Repository;',
      'class ProductRepository',
      '{',
      "    public function a() { return $this->findBy(['']); }",
      "    public function b() { return $this->createQueryBuilder('p')->andWhere('p.'); }",
      '}',
    ].join('\n');
    const repoUri = await open(session, repo, 'php', repoText);
    expect(await completionLabels(session, repoUri, 4, 49)).toContain('createdAt');
    expect(await completionLabels(session, repoUri, 5, 77)).toContain('price.amount');

    const def = (await session.connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri: repoUri },
      position: { line: 4, character: 49 },
    })) as LocationLink[] | null;
    expect(def).toBeNull(); // clé vide

    const form = path.join(fixtureRoot, 'src/Form/SmokeType.php');
    const formText = [
      '<?php',
      'namespace App\\Form;',
      'use Symfony\\Component\\Form\\Extension\\Core\\Type\\TextType;',
      "$builder->add('a', TextType::class, ['']);",
      "$builder->add('p', PriceType::class, ['show_vat' => true]);",
    ].join('\n');
    const formUri = await open(session, form, 'php', formText);
    expect(await completionLabels(session, formUri, 3, 38)).toContain('label');

    const optionDef = (await session.connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri: formUri },
      position: { line: 4, character: 41 },
    })) as LocationLink[];
    expect(optionDef[0]?.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'src/Form/PriceType.php')));
  });
});

describe('serveur LSP : projets réels (jalon 6)', () => {
  let session: Session | undefined;
  const tmpDirs: string[] = [];
  afterEach(async () => {
    for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  function monorepo(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'sf-monorepo-'));
    tmpDirs.push(root);
    writeFileSync(path.join(root, 'composer.json'), JSON.stringify({ require: { php: '>=8.2' } }));
    mkdirSync(path.join(root, 'backend/templates'), { recursive: true });
    writeFileSync(path.join(root, 'backend/composer.json'), JSON.stringify({ require: { 'symfony/framework-bundle': '7.4.*' } }));
    writeFileSync(path.join(root, 'backend/templates/base.html.twig'), '');
    return root;
  }

  it('monorepo : projet Symfony détecté dans un sous-dossier', async () => {
    const root = monorepo();
    session = startServer();
    await initialize(session, root);
    await session.waitForLog(new RegExp(`Symfony project detected: ${path.join(root, 'backend').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} `));
    await session.waitForLog(/Indexing complete in \d+ ms \(server heap \d+ MB\)/);

    const uri = await open(session, path.join(root, 'backend/templates/page.html.twig'), 'twig', "{% extends '' %}");
    expect(await completionLabels(session, uri, 0, 12)).toEqual(['base.html.twig']);
  });

  it('état : notification symfony/status et commande symfony.status', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    await session.waitForLog(/Indexing complete/);
    const s = session;
    const last = await waitUntil(
      () => {
        const status = s.statuses.at(-1);
        return status && !status.indexing ? status : undefined;
      },
      () => `statuts reçus : ${JSON.stringify(s.statuses)}`,
    );
    expect(last.projects.map((p) => p.root)).toEqual([fixtureRoot]);
    expect(s.statuses.some((st) => st.indexing)).toBe(true);

    const text = (await s.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.status', arguments: [] })) as string;
    expect(text).toContain(fixtureRoot);
    expect(text).toMatch(/12 routes \(analyse statique/);
    expect(text).toContain('bin/console : non exécuté (dossier non approuvé)');
  });

  it('symfony.diagnostics.templates = false : pas de diagnostic de template', async () => {
    session = startServer({ executor: 'local', diagnostics: { templates: false } });
    await initialize(session, fixtureRoot);
    await session.waitForLog(/Indexing complete/);
    const uri = await open(session, path.join(fixtureRoot, 'templates/smoke-diag.html.twig'), 'twig', "{% include 'nope.html.twig' %}\n{{ path('nope') }}");
    const diagnostics = await session.waitForDiagnostics(uri, (d) => d.length > 0);
    expect(diagnostics.map((d) => d.code)).toEqual(['route-not-found']);
  });
});

describe('serveur LSP : références inverses et CodeLens (jalon 7)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  const rel = (uri: string) => path.relative(fixtureRoot, uriToPath(uri)).split(path.sep).join('/');

  async function references(s: Session, uri: string, line: number, character: number, includeDeclaration = true) {
    const locations = await s.connection.sendRequest(ReferencesRequest.type, {
      textDocument: { uri },
      position: { line, character },
      context: { includeDeclaration },
    });
    return (locations ?? []).map((l) => `${rel(l.uri)}:${l.range.start.line}`);
  }

  async function openFixture(s: Session, file: string, languageId: string): Promise<string> {
    return open(s, path.join(fixtureRoot, file), languageId, readFileSync(path.join(fixtureRoot, file), 'utf8'));
  }

  it('Find All References : déclaration, fichiers du disque et document ouvert non enregistré', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    await session.waitForLog(/Usages indexed: \d+ usages in \d+ files/);
    await session.waitForLog(/Routes indexed/);

    const uri = await open(session, path.join(fixtureRoot, 'templates/smoke-refs.html.twig'), 'twig', "{{ path('app_home') }}");
    expect(await references(session, uri, 0, 12)).toEqual([
      'src/Controller/HomeController.php:11',
      'src/Controller/BlogController.php:41',
      'templates/base.html.twig:9',
      'templates/home/index.html.twig:16',
      'templates/smoke-refs.html.twig:0',
    ]);
    // Fichier XML non parsé : la ligne de la déclaration <route> suffit.
    expect(await references(session, pathToUri(path.join(fixtureRoot, 'config/routes/feeds.xml')), 6, 20, false)).toEqual([
      'templates/base.html.twig:5',
    ]);
  });

  it('CodeLens : routes des actions, usages des templates, rafraîchissement demandé au client', async () => {
    session = startServer();
    await initialize(session, fixtureRoot);
    await session.waitForLog(/Usages indexed/);
    await session.waitForLog(/Routes indexed/);
    const s = session;
    await waitUntil(
      () => (s.codeLensRefreshes > 0 ? true : undefined),
      () => 'aucune demande workspace/codeLens/refresh',
    );

    const blog = await openFixture(session, 'src/Controller/BlogController.php', 'php');
    const lenses = (await session.connection.sendRequest(CodeLensRequest.type, { textDocument: { uri: blog } })) ?? [];
    expect(lenses.map((l) => l.command?.title)).toContain('GET|HEAD /blog/{slug} · blog_show · 2 usages');
    const show = lenses.find((l) => l.command?.title.includes('blog_show'));
    expect(show?.command?.command).toBe('symfony.showReferences');

    const base = await openFixture(session, 'templates/base.html.twig', 'twig');
    const baseLenses = (await session.connection.sendRequest(CodeLensRequest.type, { textDocument: { uri: base } })) ?? [];
    expect(baseLenses.map((l) => l.command?.title)).toEqual(['6 usages']);
  });

  it('symfony.codeLens = false : aucun CodeLens', async () => {
    session = startServer({ executor: 'local', codeLens: false });
    await initialize(session, fixtureRoot);
    await session.waitForLog(/Usages indexed/);
    const blog = await openFixture(session, 'src/Controller/BlogController.php', 'php');
    expect(await session.connection.sendRequest(CodeLensRequest.type, { textDocument: { uri: blog } })).toEqual([]);
  });
});

describe('serveur LSP : corrections rapides et diagnostics (jalon 8)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  async function ready(): Promise<Session> {
    const s = startServer();
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Indexing complete/);
    return s;
  }

  async function actionTitles(s: Session, uri: string, diagnostics: Diagnostic[]): Promise<string[]> {
    const actions = await s.connection.sendRequest(CodeActionRequest.type, {
      textDocument: { uri },
      range: diagnostics[0]!.range,
      context: { diagnostics },
    });
    return (actions ?? []).map((a) => a.title);
  }

  it('template et clé absents : « Créer le template », « Ajouter la clé » ; paramètre de route manquant', async () => {
    const s = await ready();
    const uri = await open(
      s,
      path.join(fixtureRoot, 'templates/smoke-actions.html.twig'),
      'twig',
      "{% include 'smoke/nouveau.html.twig' %}\n{{ 'home.nouveau'|trans }}\n{{ path('blog_show') }}",
    );
    const diagnostics = await s.waitForDiagnostics(uri, (d) => d.length === 3);
    expect(diagnostics.map((d) => d.code)).toEqual(['template-not-found', 'route-parameter-missing', 'translation-missing']);
    expect(await actionTitles(s, uri, [diagnostics[0]!])).toEqual(['Créer le template « templates/smoke/nouveau.html.twig »']);
    expect(await actionTitles(s, uri, [diagnostics[2]!])).toEqual([
      'Ajouter « home.nouveau » à translations/messages.fr.yaml',
      'Ajouter « home.nouveau » à translations/messages+intl-icu.fr.yaml',
    ]);
  });

  it('champ Doctrine inconnu dans findBy()', async () => {
    const s = await ready();
    const uri = await open(
      s,
      path.join(fixtureRoot, 'src/Repository/SmokeRepository.php'),
      'php',
      "<?php\nnamespace App\\Repository;\nclass ProductRepository {\n  public function f() { return $this->findBy(['nme' => 1]); }\n}",
    );
    const diagnostics = await s.waitForDiagnostics(uri, (d) => d.length > 0);
    expect(diagnostics.map((d) => [d.code, d.message])).toEqual([['doctrine-field-not-found', 'Champ inconnu pour l’entité Product : « nme »']]);
  });

  it.skipIf(!existsSync(path.join(fixtureRoot, 'var/cache/dev/App_KernelDevDebugContainer.xml')))(
    'service inconnu dans le YAML de config/ (XML du conteneur présent)',
    async () => {
      const s = await ready();
      const uri = await open(s, path.join(fixtureRoot, 'config/packages/smoke.yaml'), 'yaml', "a:\n    b: '@app.mailr'\n    c: '@app.mailer'");
      const diagnostics = await s.waitForDiagnostics(uri, (d) => d.length > 0);
      expect(diagnostics.map((d) => d.message)).toEqual(['Service inconnu : « app.mailr »']);
    },
  );
});

describe('serveur LSP : Twig avancé (jalon 9)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('filtres, variables, blocs et composants : complétion et définition', async () => {
    const s = startServer();
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Twig indexed: \d+ filters/);
    await s.waitForLog(/Indexing complete/);
    const uri = await open(
      s,
      path.join(fixtureRoot, 'templates/home/smoke-twig.html.twig'),
      'twig',
      "{% extends 'base.html.twig' %}\n{% block  %}\n{{ 1999|price }}\n<twig:Al />\n{{ app }}",
    );
    expect(await completionLabels(s, uri, 1, 9)).toEqual(['title', 'body']);
    expect(await completionLabels(s, uri, 2, 9)).toEqual(expect.arrayContaining(['price', 'upper', 'excerpt']));
    expect(await completionLabels(s, uri, 3, 8)).toEqual(['Alert', 'Button:Primary', 'ProductSearch', 'card']);
    expect(await completionLabels(s, uri, 4, 3)).toEqual(expect.arrayContaining(['app', 'greeting']));
    const def = await s.connection.sendRequest(DefinitionRequest.type, { textDocument: { uri }, position: { line: 2, character: 11 } });
    const links = (Array.isArray(def) ? def : []) as Array<{ targetUri: string }>;
    expect(links.map((l) => path.relative(fixtureRoot, uriToPath(l.targetUri)).split(path.sep).join('/'))).toEqual(['src/Twig/AppExtension.php']);
  });

  it('Stimulus et Live Components : complétion, définition et survol', async () => {
    const s = startServer();
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Indexing complete/);
    const uri = await open(
      s,
      path.join(fixtureRoot, 'templates/components/ProductSearch.html.twig'),
      'twig',
      '<b data-action="click->"></b>\n<i data-model="query" data-hello-target=""></i>\n<b data-live-action-param=""></b>',
    );
    expect(await completionLabels(s, uri, 0, 23)).toEqual(expect.arrayContaining(['live#action', 'hello#greet']));
    expect(await completionLabels(s, uri, 1, 41)).toEqual(['name', 'output']);
    expect(await completionLabels(s, uri, 2, 27)).toEqual(['save', 'select']);
    const def = await s.connection.sendRequest(DefinitionRequest.type, { textDocument: { uri }, position: { line: 1, character: 17 } });
    const links = (Array.isArray(def) ? def : []) as Array<{ targetUri: string }>;
    expect(links.map((l) => path.basename(uriToPath(l.targetUri)))).toEqual(['ProductSearch.php']);
    const hover = await s.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 1, character: 17 } });
    expect((hover?.contents as MarkupContent).value).toContain('ProductSearch::$query');
  });
});

describe('serveur LSP : autres contextes Symfony (jalon 10)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('%env()%, rôles, assets, Stimulus et événements : complétion et définition', async () => {
    const s = startServer();
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Security roles and events indexed: \d+ roles, \d+ events/);
    await s.waitForLog(/Indexing complete/);
    const twig = await open(
      s,
      path.join(fixtureRoot, 'templates/home/smoke-contexts.html.twig'),
      'twig',
      "{{ asset('') }}\n{{ is_granted('') }}\n<div {{ stimulus_controller('') }}>",
    );
    expect(await completionLabels(s, twig, 0, 10)).toEqual(expect.arrayContaining(['images/logo.svg', 'robots.txt']));
    expect(await completionLabels(s, twig, 1, 15)).toEqual(expect.arrayContaining(['ROLE_ADMIN', 'POST_EDIT']));
    expect(await completionLabels(s, twig, 2, 29)).toEqual(['admin--user-list', 'hello']);

    const yaml = await open(s, path.join(fixtureRoot, 'config/packages/smoke.yaml'), 'yaml', "framework:\n    secret: '%env()%'");
    expect(await completionLabels(s, yaml, 1, 18)).toEqual(expect.arrayContaining(['APP_SECRET', 'SHOP_NAME', 'resolve:']));

    const php = await open(
      s,
      path.join(fixtureRoot, 'src/EventListener/SmokeListener.php'),
      'php',
      "<?php\nclass A\n{\n    #[AsEventListener(event: 'shop.order_placed')]\n    public function on(): void {}\n}",
    );
    expect(await completionLabels(s, php, 3, 30)).toEqual(expect.arrayContaining(['kernel.request', 'shop.order_placed']));
    const def = await s.connection.sendRequest(DefinitionRequest.type, { textDocument: { uri: php }, position: { line: 3, character: 35 } });
    const links = (Array.isArray(def) ? def : []) as Array<{ targetUri: string }>;
    expect(links.map((l) => path.relative(fixtureRoot, uriToPath(l.targetUri)).split(path.sep).join('/'))).toEqual(['src/Event/ShopEvents.php']);
  });
});

describe('serveur LSP : dépréciations, URL → route, implémentation injectée (jalon 12)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  const rel = (uri: string) => path.relative(fixtureRoot, uriToPath(uri)).split(path.sep).join('/');
  // XML figé (chemins /app, comme sous Docker) : son journal containerDeprecations.log est à côté.
  const settings = { executor: 'local', containerXmlPath: path.join(serverRoot, 'test/data/container.xml') };

  it('dépréciations : diagnostics dans le projet et commande symfony.deprecations', async () => {
    const s = startServer(settings);
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Container deprecations: 4 \(3 located in the project\)/);
    const file = path.join(fixtureRoot, 'src/Security/Voter/PostVoter.php');
    const uri = await open(s, file, 'php', readFileSync(file, 'utf8'));
    const diagnostics = await s.waitForDiagnostics(uri, (d) => d.some((x) => x.code === 'deprecation'));
    const deprecation = diagnostics.find((d) => d.code === 'deprecation')!;
    expect(deprecation.range.start).toEqual({ line: 18, character: 23 });
    expect(deprecation.tags).toEqual([2]); // DiagnosticTag.Deprecated

    const items = (await s.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.deprecations', arguments: [] })) as Array<{
      kind: string;
      uri?: string;
    }>;
    expect(items.map((i) => [i.kind, i.uri ? rel(i.uri) : null])).toEqual([
      ['class', 'src/Security/Voter/PostVoter.php'],
      ['config', 'config/packages/framework.yaml'],
      ['config', 'config/packages/doctrine.yaml'],
      ['unlocated', null],
    ]);
    const status = (await s.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.status', arguments: [] })) as string;
    expect(status).toContain('4 dépréciation(s) à la compilation du conteneur');
  });

  it('commande symfony.matchUrl : routes dans l’ordre, emplacement du contrôleur', async () => {
    const s = startServer(settings);
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Routes indexed: \d+ routes/);
    const result = (await s.connection.sendRequest(ExecuteCommandRequest.type, {
      command: 'symfony.matchUrl',
      arguments: ['https://localhost:8000/blog/42/edit?draft=1'],
    })) as { path: string; matches: Array<{ name: string; params: Record<string, string>; uri?: string; range?: { start: unknown } }> };
    expect(result.path).toBe('/blog/42/edit');
    expect(result.matches.map((m) => [m.name, m.params])).toEqual([['blog_app_blog_edit', { id: '42' }]]);
    expect(rel(result.matches[0]!.uri!)).toBe('src/Controller/BlogController.php');

    const refused = await s.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.matchUrl', arguments: ['mailto:a@b.c'] });
    expect(refused).toEqual({ matches: [] });
  });

  it('implémentation et survol d’un paramètre typé par une interface', async () => {
    const s = startServer(settings);
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Services indexed: \d+ services, \d+ parameters \(container XML/);
    await s.waitForLog(/Routes indexed/); // le localisateur de classes est prêt
    const file = path.join(fixtureRoot, 'src/Notification/OrderNotifier.php');
    const uri = await open(s, file, 'php', readFileSync(file, 'utf8'));
    const position = { line: 11, character: 30 }; // NotifierInterface $smsNotifier
    const impl = await s.connection.sendRequest(ImplementationRequest.type, { textDocument: { uri }, position });
    const links = (Array.isArray(impl) ? impl : []) as Array<{ uri?: string; targetUri?: string }>;
    expect(links.map((l) => rel(l.targetUri ?? l.uri!))).toEqual(['src/Notification/SmsNotifier.php']);
    const hover = await s.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position });
    expect((hover?.contents as MarkupContent).value).toContain('**Service injecté** : `App\\Notification\\SmsNotifier`');
  });
});

describe('serveur LSP : qui peut accéder à cette page ? (jalon 13)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('CodeLens d’accès sous ceux des routes, survol d’un rôle', async () => {
    const s = startServer();
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Security roles and events indexed/);
    await s.waitForLog(/Indexing complete/);
    const file = path.join(fixtureRoot, 'src/Controller/Admin/DashboardController.php');
    const uri = await open(s, file, 'php', readFileSync(file, 'utf8'));
    const lenses = await s.connection.sendRequest(CodeLensRequest.type, { textDocument: { uri } });
    expect((lenses ?? []).map((l) => [l.range.start.line, l.command?.title])).toEqual([
      [11, 'GET /admin · admin_dashboard · 1 usage'],
      [11, '🔒 ROLE_ADMIN · pare-feu main'],
    ]);
    const hover = await s.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 13, character: 20 } });
    expect((hover?.contents as MarkupContent).value).toContain('Accordé aussi à : `ROLE_SUPER_ADMIN`');
  });
});

describe('serveur LSP : gestionnaire de traductions (jalon 14)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('commandes symfony.translationTable et symfony.setTranslation (modification appliquée par le client)', async () => {
    const s = startServer();
    session = s;
    const applied: ApplyWorkspaceEditParams[] = [];
    s.connection.onRequest(ApplyWorkspaceEditRequest.type, (params) => {
      applied.push(params);
      return { applied: true };
    });
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Translations indexed/);
    await s.waitForLog(/Indexing complete/);

    type Table = { root: string; locales: string[]; domains: Array<{ domain: string; rows: Array<{ key: string; usages: unknown[]; cells: Record<string, { value: string }> }> }> };
    const [table] = (await s.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.translationTable', arguments: [] })) as Table[];
    expect(table!.locales).toEqual(['fr', 'en']);
    expect(table!.domains.map((d) => d.domain)).toEqual(['admin', 'emails', 'messages']);
    const title = table!.domains.find((d) => d.domain === 'messages')!.rows.find((r) => r.key === 'home.title')!;
    expect(title.cells.fr?.value).toBe('Bienvenue');
    expect(title.usages).toHaveLength(2); // WelcomeMessage.php, admin/dashboard.html.twig

    const result = await s.connection.sendRequest(ExecuteCommandRequest.type, {
      command: 'symfony.setTranslation',
      arguments: [{ project: table!.root, domain: 'messages', locale: 'fr', key: 'home.title', value: 'Accueil' }],
    });
    const uri = pathToUri(path.join(fixtureRoot, 'translations', 'messages.fr.yaml'));
    expect(result).toEqual({ applied: true, uri, created: false });
    expect(applied.map((p) => p.edit.changes)).toEqual([
      { [uri]: [{ range: { start: { line: 1, character: 11 }, end: { line: 1, character: 20 } }, newText: 'Accueil' }] },
    ]);
  });
});

describe('serveur LSP : clés de configuration (jalon 15)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('complétion, survol et option inconnue dans config/packages/ (config/reference.php)', async () => {
    const s = startServer();
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Config reference indexed: 7 extensions \(reference\)/);
    const file = path.join(fixtureRoot, 'config/packages/framework.yaml');
    const text = 'framework:\n    secrett: x\n    http_cache:\n        trace_level: short\n    \n';
    const uri = await open(s, file, 'yaml', text);

    const diagnostics = await s.waitForDiagnostics(uri, (d) => d.some((x) => x.code === 'config-unknown-option'));
    expect(diagnostics.filter((d) => d.code === 'config-unknown-option').map((d) => d.message)).toEqual([
      'Option inconnue « secrett » sous « framework » : vouliez-vous dire « secret » ?',
    ]);
    const completion = await s.connection.sendRequest(CompletionRequest.type, { textDocument: { uri }, position: { line: 4, character: 4 } });
    const items = Array.isArray(completion) ? completion : (completion?.items ?? []);
    expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(['http_method_override', 'router', 'session']));
    expect(items.map((i) => i.label)).not.toContain('http_cache');
    const hover = await s.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 3, character: 12 } });
    expect((hover?.contents as MarkupContent).value).toContain('Valeurs : `none`, `short`, `full`');
  });
});

describe('serveur LSP : propriétés des objets dans Twig (jalon 16)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('complétion après `.`, survol et définition (type transmis par le contrôleur)', async () => {
    const s = startServer();
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Doctrine entities indexed/);
    await s.waitForLog(/Indexing complete/);
    const file = path.join(fixtureRoot, 'templates/shop/show.html.twig');
    const original = readFileSync(file, 'utf8');
    const text = original.replace('{% endblock %}', '{{ product.category. }}\n{% endblock %}');
    const uri = await open(s, file, 'twig', text);
    const line = text.split('\n').findIndex((l) => l.includes('{{ product.category. }}'));
    expect(await completionLabels(s, uri, line, '{{ product.category.'.length)).toEqual(['name', 'products']);

    const hover = await s.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line, character: 14 } });
    expect((hover?.contents as MarkupContent).value).toContain('public function getCategory(): ?Category');
    const def = await s.connection.sendRequest(DefinitionRequest.type, { textDocument: { uri }, position: { line, character: 14 } });
    const links = (Array.isArray(def) ? def : []) as Array<{ targetUri: string }>;
    expect(links.map((l) => path.relative(fixtureRoot, uriToPath(l.targetUri)).split(path.sep).join('/'))).toEqual(['src/Entity/Product.php']);
  });
});

describe('serveur LSP : confort au quotidien (jalon 17)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  const rel = (uri: string) => path.relative(fixtureRoot, uriToPath(uri)).split(path.sep).join('/');
  const settings = { executor: 'local', containerXmlPath: path.join(serverRoot, 'test/data/container.xml') };

  it('renommage, symboles, inlay hints, survol, filtre inconnu et « rendu par »', async () => {
    const s = startServer(settings);
    session = s;
    await initialize(s, fixtureRoot);
    await s.waitForLog(/Twig indexed/);
    await s.waitForLog(/Indexing complete/);
    const text = ["{{ 'home.title'|trans }} {{ path('app_home') }}", '{{ 1999|price }} {{ 1999|pricee }}'].join('\n');
    const uri = await open(s, path.join(fixtureRoot, 'templates/m17.html.twig'), 'twig', text);

    // Inlay hints : traduction (actif par défaut), pas de chemin de route (inactif par défaut).
    const hints = await s.connection.sendRequest(InlayHintRequest.type, {
      textDocument: { uri },
      range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
    });
    expect((hints ?? []).map((h) => h.label)).toEqual(['Bienvenue']);

    // Survol d'un filtre du projet.
    const hover = await s.connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position: { line: 1, character: 10 } });
    expect((hover?.contents as MarkupContent).value).toContain("price(currency = 'EUR')");

    // Filtre inconnu : seulement avec un index Twig complet (vendor/ installé).
    if (fixtureVendor) {
      const diagnostics = await s.waitForDiagnostics(uri, (d) => d.some((x) => x.code === 'twig-unknown-filter'));
      expect(diagnostics.filter((x) => x.code === 'twig-unknown-filter').map((x) => x.message)).toEqual(['Filtre Twig inconnu : « pricee »']);
    }

    // Symboles du workspace.
    const symbols = await s.connection.sendRequest(WorkspaceSymbolRequest.type, { query: 'app_home' });
    expect((symbols ?? []).some((x) => x.name === 'app_home' && (x as { containerName?: string }).containerName === 'route · /')).toBe(true);

    // Renommer une route depuis un usage : déclaration (#[Route]) et usages.
    const at = { line: 0, character: "{{ 'home.title'|trans }} {{ path('app_".length };
    const prepared = await s.connection.sendRequest(PrepareRenameRequest.type, { textDocument: { uri }, position: at });
    expect(prepared).toMatchObject({ placeholder: 'app_home' });
    const edit = (await s.connection.sendRequest(RenameRequest.type, { textDocument: { uri }, position: at, newName: 'app_start' })) as WorkspaceEdit;
    const files = Object.keys(edit.changes ?? {}).map(rel).sort();
    expect(files).toContain('src/Controller/HomeController.php');
    expect(files).toContain('templates/m17.html.twig');

    // CodeLens « rendu par » en tête d'un template.
    const aboutUri = await open(s, path.join(fixtureRoot, 'templates/home/about.html.twig'), 'twig', readFileSync(path.join(fixtureRoot, 'templates/home/about.html.twig'), 'utf8'));
    const lenses = await s.connection.sendRequest(CodeLensRequest.type, { textDocument: { uri: aboutUri } });
    expect((lenses ?? []).map((l) => l.command?.title)).toContain('rendu par HomeController::about · GET /about');
  });
});

describe('serveur LSP : diagnostic de la configuration (jalon 18)', () => {
  let session: Session | undefined;
  afterEach(async () => {
    if (!session) return;
    const { connection, child } = session;
    session = undefined;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 2000));
      await Promise.race([connection.sendRequest(ShutdownRequest.type), timeout]);
      await connection.sendNotification(ExitNotification.type);
    } catch {
      // le processus a peut-être déjà quitté
    }
    connection.dispose();
    child.kill();
  });

  it('commande symfony.diagnose : rapport Markdown avec le test de la console', async () => {
    const s = startServer({ ...fakeConsoleSettings, containerXmlPath: path.join(serverRoot, 'test/data/container.xml') });
    session = s;
    await initialize(s, fixtureRoot, { workspaceTrusted: true });
    await s.waitForLog(/Indexing complete/);
    const report = (await s.connection.sendRequest(ExecuteCommandRequest.type, { command: 'symfony.diagnose', arguments: [] })) as string;
    expect(report).toContain('# Diagnostic Compass for Symfony');
    expect(report).toContain(`## ${fixtureRoot}`);
    expect(report).toContain('Symfony 7.4.0 (env: dev, debug: true)');
    // XML figé compilé dans /app (comme sous Docker) avec l'exécuteur local : conseil Docker.
    expect(report).toContain('Le conteneur a été compilé dans /app (Docker ?)');
  });
});

async function waitForLabels(s: Session, uri: string, ok: (labels: string[]) => boolean): Promise<string[]> {
  const started = Date.now();
  for (;;) {
    const labels = await completionLabels(s, uri, 0, 12);
    if (ok(labels) || Date.now() - started > 5000) return labels;
    await new Promise((r) => setTimeout(r, 50));
  }
}
