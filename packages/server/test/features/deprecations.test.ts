import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DiagnosticSeverity, DiagnosticTag } from 'vscode-languageserver';
import { deprecationDiagnostics } from '../../src/features/deprecations';
import { DeprecationIndex, type DeprecationSources } from '../../src/index/deprecationIndex';
import { inferContainerRoot, toLocalPath } from '../../src/project/containerPaths';
import { readComposerInfo } from '../../src/sources/composer';
import { type LoggedDeprecation, deprecationLogFor, parseDeprecationLog } from '../../src/sources/deprecations/deprecationLog';
import { ControllerLocator } from '../../src/sources/routing/controllerLocator';
import { fixtureRoot, serverRoot, testParsers } from '../helpers';

const LOG = path.join(serverRoot, 'test/data/containerDeprecations.log');
const at = (...segments: string[]) => path.join(fixtureRoot, ...segments);

/** Plage d'une ligne sans son indentation (0-based). */
function trimmedLine(file: string, line: number) {
  const text = readFileSync(file, 'utf8').split(/\r?\n/)[line]!.trimEnd();
  const start = text.length - text.trimStart().length;
  return { start: { line, character: start }, end: { line, character: text.length } };
}

let sources: DeprecationSources;
beforeAll(async () => {
  const locator = new ControllerLocator(await testParsers(), (await readComposerInfo(fixtureRoot)).psr4);
  sources = {
    projectRoot: fixtureRoot,
    dockerWorkdir: '',
    locate: (cls, method) => (method ? locator.locate(`${cls}::${method}`) : locator.locateClass(cls)),
    readText: (file) => readFile(file, 'utf8'),
  };
});

/** Sérialisation PHP minimale (tests) : chaînes, entiers, tableaux. */
function serialize(value: unknown): string {
  if (typeof value === 'number') return `i:${value};`;
  if (typeof value === 'string') return `s:${Buffer.byteLength(value)}:"${value}";`;
  if (Array.isArray(value)) return `a:${value.length}:{${value.map((v, i) => `i:${i};${serialize(v)}`).join('')}}`;
  const entries = Object.entries(value as Record<string, unknown>);
  return `a:${entries.length}:{${entries.map(([k, v]) => `${serialize(k)}${serialize(v)}`).join('')}}`;
}

function logged(partial: Partial<LoggedDeprecation> & { message: string }): Record<string, unknown> {
  return { type: 16384, file: '/app/vendor/x/y.php', line: 1, trace: [], count: 1, ...partial };
}

describe('journal des dépréciations', () => {
  it('lit le journal figé de la fixture (4 entrées)', () => {
    const entries = parseDeprecationLog(readFileSync(LOG));
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({
      message: expect.stringContaining('PostVoter::voteOnAttribute()'),
      file: '/app/vendor/symfony/error-handler/DebugClassLoader.php',
      line: 363,
      count: 1,
    });
    expect(entries[0]!.trace[0]).toMatchObject({ function: 'class_exists', line: 76 });
    expect(entries[1]!.count).toBe(2);
  });

  it('nom du journal à côté du XML du conteneur', () => {
    expect(deprecationLogFor(path.join('var', 'cache', 'dev', 'App_KernelDevDebugContainer.xml'))).toBe(
      path.join('var', 'cache', 'dev', 'App_KernelDevDebugContainerDeprecations.log'),
    );
  });

  it('journal illisible : liste vide', () => {
    expect(parseDeprecationLog('pas du PHP')).toEqual([]);
    expect(parseDeprecationLog('a:1:{i:0;s:1:"x";}')).toEqual([]);
  });
});

describe('chemins du conteneur (Docker)', () => {
  it('racine du projet dans le conteneur déduite des chemins vendor/', () => {
    expect(inferContainerRoot(['/var/www/html/vendor/symfony/a.php', '/var/www/html/src/B.php', 'C:\\x\\vendor\\y.php'])).toBe('/var/www/html');
    expect(inferContainerRoot(['/srv/src/X.php'])).toBeUndefined();
  });

  it.each([
    ['/app/src/Service/Mailer.php', '/app', at('src/Service/Mailer.php')],
    ['/app/src/Service/Mailer.php', undefined, '/app/src/Service/Mailer.php'],
    [at('src/Kernel.php'), '/app', at('src/Kernel.php')],
  ])('%s (racine %s)', (file, containerRoot, expected) => {
    expect(toLocalPath(file, fixtureRoot, containerRoot)).toBe(expected);
  });
});

describe('emplacements des dépréciations', () => {
  let index: DeprecationIndex;
  beforeAll(async () => {
    index = await DeprecationIndex.build(parseDeprecationLog(readFileSync(LOG)), sources);
  });

  it('méthode de classe citée dans le message (DebugClassLoader)', () => {
    const [entry] = index.forFile(at('src/Security/Voter/PostVoter.php'));
    expect(entry).toMatchObject({ kind: 'class', location: { range: { start: { line: 18, character: 23 }, end: { line: 18, character: 38 } } } });
  });

  it('option de configuration absente : clé racine du fichier', () => {
    const [entry] = index.forFile(at('config/packages/framework.yaml'));
    expect(entry).toMatchObject({ kind: 'config', count: 2, location: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } } } });
    expect(entry!.message).toContain('with_constructor_extractor');
  });

  it('option de configuration présente : clé exacte (segments implicites sautés)', () => {
    // doctrine.orm.entity_managers.default.mappings.App.alias → doctrine > orm > mappings > App > alias
    const [entry] = index.forFile(at('config/packages/doctrine.yaml'));
    expect(entry).toMatchObject({ kind: 'config', location: { range: { start: { line: 10, character: 16 }, end: { line: 10, character: 21 } } } });
  });

  it('sans emplacement dans le projet : listée seulement', () => {
    const unlocated = index.all().filter((e) => e.kind === 'unlocated');
    expect(unlocated.map((e) => e.message)).toEqual([expect.stringContaining('XML configuration format is deprecated')]);
    expect(index.size).toBe(4);
  });

  it('fichier du projet (chemin Docker), puis appelant (trace) si le déclencheur est dans vendor/', async () => {
    const data = serialize([
      logged({ message: 'Direct', file: '/srv/app/src/Service/Mailer.php', line: 12 }),
      logged({ message: 'Appelant', file: '/srv/app/vendor/lib/Old.php', line: 3, trace: [{ file: '/srv/app/src/Service/Mailer.php', line: 7, function: 'old' }] as never }),
    ]);
    const idx = await DeprecationIndex.build(parseDeprecationLog(data), { ...sources, dockerWorkdir: '/srv/app' });
    const entries = idx.forFile(at('src/Service/Mailer.php'));
    expect(entries.map((e) => [e.message, e.kind, e.location?.range])).toEqual([
      ['Direct', 'file', trimmedLine(at('src/Service/Mailer.php'), 11)],
      ['Appelant', 'file', trimmedLine(at('src/Service/Mailer.php'), 6)],
    ]);
  });

  it('classe du projet citée après une classe de vendor/ (méthode de la classe parente)', async () => {
    const message =
      'Method "Symfony\\Component\\Security\\Core\\Authorization\\Voter\\Voter::voteOnAttribute()" might add "bool" as a native return type declaration in the future. Do the same in child class "App\\Security\\Voter\\PostVoter" now to avoid errors or add an explicit @return annotation to suppress this message.';
    const idx = await DeprecationIndex.build(parseDeprecationLog(serialize([logged({ message })])), sources);
    expect(idx.forFile(at('src/Security/Voter/PostVoter.php'))[0]?.location?.range.start).toEqual({ line: 18, character: 23 });
  });

  it('un service cité n’est pas une option de configuration', async () => {
    const message = 'Since doctrine/doctrine-bundle 3.0: The "doctrine.orm.entity_manager.abstract" service is deprecated.';
    const idx = await DeprecationIndex.build(parseDeprecationLog(serialize([logged({ message })])), sources);
    expect(idx.all()[0]?.kind).toBe('unlocated');
  });

  it('nœud enfant : « child node "x" at path "a.b" »', async () => {
    const message = 'The child node "mappings" at path "doctrine.orm" is deprecated.';
    const idx = await DeprecationIndex.build(parseDeprecationLog(serialize([logged({ message })])), sources);
    expect(idx.forFile(at('config/packages/doctrine.yaml'))[0]?.location?.range.start).toEqual({ line: 4, character: 8 });
  });
});

describe('diagnostics', () => {
  it('avertissement « Deprecated » avec le nombre d’occurrences', async () => {
    const index = await DeprecationIndex.build(parseDeprecationLog(readFileSync(LOG)), sources);
    const [diagnostic] = deprecationDiagnostics(index, at('config/packages/framework.yaml'));
    expect(diagnostic).toMatchObject({
      severity: DiagnosticSeverity.Warning,
      tags: [DiagnosticTag.Deprecated],
      source: 'symfony',
      code: 'deprecation',
    });
    expect(diagnostic!.message).toMatch(/^Since symfony\/framework-bundle 7\.3: .* \(×2\)$/);
    expect(deprecationDiagnostics(index, at('src/Kernel.php'))).toEqual([]);
  });
});
