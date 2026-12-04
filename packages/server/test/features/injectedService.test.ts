import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MarkupContent } from 'vscode-languageserver';
import { injectedImplementation, injectedServiceAt, injectedServiceHover } from '../../src/features/injectedService';
import type { ServiceContext } from '../../src/features/serviceReferences';
import { ServiceIndex } from '../../src/index/serviceIndex';
import { pathToUri } from '../../src/project/uri';
import { readComposerInfo } from '../../src/sources/composer';
import { ControllerLocator } from '../../src/sources/routing/controllerLocator';
import { readContainerXml } from '../../src/sources/services/containerXml';
import { loadStaticServices } from '../../src/sources/services/staticServices';
import { doc, fixtureRoot, serverRoot, testParsers, withCursor } from '../helpers';

const ORDER_NOTIFIER = 'src/Notification/OrderNotifier.php';
const orderNotifierText = readFileSync(path.join(fixtureRoot, ORDER_NOTIFIER), 'utf8');

let withContainer: ServiceContext;
let staticOnly: ServiceContext;
beforeAll(async () => {
  const parsers = await testParsers();
  const locator = new ControllerLocator(parsers, (await readComposerInfo(fixtureRoot)).psr4);
  const staticData = await loadStaticServices(fixtureRoot);
  const base = { parsers, projectRoot: fixtureRoot, locateClass: (c: string) => locator.locateClass(c) };
  withContainer = {
    ...base,
    services: ServiceIndex.merge({ container: await readContainerXml(path.join(serverRoot, 'test/data/container.xml')), staticData }),
  };
  staticOnly = { ...base, services: ServiceIndex.merge({ staticData }) };
});

/** Curseur placé dans le fichier OrderNotifier de la fixture, à la Nième occurrence de `needle`. */
async function inOrderNotifier(needle: string, occurrence = 1) {
  let offset = -1;
  for (let i = 0; i < occurrence; i++) offset = orderNotifierText.indexOf(needle, offset + 1);
  if (offset < 0) throw new Error(`${needle} absent`);
  const cursor = offset + 2;
  return at(ORDER_NOTIFIER, `${orderNotifierText.slice(0, cursor)}|${orderNotifierText.slice(cursor)}`);
}

async function at(fileName: string, code: string) {
  const { text, position } = withCursor(code);
  return { d: await doc(fileName, text), position };
}

function summary(found: Awaited<ReturnType<typeof injectedServiceAt>>) {
  return found ? [found.class, found.via, found.serviceId] : null;
}

describe('service injecté (XML du conteneur : arguments compilés)', () => {
  it.each([
    ['NotifierInterface $notifier', 1, 'App\\Notification\\EmailNotifier'],
    ['$notifier', 1, 'App\\Notification\\EmailNotifier'],
    ['NotifierInterface $smsNotifier', 1, 'App\\Notification\\SmsNotifier'],
    ['NotifierInterface $urgent', 1, 'App\\Notification\\SmsNotifier'],
  ])('%s', async (needle, occurrence, expected) => {
    const { d, position } = await inOrderNotifier(needle, occurrence);
    expect(summary(injectedServiceAt(withContainer, d, position))).toEqual([expected, 'argument', expected]);
  });
});

describe('service injecté (alias, sans arguments compilés)', () => {
  it.each([
    ['NotifierInterface $notifier', ['App\\Notification\\EmailNotifier', 'alias', 'App\\Notification\\NotifierInterface']],
    ['NotifierInterface $smsNotifier', ['App\\Notification\\SmsNotifier', 'named-alias', 'App\\Notification\\NotifierInterface $smsNotifier']],
    ['NotifierInterface $urgent', ['App\\Notification\\SmsNotifier', 'target', 'App\\Notification\\NotifierInterface $smsNotifier']],
  ])('config statique seule : %s', async (needle, expected) => {
    const { d, position } = await inOrderNotifier(needle);
    expect(summary(injectedServiceAt(staticOnly, d, position))).toEqual(expected);
  });

  const header = '<?php\nnamespace App\\Controller;\nuse App\\Notification\\NotifierInterface;\nuse Symfony\\Component\\DependencyInjection\\Attribute\\Autowire;\nuse Symfony\\Component\\String\\Slugger\\SluggerInterface;\n';

  it.each([
    // Action de contrôleur : résolue à l'exécution (pas d'arguments compilés), alias du conteneur.
    ['class C { public function index(Notifier|Interface $notifier) {} }', ['App\\Notification\\EmailNotifier', 'alias']],
    ['class C { public function index(?Notifier|Interface $smsNotifier = null) {} }', ['App\\Notification\\SmsNotifier', 'named-alias']],
    [
      "class C { public function __construct(#[Autowire(service: 'App\\Notification\\SmsNotifier')] private Notifier|Interface $n) {} }",
      ['App\\Notification\\SmsNotifier', 'autowire'],
    ],
    ['class C { public function __construct(private Slugger|Interface $slugger) {} }', ['Symfony\\Component\\String\\Slugger\\AsciiSlugger', 'alias']],
  ])('%s', async (code, expected) => {
    const { d, position } = await at('src/Controller/X.php', header + code);
    expect(summary(injectedServiceAt(withContainer, d, position))?.slice(0, 2)).toEqual(expected);
  });

  it.each([
    ['class C { public function __construct(private \\App\\Service\\Mai|ler $m) {} }'], // classe concrète : rien à ajouter
    ['class C { public function __construct(private str|ing $s) {} }'],
    ['class C { public function __construct(private Unknown|Interface $u) {} }'],
    ['class C { public function a() { $x = new Notifier|Interface(); } }'],
    ['function f(Notifier|Interface $notifier) {}'],
  ])('hors contexte : %s', async (code) => {
    const { d, position } = await at('src/Controller/X.php', header + code);
    expect(injectedServiceAt(withContainer, d, position)).toBeNull();
  });
});

describe('aller à l’implémentation et survol', () => {
  it('implémentation : classe du service injecté', async () => {
    const { d, position } = await inOrderNotifier('NotifierInterface $smsNotifier');
    const links = await injectedImplementation(withContainer, d, position);
    expect(links).toHaveLength(1);
    expect(links![0]!.targetUri).toBe(pathToUri(path.join(fixtureRoot, 'src/Notification/SmsNotifier.php')));
    expect(links![0]!.targetSelectionRange.start).toEqual({ line: 4, character: 12 });
    expect(links![0]!.originSelectionRange).toEqual({ start: { line: 11, character: 25 }, end: { line: 11, character: 42 } });
  });

  it('survol : classe et origine de l’injection', async () => {
    const { d, position } = await inOrderNotifier('NotifierInterface $urgent');
    const hover = injectedServiceHover(staticOnly, d, position);
    const value = (hover?.contents as MarkupContent).value;
    expect(value).toContain('`App\\Notification\\SmsNotifier`');
    expect(value).toContain("#[Target('smsNotifier')]");
    expect(value).toContain('`App\\Notification\\NotifierInterface $smsNotifier`');
  });
});
