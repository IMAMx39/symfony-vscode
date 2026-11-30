// Lecture du mapping Doctrine par attributs d'un fichier PHP : #[ORM\Entity], #[ORM\MappedSuperclass],
// #[ORM\Embeddable], et sur les propriétés #[ORM\Column], #[ORM\Id], #[ORM\Embedded] et les
// associations (#[ORM\ManyToOne]…). Les traits sont lus aussi : leurs champs s'ajoutent aux classes
// qui les utilisent.

import type { Node } from 'web-tree-sitter';
import type { SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { argument, phpArguments } from '../php/phpArguments';
import { type PhpScope, classReference, declaredClassType, fileScope, resolveClassName } from '../php/phpNames';

const MAPPING_NS = 'Doctrine\\ORM\\Mapping\\';
const ASSOCIATIONS = new Set(['ManyToOne', 'OneToOne', 'OneToMany', 'ManyToMany']);

export type MappedKind = 'entity' | 'mappedSuperclass' | 'embeddable' | 'trait' | 'none';

export interface FieldMapping {
  /** Nom de la propriété (les champs embarqués sont dépliés plus tard : `price.amount`). */
  name: string;
  kind: 'id' | 'field' | 'association' | 'embedded';
  /** Type Doctrine (`type:`), sinon type PHP ; pour une association : ManyToOne, OneToMany… */
  type?: string;
  /** Entité cible (association) ou classe embarquée. */
  target?: string;
  location: SourceLocation;
}

export interface ClassMapping {
  fqcn: string;
  kind: MappedKind;
  location: SourceLocation;
  parent?: string;
  traits: string[];
  repositoryClass?: string;
  fields: FieldMapping[];
}

interface Attribute {
  /** Nom court dans Doctrine\ORM\Mapping (`Column`…), undefined pour un autre attribut. */
  mapping: string | undefined;
  args: Node | null;
}

function attributesOf(node: Node, scope: PhpScope): Attribute[] {
  const list = node.childForFieldName('attributes') ?? node.namedChildren.find((c) => c?.type === 'attribute_list');
  const out: Attribute[] = [];
  for (const attr of list?.descendantsOfType('attribute') ?? []) {
    if (!attr) continue;
    const nameNode = attr.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
    if (!nameNode) continue;
    const fqcn = resolveClassName(scope, nameNode.text);
    out.push({
      mapping: fqcn.startsWith(MAPPING_NS) ? fqcn.slice(MAPPING_NS.length) : undefined,
      args: attr.childForFieldName('parameters'),
    });
  }
  return out;
}

function stringValue(node: Node | undefined): string | undefined {
  if (!node || (node.type !== 'string' && node.type !== 'encapsed_string')) return undefined;
  return node.text.slice(1, -1);
}

/** Type Doctrine d'un #[Column] : `type: 'text'` ou `type: Types::TEXT` ; sinon le type PHP. */
function columnType(attr: Attribute | undefined, typeNode: Node | null): string | undefined {
  const typeArg = attr ? argument(phpArguments(attr.args), 1, 'type') : undefined;
  const literal = stringValue(typeArg);
  if (literal) return literal;
  if (typeArg?.type === 'class_constant_access_expression') return typeArg.namedChildren[1]?.text.toLowerCase();
  return typeNode?.text.replace(/^\?/, '').replace(/^\\/, '');
}

function location(file: string, node: Node): SourceLocation {
  return { path: file, line: node.startPosition.row, character: node.startPosition.column };
}

function fieldFrom(
  file: string,
  scope: PhpScope,
  nameNode: Node,
  typeNode: Node | null,
  attrs: Attribute[],
): FieldMapping | undefined {
  const byName = new Map(attrs.filter((a) => a.mapping).map((a) => [a.mapping!, a]));
  const name = nameNode.text.replace(/^\$/, '');
  const at = location(file, nameNode);
  const association = [...ASSOCIATIONS].find((a) => byName.has(a));
  if (association) {
    const args = phpArguments(byName.get(association)!.args);
    const target = classReference(argument(args, 0, 'targetEntity'), scope) ?? declaredClassType(typeNode, scope);
    // Collection<int, X> : la cible n'est connue que par targetEntity.
    const usable = target && !/\\(Collection|ArrayCollection)$/.test(target) ? target : undefined;
    return { name, kind: 'association', type: association, ...(usable ? { target: usable } : {}), location: at };
  }
  if (byName.has('Embedded')) {
    const target = classReference(argument(phpArguments(byName.get('Embedded')!.args), 0, 'class'), scope) ?? declaredClassType(typeNode, scope);
    return { name, kind: 'embedded', ...(target ? { target } : {}), location: at };
  }
  if (byName.has('Column') || byName.has('Id')) {
    const type = columnType(byName.get('Column'), typeNode);
    return { name, kind: byName.has('Id') ? 'id' : 'field', ...(type ? { type } : {}), location: at };
  }
  return undefined;
}

function classKind(node: Node, attrs: Attribute[]): MappedKind {
  if (node.type === 'trait_declaration') return 'trait';
  const names = new Set(attrs.map((a) => a.mapping));
  if (names.has('Entity')) return 'entity';
  if (names.has('MappedSuperclass')) return 'mappedSuperclass';
  if (names.has('Embeddable')) return 'embeddable';
  return 'none';
}

function parseClass(file: string, scope: PhpScope, node: Node): ClassMapping | undefined {
  const nameNode = node.childForFieldName('name');
  if (!nameNode) return undefined;
  const fqcn = scope.namespace ? `${scope.namespace}\\${nameNode.text}` : nameNode.text;
  const attrs = attributesOf(node, scope);
  const kind = classKind(node, attrs);
  const entityAttr = attrs.find((a) => a.mapping === 'Entity');
  const repositoryClass = entityAttr ? classReference(argument(phpArguments(entityAttr.args), 0, 'repositoryClass'), scope, fqcn) : undefined;
  const base = node.namedChildren.find((c) => c?.type === 'base_clause');
  const parentName = base?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');

  const mapping: ClassMapping = {
    fqcn,
    kind,
    location: location(file, nameNode),
    ...(parentName ? { parent: resolveClassName(scope, parentName.text) } : {}),
    traits: [],
    ...(repositoryClass ? { repositoryClass } : {}),
    fields: [],
  };

  const body = node.childForFieldName('body');
  for (const member of body?.namedChildren ?? []) {
    if (!member) continue;
    if (member.type === 'use_declaration') {
      for (const t of member.namedChildren) {
        if (t?.type === 'name' || t?.type === 'qualified_name') mapping.traits.push(resolveClassName(scope, t.text));
      }
    } else if (member.type === 'property_declaration') {
      const attrsOfProp = attributesOf(member, scope);
      if (!attrsOfProp.some((a) => a.mapping)) continue;
      const typeNode = member.childForFieldName('type');
      for (const element of member.namedChildren) {
        if (element?.type !== 'property_element') continue;
        const varName = element.childForFieldName('name') ?? element.namedChildren[0];
        const field = varName ? fieldFrom(file, scope, varName, typeNode, attrsOfProp) : undefined;
        if (field) mapping.fields.push(field);
      }
    } else if (member.type === 'method_declaration' && member.childForFieldName('name')?.text === '__construct') {
      // Propriétés promues : public function __construct(#[ORM\Column] private string $code)
      for (const param of member.childForFieldName('parameters')?.namedChildren ?? []) {
        if (param?.type !== 'property_promotion_parameter') continue;
        const varName = param.childForFieldName('name');
        const field = varName ? fieldFrom(file, scope, varName, param.childForFieldName('type'), attributesOf(param, scope)) : undefined;
        if (field) mapping.fields.push(field);
      }
    }
  }
  return mapping;
}

/** Classes et traits déclarés dans le fichier, avec leur mapping (kind 'none' si non mappée). */
export function parseMappedClasses(parsers: Parsers, file: string, text: string): ClassMapping[] {
  const tree = parsers.parse('php', text);
  try {
    const scope = fileScope(tree.rootNode);
    return tree.rootNode
      .descendantsOfType(['class_declaration', 'trait_declaration'])
      .map((n) => (n ? parseClass(file, scope, n) : undefined))
      .filter((c): c is ClassMapping => c !== undefined);
  } finally {
    tree.delete();
  }
}
