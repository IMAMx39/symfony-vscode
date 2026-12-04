// Configuration de la sécurité utile pour savoir qui accède à une route : pare-feux,
// access_control et role_hierarchy, avec leurs emplacements. Sources, dans l'ordre de fusion :
// config/packages/security.yaml puis config/packages/<env>/security.yaml ; dans chaque fichier, la
// section `security:` puis celle de `when@<env>:`. Les pare-feux sont fusionnés par nom (ordre de
// première déclaration) ; access_control ne peut être défini qu'une fois (cannotBeOverwritten) :
// la dernière définition est gardée.

import { readFile } from 'node:fs/promises';
import { LineCounter, type Node as YamlNode, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import type { SourceLocation } from '../../index/routeIndex';
import { securityConfigFiles } from './roles';

export interface FirewallConfig {
  name: string;
  /** Regex du chemin (non ancrée, comme RequestMatcher) ; absente = tous les chemins. */
  pattern?: string;
  host?: string;
  methods: string[];
  /** `security: false` : aucune authentification ni contrôle d'accès. */
  securityEnabled: boolean;
  /** Service `request_matcher` : correspondance inconnue statiquement. */
  requestMatcher?: string;
  location: SourceLocation;
}

export interface AccessRule {
  /** Regex du chemin (non ancrée) ; absente = tous les chemins. */
  path?: string;
  methods: string[];
  roles: string[];
  /** Conditions qu'on ne peut pas évaluer statiquement (`ips`, `host`, `allow_if`…). */
  conditions: string[];
  location: SourceLocation;
}

export interface SecurityConfig {
  /** Au moins un fichier security.yaml lu (sinon : pas de SecurityBundle configuré). */
  present: boolean;
  firewalls: FirewallConfig[];
  accessControl: AccessRule[];
  /** role_hierarchy : rôle → rôles inclus directement. */
  hierarchy: Map<string, string[]>;
}

const CONDITION_KEYS = ['host', 'port', 'ips', 'allow_if', 'request_matcher', 'route', 'attributes', 'requires_channel'];

function record(node: unknown): Map<string, { key: YamlNode; value: YamlNode | undefined }> {
  const out = new Map<string, { key: YamlNode; value: YamlNode | undefined }>();
  if (!isMap(node)) return out;
  for (const pair of node.items) {
    if (isScalar(pair.key) && typeof pair.key.value === 'string') out.set(pair.key.value, { key: pair.key, value: (pair.value ?? undefined) as YamlNode | undefined });
  }
  return out;
}

function str(node: YamlNode | undefined): string | undefined {
  return isScalar(node) && (typeof node.value === 'string' || typeof node.value === 'number') ? String(node.value) : undefined;
}

/** Liste de chaînes : `[A, B]`, `A`, ou `'A, B'` (forme acceptée par Symfony pour methods/roles). */
function strings(node: YamlNode | undefined): string[] {
  if (isSeq(node)) return node.items.flatMap((i) => (isScalar(i) && typeof i.value === 'string' ? [i.value] : []));
  const s = str(node);
  return s ? s.split(',').map((x) => x.trim()).filter(Boolean) : [];
}

export function emptySecurityConfig(): SecurityConfig {
  return { present: false, firewalls: [], accessControl: [], hierarchy: new Map() };
}

/** Fusionne les sections `security` des fichiers donnés (dans l'ordre) pour l'environnement `env`. */
export function parseSecurityConfig(sources: ReadonlyArray<{ file: string; text: string }>, env = 'dev'): SecurityConfig {
  const config = emptySecurityConfig();
  const firewalls = new Map<string, FirewallConfig>();
  for (const { file, text } of sources) {
    const lines = new LineCounter();
    let contents: unknown;
    try {
      contents = parseDocument(text, { lineCounter: lines, logLevel: 'silent' }).contents;
    } catch {
      continue;
    }
    const at = (node: YamlNode): SourceLocation => {
      const { line, col } = lines.linePos(node.range?.[0] ?? 0);
      return { path: file, line: line - 1, character: col - 1 };
    };
    const root = record(contents);
    const sections = [root.get('security')?.value, record(root.get(`when@${env}`)?.value).get('security')?.value];
    for (const section of sections) {
      if (!isMap(section)) continue;
      config.present = true;
      const security = record(section);

      for (const [name, { key, value }] of record(security.get('firewalls')?.value)) {
        const fw = record(value);
        const previous = firewalls.get(name);
        const securityValue = fw.get('security')?.value;
        const pattern = str(fw.get('pattern')?.value) ?? previous?.pattern;
        const host = str(fw.get('host')?.value) ?? previous?.host;
        const requestMatcher = str(fw.get('request_matcher')?.value) ?? previous?.requestMatcher;
        firewalls.set(name, {
          name,
          ...(pattern !== undefined ? { pattern } : {}),
          ...(host !== undefined ? { host } : {}),
          methods: fw.has('methods') ? strings(fw.get('methods')?.value).map((m) => m.toUpperCase()) : (previous?.methods ?? []),
          securityEnabled: isScalar(securityValue) ? securityValue.value !== false : (previous?.securityEnabled ?? true),
          ...(requestMatcher !== undefined ? { requestMatcher } : {}),
          location: previous?.location ?? at(key),
        });
      }

      const rules = security.get('access_control')?.value;
      if (isSeq(rules)) {
        config.accessControl = rules.items.map((item) => {
          const rule = record(item);
          const pathValue = str(rule.get('path')?.value);
          return {
            ...(pathValue !== undefined ? { path: pathValue } : {}),
            methods: strings(rule.get('methods')?.value).map((m) => m.toUpperCase()),
            roles: strings(rule.get('roles')?.value),
            conditions: CONDITION_KEYS.filter((k) => rule.has(k) && rule.get(k)?.value !== undefined && str(rule.get(k)?.value) !== ''),
            location: at(item as YamlNode),
          };
        });
      }

      const hierarchy = security.get('role_hierarchy')?.value;
      for (const [role, { value }] of record(hierarchy)) config.hierarchy.set(role, strings(value));
    }
  }
  config.firewalls = [...firewalls.values()];
  return config;
}

/** Configuration de la sécurité du projet (environnement dev). Ne lève jamais. */
export async function readSecurityConfig(projectRoot: string, env = 'dev'): Promise<SecurityConfig> {
  const sources: Array<{ file: string; text: string }> = [];
  for (const file of await securityConfigFiles(projectRoot)) {
    const rel = file.slice(projectRoot.length).split(/[\\/]/).filter(Boolean);
    // config/packages/security.yaml, ou config/packages/<env>/security.yaml de l'environnement voulu.
    if (rel.length === 4 && rel[2] !== env) continue;
    try {
      sources.push({ file, text: await readFile(file, 'utf8') });
    } catch {
      // fichier supprimé entre-temps
    }
  }
  return parseSecurityConfig(sources, env);
}

/** Rôles inclus par `role` (récursivement, ordre de RoleHierarchy : en profondeur, sans doublon). */
export function reachableRoles(hierarchy: ReadonlyMap<string, readonly string[]>, role: string): string[] {
  const out: string[] = [];
  const visit = (r: string): void => {
    for (const child of hierarchy.get(r) ?? []) {
      if (child === role || out.includes(child)) continue;
      out.push(child);
      visit(child);
    }
  };
  visit(role);
  return out;
}

/** Rôles qui incluent `role` (dans l'ordre de role_hierarchy). */
export function rolesGranting(hierarchy: ReadonlyMap<string, readonly string[]>, role: string): string[] {
  return [...hierarchy.keys()].filter((r) => r !== role && reachableRoles(hierarchy, r).includes(role));
}
