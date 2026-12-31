// Rôles et attributs de sécurité proposés à `is_granted()`, `#[IsGranted]`… :
//   - security.yaml : clés et valeurs de `role_hierarchy`, `roles` de `access_control`
//     (blocs `when@<env>` et fichiers `config/packages/<env>/security.yaml` compris) ;
//   - voters du projet : constantes chaîne des classes qui étendent Voter ;
//   - rôles écrits dans le code de src/ (`'ROLE_…'`) ;
//   - attributs spéciaux de Symfony (IS_AUTHENTICATED_FULLY, PUBLIC_ACCESS…).

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Node } from 'web-tree-sitter';
import { LineCounter, type Node as YamlNode, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { t } from '../../i18n';
import type { SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { fileScope, resolveClassName } from '../php/phpNames';

/** Par ordre de priorité : la déclaration la plus parlante d'un rôle l'emporte. */
export type RoleKind = 'hierarchy' | 'inherited' | 'access_control' | 'voter' | 'code' | 'special';
const PRIORITY: readonly RoleKind[] = ['hierarchy', 'inherited', 'access_control', 'voter', 'code', 'special'];

export interface RoleDeclaration {
  name: string;
  kind: RoleKind;
  location?: SourceLocation;
  /** Rôles hérités (clé de role_hierarchy). */
  inherits?: string[];
  /** FQCN du voter. */
  voter?: string;
}

export type RoleInfo = RoleDeclaration;

/** Attributs reconnus par AuthenticatedVoter et l'ExpressionLanguage, toujours disponibles. */
export const SPECIAL_ATTRIBUTES: Readonly<Record<string, () => string>> = {
  IS_AUTHENTICATED_FULLY: () => t('authenticated in this session (not through "remember me")'),
  IS_AUTHENTICATED_REMEMBERED: () => t('authenticated, possibly through "remember me"'),
  IS_AUTHENTICATED: () => t('authenticated'),
  IS_REMEMBERED: () => t('authenticated through "remember me"'),
  IS_IMPERSONATOR: () => t('user impersonating another one (switch_user)'),
  PUBLIC_ACCESS: () => t('public access, no authentication'),
};

const VOTER_CLASSES = new Set([
  'Symfony\\Component\\Security\\Core\\Authorization\\Voter\\Voter',
  'Symfony\\Component\\Security\\Core\\Authorization\\Voter\\VoterInterface',
]);

function record(node: unknown): Map<string, YamlNode> {
  const out = new Map<string, YamlNode>();
  if (!isMap(node)) return out;
  for (const pair of node.items) {
    if (isScalar(pair.key) && typeof pair.key.value === 'string' && pair.value) out.set(pair.key.value, pair.value as YamlNode);
  }
  return out;
}

/** Scalaires chaîne d'une valeur (scalaire seul ou séquence). */
function scalars(node: YamlNode | undefined): Array<{ value: string; offset: number }> {
  const items = isSeq(node) ? node.items : node ? [node] : [];
  const out: Array<{ value: string; offset: number }> = [];
  for (const item of items) {
    if (isScalar(item) && typeof item.value === 'string' && item.range) out.push({ value: item.value, offset: item.range[0] });
  }
  return out;
}

/** Rôles déclarés dans un fichier de configuration de la sécurité. */
export function parseSecurityYaml(file: string, text: string): RoleDeclaration[] {
  const lineCounter = new LineCounter();
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(text, { lineCounter, logLevel: 'silent' });
  } catch {
    return [];
  }
  const at = (offset: number): SourceLocation => {
    const { line, col } = lineCounter.linePos(offset);
    return { path: file, line: line - 1, character: col - 1 };
  };
  const root = record(doc.contents);
  const sections = [root.get('security')];
  for (const [key, value] of root) if (key.startsWith('when@')) sections.push(record(value).get('security'));

  const out: RoleDeclaration[] = [];
  for (const section of sections) {
    const security = record(section);
    const hierarchy = security.get('role_hierarchy');
    if (isMap(hierarchy)) {
      for (const pair of hierarchy.items) {
        if (!isScalar(pair.key) || typeof pair.key.value !== 'string' || !pair.key.range) continue;
        const inherits = scalars(pair.value as YamlNode | undefined);
        out.push({ name: pair.key.value, kind: 'hierarchy', location: at(pair.key.range[0]), inherits: inherits.map((r) => r.value) });
        for (const r of inherits) out.push({ name: r.value, kind: 'inherited', location: at(r.offset) });
      }
    }
    const rules = security.get('access_control');
    for (const rule of isSeq(rules) ? rules.items : []) {
      for (const r of scalars(record(rule).get('roles'))) out.push({ name: r.value, kind: 'access_control', location: at(r.offset) });
    }
  }
  return out;
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** Fichiers de configuration de la sécurité : config/packages/security.yaml et ses variantes par environnement. */
export async function securityConfigFiles(projectRoot: string): Promise<string[]> {
  const dir = path.join(projectRoot, 'config/packages');
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch {
    return [];
  }
  return entries
    .map((rel) => rel.split(path.sep).join('/'))
    .filter((rel) => /^([^/]+\/)?security\.ya?ml$/.test(rel))
    .sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))
    .map((rel) => path.join(dir, rel));
}

/** Rôles de la configuration de la sécurité. Ne lève jamais. */
export async function readSecurityRoles(projectRoot: string): Promise<RoleDeclaration[]> {
  const out: RoleDeclaration[] = [];
  for (const file of await securityConfigFiles(projectRoot)) {
    const text = await readText(file);
    if (text !== undefined) out.push(...parseSecurityYaml(file, text));
  }
  return out;
}

function stringValue(node: Node | null | undefined): string | undefined {
  if (!node || (node.type !== 'string' && node.type !== 'encapsed_string')) return undefined;
  if (!node.namedChildren.every((c) => c?.type === 'string_content' || c?.type === 'escape_sequence')) return undefined;
  return node.text.slice(1, -1);
}

/** Attributs des voters du fichier : constantes chaîne des classes qui étendent Voter. */
export function parseVoterAttributes(parsers: Parsers, file: string, text: string): RoleDeclaration[] {
  if (!/Voter/.test(text)) return [];
  const tree = parsers.parse('php', text);
  try {
    const scope = fileScope(tree.rootNode);
    const out: RoleDeclaration[] = [];
    for (const cls of tree.rootNode.descendantsOfType('class_declaration')) {
      if (!cls) continue;
      const base = cls.namedChildren.find((c) => c?.type === 'base_clause');
      const interfaces = cls.namedChildren.find((c) => c?.type === 'class_interface_clause');
      const parents = [...(base?.namedChildren ?? []), ...(interfaces?.namedChildren ?? [])]
        .filter((c): c is Node => c !== null && (c.type === 'name' || c.type === 'qualified_name'))
        .map((c) => resolveClassName(scope, c.text));
      // Classe intermédiaire du projet (`extends AbstractVoter`) : on se fie au nom.
      if (!parents.some((p) => VOTER_CLASSES.has(p) || p.endsWith('Voter'))) continue;
      const name = cls.childForFieldName('name')?.text;
      const voter = name ? (scope.namespace ? `${scope.namespace}\\${name}` : name) : undefined;
      for (const element of cls.childForFieldName('body')?.descendantsOfType('const_element') ?? []) {
        const constName = element?.namedChildren.find((c) => c?.type === 'name');
        const value = stringValue(element?.namedChildren.at(-1));
        if (!constName || value === undefined || !/^[A-Z][A-Z0-9_]*$/.test(value)) continue;
        out.push({
          name: value,
          kind: 'voter',
          location: { path: file, line: constName.startPosition.row, character: constName.startPosition.column },
          ...(voter ? { voter } : {}),
        });
      }
    }
    return out;
  } finally {
    tree.delete();
  }
}

/** Rôles `'ROLE_…'` écrits dans un fichier (première occurrence de chacun). */
export function roleLiterals(file: string, text: string): RoleDeclaration[] {
  const out = new Map<string, RoleDeclaration>();
  for (const m of text.matchAll(/(['"])(ROLE_[A-Z0-9_]+)\1/g)) {
    const name = m[2]!;
    if (out.has(name)) continue;
    const before = text.slice(0, m.index + 1);
    const line = before.split('\n').length - 1;
    out.set(name, { name, kind: 'code', location: { path: file, line, character: before.length - before.lastIndexOf('\n') - 1 } });
  }
  return [...out.values()];
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class RoleIndex {
  private constructor(private readonly roles: ReadonlyMap<string, RoleInfo>) {}

  static empty(): RoleIndex {
    return RoleIndex.build([]);
  }

  /** Une entrée par nom : la déclaration de plus haute priorité (puis la première rencontrée). */
  static build(declarations: readonly RoleDeclaration[]): RoleIndex {
    const all = [...declarations, ...Object.keys(SPECIAL_ATTRIBUTES).map((name): RoleDeclaration => ({ name, kind: 'special' }))];
    const roles = new Map<string, RoleInfo>();
    for (const d of all) {
      // Un attribut spécial reste spécial, même cité dans access_control.
      if (d.name in SPECIAL_ATTRIBUTES && d.kind !== 'special') continue;
      const current = roles.get(d.name);
      if (!current || PRIORITY.indexOf(d.kind) < PRIORITY.indexOf(current.kind)) roles.set(d.name, d);
    }
    return new RoleIndex(roles);
  }

  /** Noms triés : rôles et attributs du projet, puis attributs spéciaux. */
  names(): string[] {
    return this.all().map((r) => r.name);
  }

  all(): RoleInfo[] {
    return [...this.roles.values()].sort((a, b) => Number(a.kind === 'special') - Number(b.kind === 'special') || byName(a.name, b.name));
  }

  get(name: string): RoleInfo | undefined {
    return this.roles.get(name);
  }

  get size(): number {
    return this.roles.size;
  }
}
