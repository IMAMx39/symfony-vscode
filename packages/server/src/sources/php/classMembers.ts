// Membres d'une classe PHP lue par PSR-4 (projet et vendor/) : propriétés (paramètres promus
// compris) et méthodes, avec visibilité et type (déclaré, ou docblock s'il est plus précis), plus
// ceux des traits, de la classe parente et des interfaces. Sert aux propriétés des objets dans Twig.

import { readFile } from 'node:fs/promises';
import type { Node } from 'web-tree-sitter';
import type { SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';
import { type PhpScope, fileScope, resolveClassName } from './phpNames';
import { type PhpType, docTagType, docTemplates, parseDocType } from './phpTypes';

/** Classe du récepteur (`static`, `$this`) : remplacée à la lecture par la classe interrogée. */
export const STATIC_TYPE = '$static';

export type Visibility = 'public' | 'protected' | 'private';

export interface ClassMember {
  name: string;
  kind: 'property' | 'method';
  visibility: Visibility;
  isStatic: boolean;
  type?: PhpType;
  /** Type tel qu'écrit (docblock s'il est plus précis, sinon déclaration). */
  typeText?: string;
  /** Méthodes : paramètres tels qu'écrits, sans les parenthèses. */
  parameters?: string;
  /** Au moins un paramètre obligatoire. */
  requiredParameters?: boolean;
  /** Première phrase du docblock. */
  summary?: string;
  declaredBy: string;
  location: SourceLocation;
}

interface ParsedClass {
  file: string;
  members: ClassMember[];
  /** Traits utilisés, classe parente, interfaces (dans cet ordre de priorité). */
  inherits: string[];
}

const DECLARATIONS = ['class_declaration', 'interface_declaration', 'trait_declaration', 'enum_declaration'];
const MAX_DEPTH = 12;

function at(file: string, node: Node): SourceLocation {
  return { path: file, line: node.startPosition.row, character: node.startPosition.column };
}

/** Docblock `/** … *\/` placé juste avant le nœud (attributs éventuels entre les deux). */
export function docComment(node: Node): string | undefined {
  let prev = node.previousNamedSibling;
  while (prev?.type === 'attribute_list') prev = prev.previousNamedSibling;
  if (prev?.type !== 'comment' || !prev.text.startsWith('/**')) return undefined;
  return node.startPosition.row - prev.endPosition.row <= 1 ? prev.text : undefined;
}

function summaryOf(comment: string | undefined): string | undefined {
  if (!comment) return undefined;
  const lines = comment
    .replace(/^\/\*\*|\*\/$/g, '')
    .split('\n')
    .map((l) => l.replace(/^\s*\*\s?/, '').trim());
  const text: string[] = [];
  for (const line of lines) {
    if (line.startsWith('@')) break;
    if (line === '' && text.length > 0) break;
    if (line !== '') text.push(line);
  }
  return text.length > 0 ? text.join(' ') : undefined;
}

function visibilityOf(node: Node): Visibility {
  const modifier = node.namedChildren.find((c) => c?.type === 'visibility_modifier')?.text.toLowerCase();
  return modifier === 'private' || modifier === 'protected' ? modifier : 'public';
}

interface TypeEnv {
  resolve: (name: string) => string | undefined;
}

function makeEnv(scope: PhpScope, fqcn: string, parent: string | undefined, templates: Set<string>): TypeEnv {
  return {
    resolve: (name) => {
      const lower = name.toLowerCase();
      if (templates.has(name)) return undefined;
      if (lower === 'self') return fqcn;
      if (lower === 'static' || lower === '$this') return STATIC_TYPE;
      if (lower === 'parent') return parent;
      return resolveClassName(scope, name);
    },
  };
}

/** Type de la déclaration, sauf si le docblock en dit plus (classes ou type des éléments). */
function memberType(env: TypeEnv, declared: Node | null | undefined, docType: string | undefined): { type?: PhpType; typeText?: string } {
  const fromDecl = declared ? parseDocType(declared.text, env.resolve) : undefined;
  if (docType !== undefined) {
    const fromDoc = parseDocType(docType, env.resolve);
    if (fromDoc.classes.length > 0 || fromDoc.element || !fromDecl) return { type: fromDoc, typeText: docType };
  }
  return fromDecl ? { type: fromDecl, typeText: declared!.text } : {};
}

function parseClass(file: string, node: Node, fqcn: string, scope: PhpScope): ParsedClass {
  const members: ClassMember[] = [];
  const inherits: string[] = [];
  const resolveName = (raw: string) => resolveClassName(scope, raw);
  const base = node.namedChildren.find((c) => c?.type === 'base_clause');
  const baseNames = (base?.namedChildren ?? []).filter((c): c is Node => c?.type === 'name' || c?.type === 'qualified_name');
  const parent = node.type === 'class_declaration' && baseNames[0] ? resolveName(baseNames[0].text) : undefined;
  const classTemplates = docTemplates(docComment(node));
  const body = node.childForFieldName('body');

  for (const member of body?.namedChildren ?? []) {
    if (!member) continue;
    const comment = docComment(member);
    if (member.type === 'property_declaration') {
      const env = makeEnv(scope, fqcn, parent, new Set(classTemplates));
      const typed = memberType(env, member.childForFieldName('type'), comment ? docTagType(comment, 'var') : undefined);
      const isStatic = member.namedChildren.some((c) => c?.type === 'static_modifier');
      for (const element of member.namedChildren) {
        if (element?.type !== 'property_element') continue;
        const variable = element.childForFieldName('name') ?? element.namedChildren.find((c) => c?.type === 'variable_name');
        if (!variable) continue;
        members.push({
          name: variable.text.replace(/^\$/, ''),
          kind: 'property',
          visibility: visibilityOf(member),
          isStatic,
          ...typed,
          ...(summaryOf(comment) ? { summary: summaryOf(comment)! } : {}),
          declaredBy: fqcn,
          location: at(file, variable),
        });
      }
    } else if (member.type === 'method_declaration') {
      const name = member.childForFieldName('name');
      if (!name) continue;
      const env = makeEnv(scope, fqcn, parent, new Set([...classTemplates, ...docTemplates(comment)]));
      const params = member.childForFieldName('parameters');
      const parameters = (params?.namedChildren ?? []).filter((p): p is Node => !!p && p.type !== 'comment');
      if (name.text === '__construct') {
        for (const p of parameters) {
          if (p.type !== 'property_promotion_parameter') continue;
          const variable = p.childForFieldName('name');
          if (!variable) continue;
          const docType = comment ? docTagType(comment, 'param', variable.text) : undefined;
          members.push({
            name: variable.text.replace(/^\$/, ''),
            kind: 'property',
            visibility: visibilityOf(p),
            isStatic: false,
            ...memberType(env, p.childForFieldName('type'), docType),
            declaredBy: fqcn,
            location: at(file, variable),
          });
        }
      }
      const returnType = member.childForFieldName('return_type');
      members.push({
        name: name.text,
        kind: 'method',
        visibility: visibilityOf(member),
        isStatic: member.namedChildren.some((c) => c?.type === 'static_modifier'),
        ...memberType(env, returnType, comment ? docTagType(comment, 'return') : undefined),
        parameters: parameters.map((p) => p.text.replace(/\s+/g, ' ')).join(', '),
        requiredParameters: parameters.some((p) => p.type !== 'variadic_parameter' && !p.childForFieldName('default_value')),
        ...(summaryOf(comment) ? { summary: summaryOf(comment)! } : {}),
        declaredBy: fqcn,
        location: at(file, name),
      });
    } else if (member.type === 'use_declaration') {
      for (const used of member.namedChildren) {
        if (used?.type === 'name' || used?.type === 'qualified_name') inherits.push(resolveName(used.text));
      }
    } else if (member.type === 'enum_case' && !members.some((m) => m.name === 'name')) {
      // Énumération : propriétés publiques `name` (et `value` si elle est adossée).
      const backed = node.namedChildren.some((c) => c?.type === 'primitive_type') || /^enum\s+\w+\s*:/.test(node.text);
      const location = at(file, node.childForFieldName('name') ?? node);
      members.push({ name: 'name', kind: 'property', visibility: 'public', isStatic: false, type: { classes: [] }, typeText: 'string', declaredBy: fqcn, location });
      if (backed) members.push({ name: 'value', kind: 'property', visibility: 'public', isStatic: false, type: { classes: [] }, typeText: 'int|string', declaredBy: fqcn, location });
    }
  }
  if (parent) inherits.push(parent);
  // Interfaces : `implements` d'une classe, `extends` d'une interface.
  const interfaces = node.type === 'interface_declaration' ? baseNames : (node.namedChildren.find((c) => c?.type === 'class_interface_clause')?.namedChildren ?? []);
  for (const i of interfaces) if (i && (i.type === 'name' || i.type === 'qualified_name')) inherits.push(resolveName(i.text));
  return { file, members, inherits };
}

const memberKey = (m: ClassMember) => (m.kind === 'method' ? `m:${m.name.toLowerCase()}` : `p:${m.name}`);

export class ClassMemberReader {
  private readonly classes = new Map<string, Promise<ParsedClass | undefined>>();

  constructor(
    private readonly parsers: Parsers,
    private readonly psr4: readonly Psr4Entry[],
  ) {}

  /** FQCN → fichier lu, ou null si la classe est introuvable. */
  private readonly fileOf = new Map<string, string | null>();

  /** Oublie les classes lues dans ce fichier et les classes introuvables (elles ont pu apparaître). */
  fileChanged(file: string): void {
    for (const [fqcn, read] of this.fileOf) {
      if (read !== file && read !== null) continue;
      this.classes.delete(fqcn);
      this.fileOf.delete(fqcn);
    }
  }

  private read(fqcn: string): Promise<ParsedClass | undefined> {
    let pending = this.classes.get(fqcn);
    if (!pending) {
      pending = this.load(fqcn).then((parsed) => {
        this.fileOf.set(fqcn, parsed?.file ?? null);
        return parsed;
      });
      this.classes.set(fqcn, pending);
    }
    return pending;
  }

  private async load(fqcn: string): Promise<ParsedClass | undefined> {
    const shortName = fqcn.slice(fqcn.lastIndexOf('\\') + 1);
    for (const file of psr4Candidates(this.psr4, fqcn)) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      const tree = this.parsers.parse('php', text);
      try {
        const scope = fileScope(tree.rootNode);
        const node = tree.rootNode.descendantsOfType(DECLARATIONS).find((c) => c?.childForFieldName('name')?.text === shortName);
        if (node) return parseClass(file, node, fqcn, scope);
      } finally {
        tree.delete();
      }
    }
    return undefined;
  }

  /**
   * Membres de la classe et de ce dont elle hérite (la déclaration la plus proche l'emporte), dans
   * l'ordre de déclaration. `static` reste STATIC_TYPE (l'appelant connaît le récepteur). Undefined
   * si la classe est illisible.
   */
  async members(type: string): Promise<ClassMember[] | undefined> {
    const fqcn = type.replace(/^\\/, '');
    const root = await this.read(fqcn);
    if (!root) return undefined;
    const found = new Map<string, ClassMember>();
    const visit = async (parsed: ParsedClass, depth: number, seen: Set<string>): Promise<void> => {
      for (const m of parsed.members) {
        const key = memberKey(m);
        const existing = found.get(key);
        // Une méthode redéclarée sans type hérite du type documenté plus haut (interface, parent).
        if (!existing) found.set(key, m);
        else if (!existing.type?.classes.length && !existing.type?.element && (m.type?.classes.length || m.type?.element)) {
          found.set(key, { ...existing, type: m.type!, ...(m.typeText ? { typeText: m.typeText } : {}) });
        }
      }
      if (depth >= MAX_DEPTH) return;
      for (const name of parsed.inherits) {
        if (seen.has(name)) continue;
        seen.add(name);
        const inherited = await this.read(name);
        if (inherited) await visit(inherited, depth + 1, seen);
      }
    };
    await visit(root, 0, new Set([fqcn]));
    return [...found.values()];
  }
}
