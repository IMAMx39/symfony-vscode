// Propriétés d'une classe PHP lue par PSR-4 : propriétés déclarées (toutes visibilités), paramètres
// promus du constructeur, propriétés des traits utilisés et des classes parentes lisibles.
// Sert aux noms de champs de formulaire (`->add('…')` d'après `data_class`).

import { readFile } from 'node:fs/promises';
import type { Node } from 'web-tree-sitter';
import type { SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';
import { fileScope, resolveClassName } from './phpNames';

export interface ClassProperty {
  name: string;
  /** Classe ou trait qui déclare la propriété. */
  declaredBy: string;
  location: SourceLocation;
}

interface ParsedType {
  properties: ClassProperty[];
  /** Traits utilisés, puis classe parente. */
  inherits: string[];
}

const TYPE_DECLARATIONS = ['class_declaration', 'trait_declaration'];
const MAX_DEPTH = 10;

function at(file: string, node: Node): SourceLocation {
  return { path: file, line: node.startPosition.row, character: node.startPosition.column };
}

function parseType(file: string, node: Node, fqcn: string, resolve: (raw: string) => string): ParsedType {
  const properties: ClassProperty[] = [];
  const inherits: string[] = [];
  const body = node.childForFieldName('body');
  for (const member of body?.namedChildren ?? []) {
    if (member?.type === 'property_declaration') {
      for (const element of member.namedChildren) {
        if (element?.type !== 'property_element') continue;
        const variable = element.childForFieldName('name') ?? element.namedChildren.find((c) => c?.type === 'variable_name');
        if (variable) properties.push({ name: variable.text.replace(/^\$/, ''), declaredBy: fqcn, location: at(file, variable) });
      }
    } else if (member?.type === 'method_declaration' && member.childForFieldName('name')?.text === '__construct') {
      for (const p of member.childForFieldName('parameters')?.namedChildren ?? []) {
        const variable = p?.type === 'property_promotion_parameter' ? p.childForFieldName('name') : undefined;
        if (variable) properties.push({ name: variable.text.replace(/^\$/, ''), declaredBy: fqcn, location: at(file, variable) });
      }
    } else if (member?.type === 'use_declaration') {
      for (const name of member.namedChildren) {
        if (name?.type === 'name' || name?.type === 'qualified_name') inherits.push(resolve(name.text));
      }
    }
  }
  const base = node.namedChildren.find((c) => c?.type === 'base_clause');
  const parent = base?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
  if (parent) inherits.push(resolve(parent.text));
  return { properties, inherits };
}

export class ClassPropertyReader {
  private readonly types = new Map<string, Promise<ParsedType | undefined>>();

  constructor(
    private readonly parsers: Parsers,
    private readonly psr4: readonly Psr4Entry[],
  ) {}

  private read(fqcn: string): Promise<ParsedType | undefined> {
    let pending = this.types.get(fqcn);
    if (!pending) {
      pending = this.load(fqcn);
      this.types.set(fqcn, pending);
    }
    return pending;
  }

  private async load(fqcn: string): Promise<ParsedType | undefined> {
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
        const node = tree.rootNode.descendantsOfType(TYPE_DECLARATIONS).find((c) => c?.childForFieldName('name')?.text === shortName);
        if (node) return parseType(file, node, fqcn, (raw) => resolveClassName(scope, raw));
      } finally {
        tree.delete();
      }
    }
    return undefined;
  }

  /** Propriétés triées par nom (la déclaration la plus proche l'emporte) ; undefined si la classe est illisible. */
  async properties(type: string): Promise<ClassProperty[] | undefined> {
    const fqcn = type.replace(/^\\/, '');
    const root = await this.read(fqcn);
    if (!root) return undefined;
    const found = new Map<string, ClassProperty>();
    const visit = async (parsed: ParsedType, depth: number, seen: Set<string>): Promise<void> => {
      for (const p of parsed.properties) if (!found.has(p.name)) found.set(p.name, p);
      if (depth >= MAX_DEPTH) return;
      for (const name of parsed.inherits) {
        if (seen.has(name)) continue;
        seen.add(name);
        const inherited = await this.read(name);
        if (inherited) await visit(inherited, depth + 1, seen);
      }
    };
    await visit(root, 0, new Set([fqcn]));
    return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
}
