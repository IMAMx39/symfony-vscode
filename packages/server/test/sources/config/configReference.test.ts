import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtinConfigReference, loadConfigReference } from '../../../src/sources/config/configReference';
import { type ConfigNode, childNode, keyPaths, nodeAt } from '../../../src/sources/config/configTree';
import { parseDumpReference, parseExtensionAliases } from '../../../src/sources/config/dumpReference';
import { parseReferenceShapes } from '../../../src/sources/config/referenceShapes';
import { fixtureRoot, serverRoot } from '../../helpers';

const referenceFile = path.join(fixtureRoot, 'config/reference.php');
const extensions = parseReferenceShapes(readFileSync(referenceFile, 'utf8'), referenceFile);
const dumpDir = path.join(serverRoot, 'test/data/dump-reference');
const dump = (alias: string) => parseDumpReference(readFileSync(path.join(dumpDir, `${alias}.yaml`), 'utf8'))!;
const at = (root: ConfigNode | undefined, p: string) => nodeAt(root, p.split('.'));

describe('formes de config/reference.php (Symfony 7.4)', () => {
  it('une entrée par extension (clé racine)', () => {
    expect([...extensions.keys()]).toEqual(['framework', 'twig', 'doctrine', 'twig_component', 'security', 'stimulus', 'live_component']);
  });

  it('types, défaut, documentation et emplacement', () => {
    const node = at(extensions.get('framework'), 'http_method_override')!;
    expect(node).toMatchObject({ types: ['bool'], default: 'false' });
    expect(node.doc).toBe("Set true to enable support for the '_method' request parameter to determine the intended HTTP method on POST requests.");
    expect(node.location).toEqual({ path: referenceFile, line: 129, character: 3 + 4 });
    expect(at(extensions.get('framework'), 'default_locale')).toMatchObject({ types: ['scalar', 'null'], default: '"en"' });
  });

  it('valeurs autorisées, tableaux activables (bool|array), dépréciations', () => {
    expect(at(extensions.get('framework'), 'http_cache.trace_level')?.values).toEqual(['none', 'short', 'full']);
    const form = at(extensions.get('framework'), 'form')!;
    expect(form.types).toEqual(['bool']);
    expect(form.doc).toBe('Form configuration');
    expect([...form.children!.keys()]).toEqual(['enabled', 'csrf_protection']);
    expect(at(extensions.get('framework'), 'router.cache_dir')?.deprecated).toMatch(/^Setting the "framework\.router\.cache_dir/);
  });

  it('prototypes : tableaux à clés libres, listes, clés supplémentaires, nœuds variables', () => {
    const firewalls = at(extensions.get('security'), 'firewalls')!;
    expect(firewalls.prototypeKind).toBe('map');
    expect([...firewalls.prototype!.children!.keys()].slice(0, 3)).toEqual(['pattern', 'host', 'methods']);
    const accessControl = at(extensions.get('security'), 'access_control')!;
    expect(accessControl.prototypeKind).toBe('list');
    expect(accessControl.prototype!.children!.has('roles')).toBe(true);
    expect(at(extensions.get('twig'), 'globals')!.prototype!.extraKeys).toBe(true);
    expect(nodeAt(extensions.get('security'), ['firewalls', 'main', 'form_login', 'login_path'])?.types).toEqual(['scalar', 'null']);
    expect(nodeAt(extensions.get('security'), ['access_control', '[]', 'path'])).toBeDefined();
  });

  it('table de repli embarquée : mêmes extensions que la fixture', () => {
    const builtin = builtinConfigReference();
    expect(builtin.source).toBe('builtin');
    expect(builtin.reliable).toBe(false);
    expect([...builtin.extensions.keys()]).toEqual([...extensions.keys()]);
    expect(at(builtin.extensions.get('framework'), 'http_method_override')?.location).toBeUndefined();
  });
});

describe('config:dump-reference (console)', () => {
  it('ignore les avertissements PHP écrits avant le YAML', () => {
    const yaml = readFileSync(path.join(dumpDir, 'twig.yaml'), 'utf8');
    const warning = '\nWarning: Module "openssl" is already loaded in Unknown on line 0\n';
    expect(parseDumpReference(warning + yaml)).toEqual(parseDumpReference(yaml));
  });

  it('liste des extensions (écrite sur stderr par la commande)', () => {
    const table = [
      'Available registered bundles with their extension alias if available',
      ' --------------------- ----------------- ',
      '  Bundle name           Extension alias  ',
      ' --------------------- ----------------- ',
      '  DoctrineBundle        doctrine         ',
      '  TwigComponentBundle   twig_component   ',
      '  AcmeBundle                             ',
      ' --------------------- ----------------- ',
    ].join('\n');
    expect(parseExtensionAliases(table)).toEqual(['doctrine', 'twig_component']);
  });

  it('valeurs autorisées, dépréciations, défauts, prototypes', () => {
    const { alias, node } = dump('security');
    expect(alias).toBe('security');
    expect(at(node, 'session_fixation_strategy')).toMatchObject({ values: ['none', 'migrate', 'invalidate'], default: 'migrate' });
    expect(at(node, 'hide_user_not_found')?.deprecated).toMatch(/^Since symfony\/security-bundle 7\.3/);
    expect(at(node, 'firewalls')).toMatchObject({ prototypeKind: 'map', required: true });
    expect(at(node, 'access_control')?.prototypeKind).toBe('list');
    expect(at(node, 'access_denied_url')?.example).toBe('/foo/error403');
    expect(at(dump('twig').node, 'default_path')?.doc).toBe('The default path used to load templates.');
  });

  it('oracle : mêmes chemins de clés que config/reference.php, pour chaque extension', () => {
    for (const file of readdirSync(dumpDir)) {
      const { alias, node } = dump(path.basename(file, '.yaml'));
      expect(keyPaths(node), alias).toEqual(keyPaths(extensions.get(alias)!));
    }
  });
});

describe('choix de la source', () => {
  it('config/reference.php du projet d’abord (fiable)', async () => {
    const ref = await loadConfigReference(fixtureRoot);
    expect(ref).toMatchObject({ source: 'reference', reliable: true, file: referenceFile });
  });

  it('sans reference.php : console (fiable), sinon table embarquée (non fiable)', async () => {
    const root = path.join(fixtureRoot, 'src'); // pas de config/reference.php
    const stderr = '  TwigBundle   twig  \n  StimulusBundle   stimulus  \n';
    const console = async (args: readonly string[]) =>
      args.length === 1 ? { stdout: '', stderr } : { stdout: readFileSync(path.join(dumpDir, `${args[1]}.yaml`), 'utf8'), stderr: '' };
    const viaConsole = await loadConfigReference(root, console);
    expect(viaConsole).toMatchObject({ source: 'console', reliable: true });
    expect([...viaConsole.extensions.keys()]).toEqual(['twig', 'stimulus']);

    const failing = async () => {
      throw new Error('php introuvable');
    };
    expect(await loadConfigReference(root, failing)).toMatchObject({ source: 'builtin', reliable: false });
    expect(await loadConfigReference(root)).toMatchObject({ source: 'builtin', reliable: false });
  });
});

describe('formes de config/reference.php (Symfony 8)', () => {
  it('`array<X>` sans type de clé = noms libres ; « Resolved at compile time » n’est pas de la documentation', () => {
    const text = `<?php
/**
 * @psalm-type SecurityConfig = array{
 *     firewalls?: array<array{ // Default: []
 *         lazy?: bool|Param, // Default: false
 *     }>,
 *     access_control?: list<array{ // Default: []
 *         path?: scalar|Param|null,
 *     }>,
 *     csrf?: bool|array{
 *         enabled?: bool|Param, // Resolved at compile time // Default: true
 *     },
 * }
 * @psalm-type ConfigType = array{
 *     security?: SecurityConfig,
 * }
 */
`;
    const security = parseReferenceShapes(text).get('security')!;
    expect(security.children!.get('firewalls')).toMatchObject({ prototypeKind: 'map' });
    expect(childNode(security.children!.get('firewalls')!, 'main')?.children?.has('lazy')).toBe(true);
    expect(security.children!.get('access_control')).toMatchObject({ prototypeKind: 'list' });
    const enabled = security.children!.get('csrf')!.children!.get('enabled')!;
    expect(enabled.default).toBe('true');
    expect(enabled.doc).toBeUndefined();
  });
});
