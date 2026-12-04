// Source des options de configuration d'un projet, par ordre de préférence :
//   1. config/reference.php (Symfony 7.4+, régénéré par Symfony en mode debug) : fiable ;
//   2. `bin/console config:dump-reference` pour chaque extension (dossier approuvé) : fiable ;
//   3. table embarquée (formes du reference.php de la fixture, Symfony 7.4) : non fiable, pas de
//      diagnostic « option inconnue ».

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import builtin from './builtinConfigReference.json';
import { type ConfigNode, type ConfigReference, emptyConfigReference } from './configTree';
import { parseDumpReference, parseExtensionAliases } from './dumpReference';
import { parseReferenceShapes } from './referenceShapes';

/** Exécute `bin/console <args>` ; stdout et stderr (la liste des extensions est sur stderr). */
export type ConfigConsole = (args: readonly string[]) => Promise<{ stdout: string; stderr: string }>;

let builtinCache: Map<string, ConfigNode> | undefined;

export function builtinConfigReference(): ConfigReference {
  builtinCache ??= parseReferenceShapes((builtin as { shapes: string }).shapes);
  return { source: 'builtin', reliable: false, extensions: builtinCache };
}

async function fromConsole(console: ConfigConsole): Promise<Map<string, ConfigNode> | undefined> {
  const list = await console(['config:dump-reference']);
  const aliases = parseExtensionAliases(`${list.stdout}\n${list.stderr}`);
  if (aliases.length === 0) return undefined;
  const extensions = new Map<string, ConfigNode>();
  for (const alias of aliases) {
    try {
      const parsed = parseDumpReference((await console(['config:dump-reference', alias, '--format=yaml'])).stdout);
      if (parsed) extensions.set(parsed.alias, parsed.node);
    } catch {
      // extension sans configuration ou en erreur : ignorée
    }
  }
  return extensions.size > 0 ? extensions : undefined;
}

/** Options de configuration du projet. Ne lève jamais. */
export async function loadConfigReference(projectRoot: string, console?: ConfigConsole): Promise<ConfigReference> {
  const file = path.join(projectRoot, 'config', 'reference.php');
  try {
    const extensions = parseReferenceShapes(await readFile(file, 'utf8'), file);
    if (extensions.size > 0) return { source: 'reference', reliable: true, extensions, file };
  } catch {
    // pas de config/reference.php (Symfony < 7.4)
  }
  if (console) {
    try {
      const extensions = await fromConsole(console);
      if (extensions) return { source: 'console', reliable: true, extensions };
    } catch {
      // console indisponible : table embarquée
    }
  }
  try {
    return builtinConfigReference();
  } catch {
    return emptyConfigReference();
  }
}
