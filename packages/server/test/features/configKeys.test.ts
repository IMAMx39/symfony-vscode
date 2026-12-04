import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { type CompletionItem, CompletionItemTag, type MarkupContent, type TextEdit } from 'vscode-languageserver';
import { type ConfigKeyContext, configDiagnostics, configKeyCompletion, configKeyDefinition, configKeyHover } from '../../src/features/configKeys';
import { builtinConfigReference, loadConfigReference } from '../../src/sources/config/configReference';
import type { ConfigReference } from '../../src/sources/config/configTree';
import { doc, fixtureRoot, withCursor } from '../helpers';

let reference: ConfigReference;
beforeAll(async () => {
  reference = await loadConfigReference(fixtureRoot);
});
const ctx = (config = reference): ConfigKeyContext => ({ projectRoot: fixtureRoot, config });

async function complete(textWithCursor: string, file = 'config/packages/test.yaml'): Promise<CompletionItem[] | null> {
  const { text, position } = withCursor(textWithCursor);
  return configKeyCompletion(ctx(), await doc(file, text), position);
}
const labels = async (textWithCursor: string) => (await complete(textWithCursor))?.map((i) => i.label) ?? null;

describe('complétion des clés de configuration', () => {
  it('racine : extensions, blocs when@, imports/parameters/services', async () => {
    const root = await labels('|');
    expect(root).toEqual(expect.arrayContaining(['framework', 'twig', 'doctrine', 'security', 'stimulus', 'when@dev', 'when@prod', 'when@test', 'parameters']));
    expect(await labels('when@dev:\n    |')).toEqual(expect.arrayContaining(['framework', 'security']));
    expect(await labels('when@dev:\n    |')).not.toContain('when@prod');
  });

  it('options d’une extension, sans celles déjà écrites', async () => {
    const items = (await complete('framework:\n    secret: x\n    |'))!;
    const names = items.map((i) => i.label);
    expect(names).toContain('http_method_override');
    expect(names).not.toContain('secret');
    const item = items.find((i) => i.label === 'http_method_override')!;
    expect(item.detail).toBe('bool · défaut false');
    expect((item.documentation as MarkupContent).value).toContain('Set true to enable support');
    expect(item.textEdit).toEqual({ range: { start: { line: 2, character: 4 }, end: { line: 2, character: 4 } }, newText: 'http_method_override: ' });
    // Option tableau : retour à la ligne indenté.
    expect(items.find((i) => i.label === 'http_cache')?.textEdit?.newText).toBe('http_cache:\n    $0');
    expect(items.find((i) => i.label === 'http_cache')?.insertTextFormat).toBe(2);
  });

  it('clé en cours de frappe remplacée ; options dépréciées marquées', async () => {
    const items = (await complete('framework:\n    router:\n        cache|'))!;
    const item = items.find((i) => i.label === 'cache_dir')!;
    expect((item.textEdit as TextEdit).range).toEqual({ start: { line: 2, character: 8 }, end: { line: 2, character: 13 } });
    expect(item.tags).toEqual([CompletionItemTag.Deprecated]);
  });

  it('options imbriquées, blocs when@, prototypes (firewalls.<nom>) et listes (access_control)', async () => {
    expect(await labels('framework:\n    http_cache:\n        |')).toEqual(expect.arrayContaining(['enabled', 'trace_level', 'default_ttl']));
    expect(await labels('when@prod:\n    framework:\n        |')).toContain('http_method_override');
    expect(await labels('security:\n    firewalls:\n        main:\n            lazy: true\n            |')).toEqual(
      expect.arrayContaining(['pattern', 'form_login', 'logout']),
    );
    expect(await labels('security:\n    firewalls:\n        |')).toBeNull(); // nom libre
    expect(await labels('security:\n    access_control:\n        - { path: ^/a }\n        - |')).toEqual(expect.arrayContaining(['path', 'roles']));
    const inItem = await labels('security:\n    access_control:\n        - path: ^/admin\n          |');
    expect(inItem).toContain('roles');
    expect(inItem).not.toContain('path');
  });

  it('valeurs : énumération, booléens', async () => {
    expect(await labels('framework:\n    http_cache:\n        trace_level: |')).toEqual(['none', 'short', 'full']);
    expect(await labels('framework:\n    test: |')).toEqual(['true', 'false']);
    expect(await labels("framework:\n    http_cache:\n        trace_level: 'sh|")).toEqual(['none', 'short', 'full']);
  });

  it('hors de config/packages/ : rien', async () => {
    const { text, position } = withCursor('framework:\n    |');
    expect(configKeyCompletion(ctx(), await doc('config/services.yaml', text), position)).toBeNull();
  });
});

describe('survol et définition d’une clé', () => {
  it('chemin, type, défaut, documentation, source', async () => {
    const { text, position } = withCursor('when@dev:\n    framework:\n        http_method_o|verride: true\n');
    const hover = configKeyHover(ctx(), await doc('config/packages/framework.yaml', text), position)!;
    const value = (hover.contents as MarkupContent).value;
    expect(value).toContain('**framework.http_method_override**');
    expect(value).toContain('`bool` · défaut `false`');
    expect(value).toContain('Set true to enable support');
    expect(value).toContain('config/reference.php');
    expect(hover.range).toEqual({ start: { line: 2, character: 8 }, end: { line: 2, character: 28 } });
  });

  it('valeurs autorisées, dépréciation, prototype', async () => {
    const hover = async (t: string) => {
      const { text, position } = withCursor(t);
      return (configKeyHover(ctx(), await doc('config/packages/x.yaml', text), position)!.contents as MarkupContent).value;
    };
    expect(await hover('framework:\n    http_cache:\n        trace_l|evel: short')).toContain('Valeurs : `none`, `short`, `full`');
    expect(await hover('framework:\n    router:\n        cache_d|ir: x')).toContain('⚠ Dépréciée');
    expect(await hover('security:\n    firewalls:\n        main:\n            patt|ern: ^/')).toContain('**security.firewalls.main.pattern**');
  });

  it('définition : ligne de l’option dans config/reference.php', async () => {
    const { text, position } = withCursor('framework:\n    http_method_o|verride: true\n');
    const [link] = configKeyDefinition(ctx(), await doc('config/packages/framework.yaml', text), position)!;
    expect(link!.targetUri).toMatch(/config\/reference\.php$/);
    expect(link!.targetRange.start).toEqual({ line: 129, character: 7 });
  });
});

describe('diagnostic « option inconnue »', () => {
  const yaml = [
    'framework:',
    '    secrett: x',
    '    http-method-override: true',
    '    http_cache:',
    '        enabld: true',
    'security:',
    '    firewalls:',
    '        main:',
    '            patern: ^/',
    '    access_control:',
    '        - { path: ^/a, rols: [ROLE_A] }',
    'when@prod:',
    '    framework:',
    '        foo: 1',
    '    sentry:',
    '        dsn: x',
    'unknown_extension:',
    '    x: 1',
    'twig:',
    '    globals:',
    '        g: { anything: 1 }',
    '    paths:',
    '        a: b',
    'parameters:',
    '    anything: 1',
    '',
  ].join('\n');

  it('options inconnues signalées (avec suggestion), le reste non', async () => {
    const diagnostics = configDiagnostics(ctx(), await doc('config/packages/test.yaml', yaml));
    expect(diagnostics.map((d) => [d.range.start.line, d.range.start.character, d.message])).toEqual([
      [1, 4, 'Option inconnue « secrett » sous « framework » : vouliez-vous dire « secret » ?'],
      [4, 8, 'Option inconnue « enabld » sous « framework.http_cache » : vouliez-vous dire « enabled » ?'],
      [8, 12, 'Option inconnue « patern » sous « security.firewalls.main » : vouliez-vous dire « pattern » ?'],
      [10, 23, 'Option inconnue « rols » sous « security.access_control » : vouliez-vous dire « roles » ?'],
      [13, 8, 'Option inconnue « foo » sous « framework »'],
    ]);
    expect(diagnostics[0]).toMatchObject({ severity: 2, source: 'symfony', code: 'config-unknown-option' });
  });

  it('source non fiable (table embarquée) : aucun diagnostic', async () => {
    expect(configDiagnostics(ctx(builtinConfigReference()), await doc('config/packages/test.yaml', yaml))).toEqual([]);
  });

  it('aucun faux positif sur la configuration de la fixture', async () => {
    const dir = path.join(fixtureRoot, 'config/packages');
    for (const file of readdirSync(dir)) {
      const d = await doc(`config/packages/${file}`, readFileSync(path.join(dir, file), 'utf8'));
      expect(configDiagnostics(ctx(), d), file).toEqual([]);
    }
  });
});

describe('complétion dans un élément de liste', () => {
  it('les clés des autres éléments ne sont pas exclues', async () => {
    const names = await labels('security:\n    access_control:\n        - path: ^/a\n          |\n        - roles: ROLE_B\n');
    expect(names).toContain('roles');
    expect(names).not.toContain('path');
  });
});

describe('diagnostic : formes acceptées par la normalisation de Symfony', () => {
  it('singulier d’une liste (fixXmlConfig) et éléments implicites d’un nœud activable (rate_limiter, lock…)', async () => {
    const yaml = [
      'framework:',
      '    cache:',
      '        pools:',
      '            doctrine.result_cache_pool:',
      '                adapter: cache.app',
      '    rate_limiter:',
      '        anonymous_api:',
      "            policy: 'fixed_window'",
      '            limit: 5',
      '        login:',
      '            polcy: x',
      '    lock: flock',
      '',
    ].join('\n');
    const diagnostics = configDiagnostics(ctx(), await doc('config/packages/test.yaml', yaml));
    expect(diagnostics.map((d) => [d.range.start.line, d.message])).toEqual([
      [10, 'Option inconnue « polcy » sous « framework.rate_limiter.login » : vouliez-vous dire « policy » ?'],
    ]);
  });
});
