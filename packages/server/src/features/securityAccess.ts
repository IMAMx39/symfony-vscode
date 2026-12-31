// « Qui peut accéder à cette page ? » : CodeLens au-dessus de chaque action routée.
//   - pare-feu : le premier dont `pattern` (regex non ancrée), `methods` et `host` correspondent
//     (FirewallMap) ; `security: false` ou aucun pare-feu = pas de contrôle d'accès ;
//   - access_control : la première règle qui correspond (AccessMap), l'un de ses rôles suffit ;
//   - #[IsGranted] de la classe et de la méthode, denyAccessUnlessGranted() dans la méthode :
//     chacun doit passer.
// Le chemin testé est un exemple construit depuis la route (valeur par défaut, valeur qui
// satisfait l'exigence, sinon `x`). Un clic affiche les règles appliquées (SHOW_REFERENCES_COMMAND).

import type { CodeLens, Location, Position } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import { t } from '../i18n';
import type { RouteIndex, RouteInfo, SourceLocation } from '../index/routeIndex';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { phpArguments } from '../sources/php/phpArguments';
import { type PhpScope, fileScope, resolveClassName } from '../sources/php/phpNames';
import { evalPhp } from '../sources/routing/phpValues';
import type { AccessRule, FirewallConfig, SecurityConfig } from '../sources/security/securityConfig';
import { SHOW_REFERENCES_COMMAND } from './codeLens';

export interface AccessContext {
  routes: RouteIndex;
  security: SecurityConfig;
}

const regexCache = new Map<string, RegExp | null>();

/** Regex PCRE de la configuration → JS (drapeau `u` si possible) ; undefined si invalide. */
function compile(pattern: string): RegExp | undefined {
  let re = regexCache.get(pattern);
  if (re === undefined) {
    re = null;
    for (const flags of ['u', '']) {
      try {
        re = new RegExp(pattern, flags);
        break;
      } catch {
        // essai suivant
      }
    }
    regexCache.set(pattern, re);
  }
  return re ?? undefined;
}

/** Pare-feu qui traite le chemin ; `conditional` : dépend de l'hôte, de la méthode ou d'un service. */
export function firewallFor(config: SecurityConfig, path: string, methods: readonly string[] = []): { firewall?: FirewallConfig; conditional: boolean } {
  for (const firewall of config.firewalls) {
    if (firewall.requestMatcher) return { firewall, conditional: true };
    if (firewall.pattern !== undefined && !compile(firewall.pattern)?.test(path)) continue;
    if (firewall.methods.length > 0 && methods.length > 0 && !methods.some((m) => firewall.methods.includes(m))) continue;
    const partialMethods = firewall.methods.length > 0 && (methods.length === 0 || methods.some((m) => !firewall.methods.includes(m)));
    return { firewall, conditional: firewall.host !== undefined || partialMethods };
  }
  return { conditional: false };
}

/** Première règle access_control qui correspond ; `note` : méthodes ou conditions restrictives. */
export function accessRuleFor(config: SecurityConfig, path: string, methods: readonly string[] = []): { rule?: AccessRule; note?: string } {
  for (const rule of config.accessControl) {
    if (rule.path !== undefined && !compile(rule.path)?.test(path)) continue;
    const notes: string[] = [];
    if (rule.methods.length > 0) {
      if (methods.length > 0 && !methods.some((m) => rule.methods.includes(m))) continue;
      if (methods.length === 0 || methods.some((m) => !rule.methods.includes(m))) notes.push(t('{0} only', rule.methods.join('|')));
    }
    if (rule.conditions.length > 0) notes.push(t('conditional: {0}', rule.conditions.join(', ')));
    return notes.length > 0 ? { rule, note: notes.join(', ') } : { rule };
  }
  return {};
}

const SAMPLES = ['1', 'x', 'fr', 'en', 'AAA', 'aaa', 'abc', 'a-b', 'a.b', '0'];

/** Valeur d'exemple qui satisfait l'exigence (ou `1`). */
function sampleFor(requirement: string): string {
  const req = requirement.replace(/^\^/, '').replace(/\$$/, '');
  const literal = /^[\w-]+(?:\|[\w-]+)*$/.exec(req);
  if (literal) return req.split('|')[0]!;
  const re = compile(`^(?:${req})$`);
  return SAMPLES.find((s) => re?.test(s)) ?? '1';
}

/** Chemin d'exemple de la route : paramètres remplacés par leur défaut ou une valeur valide. */
export function samplePath(route: Pick<RouteInfo, 'path' | 'defaults' | 'requirements'>): string {
  return route.path.replace(/\{!?([\w\u0080-￿]+)\}/g, (_m, name: string) => {
    const def = route.defaults[name];
    if (def !== undefined && def !== null && def !== '') return String(def);
    const requirement = route.requirements[name];
    return requirement !== undefined ? sampleFor(requirement) : 'x';
  });
}

interface Guard {
  attribute: string;
  location: SourceLocation;
}

function locationOf(node: Node, file: string): SourceLocation {
  return { path: file, line: node.startPosition.row, character: node.startPosition.column };
}

/** Attribut vérifié : chaîne, `new Expression(…)` → « expression », sinon le code (constante…). */
function attributeText(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'object_creation_expression') return 'expression';
  const value = evalPhp(node);
  return typeof value === 'string' ? value : node.text;
}

function isGrantedGuards(owner: Node, scope: PhpScope, file: string): Guard[] {
  const guards: Guard[] = [];
  const lists = owner.namedChildren.filter((c) => c?.type === 'attribute_list');
  for (const list of lists) {
    for (const attribute of list?.descendantsOfType('attribute') ?? []) {
      const nameNode = attribute?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
      if (!attribute || !nameNode) continue;
      const fqcn = resolveClassName(scope, nameNode.text);
      if (fqcn.slice(fqcn.lastIndexOf('\\') + 1) !== 'IsGranted') continue;
      const args = phpArguments(attribute.childForFieldName('parameters'));
      const text = attributeText(args.named.get('attribute') ?? args.positional[0]);
      if (text) guards.push({ attribute: text, location: locationOf(attribute, file) });
    }
  }
  return guards;
}

function denyAccessGuards(method: Node, file: string): Guard[] {
  const guards: Guard[] = [];
  for (const call of method.childForFieldName('body')?.descendantsOfType('member_call_expression') ?? []) {
    if (!call || call.childForFieldName('name')?.text !== 'denyAccessUnlessGranted') continue;
    const args = phpArguments(call.childForFieldName('arguments'));
    const text = attributeText(args.named.get('attribute') ?? args.positional[0]);
    if (text) guards.push({ attribute: text, location: locationOf(call, file) });
  }
  return guards;
}

function asLocation(l: SourceLocation): Location {
  const position = { line: l.line, character: l.character };
  return { uri: pathToUri(l.path), range: { start: position, end: position } };
}

/** Résumé de l'accès à une route : titre du CodeLens et règles appliquées. */
function routeAccess(config: SecurityConfig, route: RouteInfo, guards: readonly Guard[]): { title: string; locations: SourceLocation[] } {
  const path = samplePath(route);
  const { firewall, conditional } = firewallFor(config, path, route.methods);
  const required = [...new Set(guards.map((g) => g.attribute))];
  const and = ` ${t('and')} `;
  const warning = required.length > 0 ? ` · ⚠ ${t('{0} required without a logged-in user', required.join(and))}` : '';
  const guardLocations = guards.map((g) => g.location);
  if (!firewall) return { title: `🔓 ${t('outside any firewall')}${warning}`, locations: guardLocations };
  if (!firewall.securityEnabled) {
    return { title: `🔓 ${t('security disabled (firewall {0})', firewall.name)}${warning}`, locations: [firewall.location, ...guardLocations] };
  }

  const { rule, note } = accessRuleFor(config, path, route.methods);
  const groups: string[] = [];
  const roles = rule?.roles.filter((r) => r !== 'PUBLIC_ACCESS') ?? [];
  if (rule && roles.length > 0 && roles.length === rule.roles.length) groups.push(`${roles.join(` ${t('or')} `)}${note ? ` (${note})` : ''}`);
  for (const attribute of required) if (!groups.includes(attribute)) groups.push(attribute);
  const firewallText = conditional ? t('firewall {0} (conditional)', firewall.name) : t('firewall {0}', firewall.name);
  const locations = [firewall.location, ...(rule ? [rule.location] : []), ...guardLocations];
  if (groups.length === 0) return { title: `🔓 ${t('public')} · ${firewallText}`, locations };
  return { title: `🔒 ${groups.join(and)} · ${firewallText}`, locations };
}

export function securityCodeLenses(ctx: AccessContext, doc: ParsedDocument): CodeLens[] {
  if (!ctx.security.present || doc.grammar !== 'php' || !doc.path) return [];
  const file = doc.path;
  const lenses: CodeLens[] = [];
  const scope = fileScope(doc.tree.rootNode);
  for (const cls of doc.tree.rootNode.descendantsOfType('class_declaration')) {
    const className = cls?.childForFieldName('name')?.text;
    if (!cls || !className) continue;
    const fqcn = scope.namespace ? `${scope.namespace}\\${className}` : className;
    const classGuards = isGrantedGuards(cls, scope, file);
    for (const method of cls.childForFieldName('body')?.namedChildren ?? []) {
      if (method?.type !== 'method_declaration') continue;
      const name = method.childForFieldName('name')?.text;
      if (!name) continue;
      const routes: RouteInfo[] = [...ctx.routes.forController(`${fqcn}::${name}`)];
      if (name === '__invoke') routes.push(...ctx.routes.forController(fqcn));
      const unique = [...new Map(routes.map((r) => [r.name, r])).values()];
      if (unique.length === 0) continue;
      const guards = [...classGuards, ...isGrantedGuards(method, scope, file), ...denyAccessGuards(method, file)];
      const summaries = unique.map((route) => ({ route, ...routeAccess(ctx.security, route, guards) }));
      const distinct = new Set(summaries.map((s) => s.title));
      const position: Position = { line: method.startPosition.row, character: method.startPosition.column };
      const shown = new Set<string>();
      for (const s of summaries) {
        // Plusieurs routes à l'accès différent : le chemin précède chaque résumé.
        const title = distinct.size > 1 ? `${s.route.path} : ${s.title}` : s.title;
        if (shown.has(title)) continue;
        shown.add(title);
        lenses.push({
          range: { start: position, end: position },
          command: { title, command: SHOW_REFERENCES_COMMAND, arguments: [doc.uri, position, s.locations.map(asLocation)] },
        });
      }
    }
  }
  return lenses;
}
