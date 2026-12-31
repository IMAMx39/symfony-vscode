// Service réellement injecté dans un paramètre typé par une interface (ou une classe abstraite) :
// « Aller à l'implémentation » (Ctrl+F12) et survol. Intelephense liste toutes les
// implémentations ; le conteneur dit laquelle est utilisée. Ordre de résolution :
//   1. arguments du constructeur dans le conteneur compilé (XML) : tient compte de tout
//      (#[Autowire], #[Target], bind, alias, décorateurs) ;
//   2. #[Autowire(service: 'id')] ;
//   3. #[Target('nom')] → alias nommé `Type $nom` ;
//   4. alias nommé `Type $paramètre` ;
//   5. alias (ou service) `Type`.
// Les étapes 2 à 5 suivent l'AutowirePass de Symfony ; elles servent sans XML du conteneur et pour
// les actions de contrôleur (arguments résolus à l'exécution).

import { type Hover, type LocationLink, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import type { Node } from 'web-tree-sitter';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import { phpArguments } from '../sources/php/phpArguments';
import { type PhpScope, fileScope, resolveClassName } from '../sources/php/phpNames';
import { evalPhp } from '../sources/routing/phpValues';
import type { ServiceContext } from './serviceReferences';

const TARGET = 'Symfony\\Component\\DependencyInjection\\Attribute\\Target';
const AUTOWIRE = 'Symfony\\Component\\DependencyInjection\\Attribute\\Autowire';
const PARAMETERS = new Set(['simple_parameter', 'property_promotion_parameter']);

export type InjectionVia = 'argument' | 'autowire' | 'target' | 'named-alias' | 'alias';

export interface InjectedService {
  /** Type déclaré du paramètre (FQCN). */
  type: string;
  /** Nom du paramètre, sans `$`. */
  parameter: string;
  /** Premier service désigné (alias, argument compilé…). */
  serviceId: string;
  /** Classe du service, alias suivis. */
  class: string;
  via: InjectionVia;
  /** Valeur de #[Target], si la résolution passe par elle. */
  target?: string;
  /** Type sous le curseur. */
  range: Range;
}

function contains(node: Node | null, row: number, column: number): boolean {
  if (!node) return false;
  const { startPosition: s, endPosition: e } = node;
  const afterStart = row > s.row || (row === s.row && column >= s.column);
  const beforeEnd = row < e.row || (row === e.row && column <= e.column);
  return afterStart && beforeEnd;
}

function toRange(node: Node): Range {
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column },
    end: { line: node.endPosition.row, character: node.endPosition.column },
  };
}

/** `Target::parseName()` : `sms.notifier` → `smsNotifier`. */
function targetName(name: string): string {
  const words = name.replace(/[^a-zA-Z0-9\u007f-￿]+/g, ' ').trim().split(' ');
  const camel = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return camel.charAt(0).toLowerCase() + camel.slice(1);
}

/** Arguments chaîne de #[Target] et #[Autowire(service:)] / #[Autowire('@id')] du paramètre. */
function injectionAttributes(param: Node, scope: PhpScope): { target?: string; service?: string } {
  const found: { target?: string; service?: string } = {};
  for (const attribute of param.descendantsOfType('attribute')) {
    const nameNode = attribute?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
    if (!attribute || !nameNode) continue;
    const fqcn = resolveClassName(scope, nameNode.text);
    const args = phpArguments(attribute.childForFieldName('parameters'));
    if (fqcn === TARGET) {
      const value = evalPhp(args.named.get('name') ?? args.positional[0] ?? null);
      if (typeof value === 'string' && value) found.target = value;
    } else if (fqcn === AUTOWIRE) {
      const service = evalPhp(args.named.get('service') ?? null);
      const value = evalPhp(args.named.get('value') ?? args.positional[0] ?? null);
      if (typeof service === 'string' && service) found.service = service;
      else if (typeof value === 'string' && /^@[^@]/.test(value)) found.service = value.slice(1).replace(/^\?/, '');
    }
  }
  return found;
}

/** Type de classe du paramètre et nœud `named_type` correspondant (`?X`, `X|null`). */
function classType(typeNode: Node, scope: PhpScope): { fqcn: string; node: Node } | undefined {
  const names = typeNode.type === 'named_type' ? [typeNode] : typeNode.descendantsOfType('named_type');
  for (const n of names) {
    if (!n || /^(self|static|parent|null|mixed|object|iterable|array|callable)$/i.test(n.text)) continue;
    return { fqcn: resolveClassName(scope, n.text), node: n };
  }
  return undefined;
}

export function injectedServiceAt(ctx: ServiceContext, doc: ParsedDocument, position: Position): InjectedService | null {
  if (doc.grammar !== 'php') return null;
  const { line: row, character: column } = position;
  let param: Node | null = doc.tree.rootNode.descendantForPosition({ row, column });
  while (param && !PARAMETERS.has(param.type)) param = param.parent;
  if (!param) return null;
  const typeNode = param.childForFieldName('type');
  const nameNode = param.childForFieldName('name');
  if (!typeNode || !nameNode || !(contains(typeNode, row, column) || contains(nameNode, row, column))) return null;
  const method = param.parent?.type === 'formal_parameters' ? param.parent.parent : null;
  if (method?.type !== 'method_declaration') return null;
  let classDecl: Node | null = method.parent;
  while (classDecl && classDecl.type !== 'class_declaration') classDecl = classDecl.parent;
  if (!classDecl) return null;

  const scope = fileScope(doc.tree.rootNode);
  const declared = classType(typeNode, scope);
  if (!declared) return null;
  const type = declared.fqcn;
  const parameter = nameNode.text.replace(/^\$/, '');
  const services = ctx.services;
  const result = (serviceId: string, via: InjectionVia, target?: string): InjectedService | null => {
    const cls = services.resolveClass(serviceId);
    // Classe concrète injectée telle quelle : rien à ajouter à Intelephense.
    if (!cls || cls === type) return null;
    return { type, parameter, serviceId, class: cls, via, ...(target ? { target } : {}), range: toRange(declared.node) };
  };

  // 1. Arguments du constructeur dans le conteneur compilé.
  const className = classDecl.childForFieldName('name')?.text;
  if (method.childForFieldName('name')?.text.toLowerCase() === '__construct' && className) {
    const fqcn = scope.namespace ? `${scope.namespace}\\${className}` : className;
    const params = method.childForFieldName('parameters')?.namedChildren.filter((c) => c && PARAMETERS.has(c.type)) ?? [];
    const index = params.findIndex((p) => p?.id === param.id);
    for (const def of services.servicesOfClass(fqcn)) {
      const args = def.arguments ?? [];
      const arg = args.find((a) => a.key === `$${parameter}`) ?? (args.some((a) => a.key?.startsWith('$')) ? undefined : args[index]);
      if (arg?.service) return result(arg.service, 'argument');
    }
  }

  // 2 à 5 : règles de l'autowiring.
  const attrs = injectionAttributes(param, scope);
  if (attrs.service) return result(attrs.service, 'autowire');
  if (attrs.target) {
    for (const id of [`${type} $${targetName(attrs.target)}`, `${type} $${attrs.target}`]) {
      if (services.getService(id)) return result(id, 'target', attrs.target);
    }
  }
  const named = `${type} $${parameter}`;
  if (services.getService(named)) return result(named, 'named-alias');
  if (services.getService(type)) return result(type, 'alias');
  return null;
}

/** Ctrl+F12 : classe du service injecté. */
export async function injectedImplementation(ctx: ServiceContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const found = injectedServiceAt(ctx, doc, position);
  if (!found) return null;
  const loc = await ctx.locateClass(found.class);
  if (!loc) return null;
  const shortName = found.class.slice(found.class.lastIndexOf('\\') + 1);
  const start = { line: loc.line, character: loc.character };
  return [
    {
      originSelectionRange: found.range,
      targetUri: pathToUri(loc.path),
      targetRange: { start, end: { line: loc.line, character: loc.character + shortName.length } },
      targetSelectionRange: { start, end: { line: loc.line, character: loc.character + shortName.length } },
    },
  ];
}

function viaMarkdown(found: InjectedService): string {
  switch (found.via) {
    case 'argument':
      return found.serviceId === found.class
        ? t('From the arguments of the compiled container.')
        : t('From the arguments of the compiled container (service {0}).', `\`${found.serviceId}\``);
    case 'autowire':
      return t('Through {0}.', `\`#[Autowire(service: '${found.serviceId}')]\``);
    case 'target':
      return t('Through {0} → alias {1}.', `\`#[Target('${found.target ?? ''}')]\``, `\`${found.serviceId}\``);
    case 'named-alias':
      return t('Through the named alias {0}.', `\`${found.serviceId}\``);
    case 'alias':
      return t('Through the alias {0}.', `\`${found.serviceId}\``);
  }
}

export function injectedServiceHover(ctx: ServiceContext, doc: ParsedDocument, position: Position): Hover | null {
  const found = injectedServiceAt(ctx, doc, position);
  if (!found) return null;
  const value = [t('**Injected service**: {0}', `\`${found.class}\``), '', viaMarkdown(found)].join('\n');
  return { contents: { kind: MarkupKind.Markdown, value }, range: found.range };
}
