// Rôles et attributs de sécurité : complétion et définition dans
//   - Twig : is_granted('…'), is_granted_for_user(user, '…') ;
//   - PHP : #[IsGranted('…')], ->isGranted('…'), ->denyAccessUnlessGranted('…'), ->isGrantedForUser($u, '…') ;
//   - YAML de la sécurité (security.yaml) : `roles:` d'access_control, valeurs de role_hierarchy.
// Requêtes : parsing/queries/{twig/security-function,php/security-call}.scm.

import path from 'node:path';
import { type CompletionItem, CompletionItemKind, type Hover, type LocationLink, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { type RoleInfo, SPECIAL_ATTRIBUTES } from '../sources/security/roles';
import { reachableRoles, rolesGranting } from '../sources/security/securityConfig';
import { type SymfonyContext, capturedStringAt, shortClass, unclosedStringAt } from './symfonyContext';

const QUERIES: Partial<Record<ParsedDocument['grammar'], string[]>> = { twig: ['security-function'], php: ['security-call'] };

const UNCLOSED: Partial<Record<ParsedDocument['grammar'], RegExp[]>> = {
  twig: [/\bis_granted\(\s*(['"])([^'"]*)$/, /\bis_granted_for_user\([^,()]*,\s*(['"])([^'"]*)$/],
  php: [/#\[\s*IsGranted\(\s*(?:attribute\s*:\s*)?(['"])([^'"]*)$/, /->\s*(?:isGranted|denyAccessUnlessGranted)\(\s*(['"])([^'"]*)$/],
};

interface RoleReference {
  name: string;
  /** Plage remplacée par la complétion (et désignée par la définition). */
  range: Range;
}

/** Valeur d'une liste de rôles YAML en cours de frappe : `roles: ROLE_|`, `[ROLE_A, ROLE_|]`. */
const YAML_VALUE = /^(?:\[\s*(?:[\w-]+\s*,\s*)*)?['"]?([\w-]*)$/;

function isSecurityConfig(doc: ParsedDocument): boolean {
  return !!doc.path && /^security\.ya?ml$/.test(path.basename(doc.path));
}

function yamlRoleAt(doc: ParsedDocument, position: Position): RoleReference | undefined {
  if (!isSecurityConfig(doc)) return undefined;
  const lines = doc.text.split(/\r?\n/);
  const line = lines[position.line] ?? '';
  const before = line.slice(0, position.character);
  let value: RegExpExecArray | null = null;
  const roles = /\broles\s*:\s*(.*)$/.exec(before);
  if (roles) {
    value = YAML_VALUE.exec(roles[1]!);
  } else {
    // Entrée de role_hierarchy : `    ROLE_X: [ROLE_A, ROLE_|]` sous la clé role_hierarchy.
    const entry = /^(\s+)[\w-]+\s*:\s*(.*)$/.exec(before);
    if (entry) {
      const indent = entry[1]!.length;
      for (let i = position.line - 1; i >= 0; i--) {
        const l = lines[i]!;
        if (l.trim() === '' || l.trim().startsWith('#')) continue;
        const own = l.length - l.trimStart().length;
        if (own >= indent) continue;
        if (/^\s*role_hierarchy\s*:\s*$/.test(l)) value = YAML_VALUE.exec(entry[2]!);
        break;
      }
    }
  }
  if (!value) return undefined;
  const typed = value[1]!;
  let end = position.character;
  while (end < line.length && /[\w-]/.test(line[end]!)) end++;
  const start = position.character - typed.length;
  return { name: line.slice(start, end), range: { start: { line: position.line, character: start }, end: { line: position.line, character: end } } };
}

function roleReferenceAt(ctx: SymfonyContext, doc: ParsedDocument, position: Position): RoleReference | undefined {
  if (doc.grammar === 'yaml') return yamlRoleAt(doc, position);
  const ref = capturedStringAt(ctx.parsers, doc, QUERIES[doc.grammar] ?? [], position);
  if (ref) return { name: ref.name, range: ref.range };
  const unclosed = unclosedStringAt(doc, position, UNCLOSED[doc.grammar] ?? []);
  if (!unclosed) return undefined;
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  return { name: line.slice(unclosed.range.start.character, unclosed.range.end.character), range: unclosed.range };
}

function roleDetail(role: RoleInfo): string {
  switch (role.kind) {
    case 'hierarchy':
      return role.inherits?.length ? `→ ${role.inherits.join(', ')}` : 'role_hierarchy';
    case 'voter':
      return role.voter ? t('voter {0}', shortClass(role.voter)) : 'voter';
    case 'special':
      return SPECIAL_ATTRIBUTES[role.name]?.() ?? '';
    case 'code':
      return t('used in the code');
    default:
      return 'security.yaml';
  }
}

export async function roleCompletion(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const ref = roleReferenceAt(ctx, doc, position);
  if (!ref) return null;
  const roles = ctx.roles.all();
  if (roles.length === 0) return null;
  return roles.map((role, i) => ({
    label: role.name,
    kind: role.kind === 'special' ? CompletionItemKind.Keyword : CompletionItemKind.Constant,
    detail: roleDetail(role),
    sortText: String(i).padStart(6, '0'),
    textEdit: { range: ref.range, newText: role.name },
  }));
}

export async function roleDefinition(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = roleReferenceAt(ctx, doc, position);
  const role = ref ? ctx.roles.get(ref.name) : undefined;
  if (!ref || !role?.location) return null;
  const at = { line: role.location.line, character: role.location.character };
  const end = { line: at.line, character: at.character + (role.kind === 'voter' ? 0 : role.name.length) };
  return [{ originSelectionRange: ref.range, targetUri: pathToUri(role.location.path), targetRange: { start: at, end }, targetSelectionRange: { start: at, end } }];
}

/** Survol : nature du rôle, rôles qu'il inclut et rôles qui l'accordent (role_hierarchy). */
export async function roleHover(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<Hover | null> {
  const ref = roleReferenceAt(ctx, doc, position);
  if (!ref) return null;
  const role = ctx.roles.get(ref.name);
  const { hierarchy } = ctx.security;
  if (!role && !hierarchy.has(ref.name)) return null;
  const list = (roles: string[]) => roles.map((r) => `\`${r}\``).join(', ');
  const lines = [`**${ref.name}**`];
  if (role?.kind === 'special') lines.push('', SPECIAL_ATTRIBUTES[ref.name]?.() ?? '');
  else if (role?.kind === 'voter' && role.voter) lines.push('', t('Voter: {0}', `\`${role.voter}\``));
  const includes = reachableRoles(hierarchy, ref.name);
  const grantedBy = rolesGranting(hierarchy, ref.name);
  if (includes.length > 0) lines.push('', t('Includes: {0}', list(includes)));
  if (grantedBy.length > 0) lines.push('', t('Also granted to: {0}', list(grantedBy)));
  return { contents: { kind: MarkupKind.Markdown, value: lines.join('\n') }, range: ref.range };
}
