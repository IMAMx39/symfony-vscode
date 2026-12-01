// Variables d'environnement déclarées dans les fichiers .env du projet, comme les charge
// Symfony\Component\Dotenv\Dotenv::loadEnv() : `.env` (ou `.env.dist`), `.env.local`, `.env.<env>`,
// `.env.<env>.local`. Tous les environnements sont lus : la complétion propose toutes les variables.
// S'y ajoutent les valeurs par défaut déclarées en paramètres `env(NOM)` (conteneur ou config).

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SourceLocation } from '../../index/routeIndex';

export interface EnvDeclaration {
  name: string;
  /** Valeur sans guillemets (les références `${X}` ne sont pas résolues). */
  value: string;
  /** Position du nom. */
  location: SourceLocation;
}

export interface EnvVariable {
  name: string;
  /** Déclarations, dans l'ordre de chargement (la dernière l'emporte). */
  declarations: EnvDeclaration[];
  /** Valeur par défaut déclarée par un paramètre `env(NOM)`. */
  parameterDefault?: boolean;
}

/** Fichier .env lisible (pas `.env.local.php`, version compilée par `composer dump-env`). */
export function isEnvFileName(name: string): boolean {
  return /^\.env(\.[\w-]+)*$/.test(name) && !name.endsWith('.php');
}

/** Rang de chargement : .env.dist, .env, .env.local, .env.<env>, .env.<env>.local. */
function loadRank(name: string): [number, string] {
  if (name === '.env.dist') return [0, ''];
  if (name === '.env') return [1, ''];
  if (name === '.env.local') return [2, ''];
  return [name.endsWith('.local') ? 4 : 3, name];
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.startsWith("'")) {
    const end = value.indexOf("'", 1);
    return end > 0 ? value.slice(1, end) : value.slice(1);
  }
  if (value.startsWith('"')) {
    let out = '';
    for (let i = 1; i < value.length; i++) {
      const c = value[i]!;
      if (c === '\\' && i + 1 < value.length) {
        const next = value[++i]!;
        out += next === 'n' ? '\n' : next;
      } else if (c === '"') {
        break;
      } else {
        out += c;
      }
    }
    return out;
  }
  // Valeur nue : un ` #` commence un commentaire.
  return value.replace(/\s+#.*$/, '');
}

/**
 * Déclarations `NOM=valeur` d'un fichier .env (`export` facultatif, commentaires `#`).
 * Les valeurs multilignes entre guillemets ne sont pas suivies au-delà de la première ligne.
 */
export function parseEnvFile(file: string, text: string): EnvDeclaration[] {
  const out: EnvDeclaration[] = [];
  text.split(/\r?\n/).forEach((line, row) => {
    const m = /^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) return;
    const character = m[1]!.length + (m[2]?.length ?? 0);
    out.push({ name: m[3]!, value: unquote(m[4]!), location: { path: file, line: row, character } });
  });
  return out;
}

/** Fichiers .env de la racine du projet, dans l'ordre de chargement. */
export async function listEnvFiles(projectRoot: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(projectRoot);
  } catch {
    return [];
  }
  return names
    .filter(isEnvFileName)
    .sort((a, b) => {
      const [ra, na] = loadRank(a);
      const [rb, nb] = loadRank(b);
      return ra - rb || (na < nb ? -1 : na > nb ? 1 : 0);
    })
    .map((n) => path.join(projectRoot, n));
}

/** Toutes les déclarations des fichiers .env du projet. Ne lève jamais. */
export async function loadEnvVariables(projectRoot: string): Promise<EnvDeclaration[]> {
  const out: EnvDeclaration[] = [];
  for (const file of await listEnvFiles(projectRoot)) {
    try {
      out.push(...parseEnvFile(file, await readFile(file, 'utf8')));
    } catch {
      // illisible : ignoré
    }
  }
  return out;
}

/** Signature des fichiers .env (noms et dates de modification) : relire seulement s'ils changent. */
export async function envFilesSignature(projectRoot: string): Promise<string> {
  const parts: string[] = [];
  for (const file of await listEnvFiles(projectRoot)) {
    try {
      parts.push(`${file}:${(await stat(file)).mtimeMs}`);
    } catch {
      // supprimé entre-temps
    }
  }
  return parts.join('\n');
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class EnvIndex {
  private constructor(private readonly variables: ReadonlyMap<string, EnvVariable>) {}

  static empty(): EnvIndex {
    return new EnvIndex(new Map());
  }

  /** `parameters` : noms des paramètres du conteneur (seuls les `env(NOM)` comptent). */
  static build(declarations: readonly EnvDeclaration[], parameters: readonly string[]): EnvIndex {
    const variables = new Map<string, EnvVariable>();
    for (const d of declarations) {
      const v = variables.get(d.name) ?? { name: d.name, declarations: [] };
      v.declarations.push(d);
      variables.set(d.name, v);
    }
    for (const p of parameters) {
      const name = /^env\(([\w]+)\)$/.exec(p)?.[1];
      if (!name) continue;
      const v = variables.get(name);
      if (v) v.parameterDefault = true;
      else variables.set(name, { name, declarations: [], parameterDefault: true });
    }
    return new EnvIndex(variables);
  }

  names(): string[] {
    return [...this.variables.keys()].sort(byName);
  }

  get(name: string): EnvVariable | undefined {
    return this.variables.get(name);
  }

  get size(): number {
    return this.variables.size;
  }
}
