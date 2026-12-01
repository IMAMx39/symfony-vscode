// Options des types de formulaire, lues statiquement dans les sources (vendor/ et src/) :
//   - options propres : configureOptions() de la classe et de ses classes parentes
//     (setDefaults, setDefault, setDefined, setRequired, define ; pas les résolveurs imbriqués
//     définis dans des closures) ;
//   - options du type parent : getParent(), FormType par défaut (AbstractType) ;
//   - options des extensions de type (getExtendedTypes()) : services tagués form.type_extension.
// Sans vendor/, une table figée (générée depuis debug:form, Symfony 7.4) sert de repli.

import { readFile } from 'node:fs/promises';
import type { Node } from 'web-tree-sitter';
import type { SourceLocation } from '../../index/routeIndex';
import type { ServiceIndex } from '../../index/serviceIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';
import { arrayElements, phpArguments } from '../php/phpArguments';
import { type ClassProperty, ClassPropertyReader } from '../php/classProperties';
import { type PhpScope, classReference, fileScope, resolveClassName } from '../php/phpNames';
import builtinOptions from './builtinFormOptions.json';

export const FORM_TYPE = 'Symfony\\Component\\Form\\Extension\\Core\\Type\\FormType';
const ABSTRACT_TYPE = 'Symfony\\Component\\Form\\AbstractType';
const FORM_TYPE_INTERFACE = 'Symfony\\Component\\Form\\FormTypeInterface';
const BUILTIN: Record<string, string[] | undefined> = builtinOptions;

export interface FormOption {
  name: string;
  /** Type (ou extension) qui déclare l'option ; '' si elle vient de la table de repli. */
  declaredBy: string;
  location?: SourceLocation;
}

interface ParsedClass {
  fqcn: string;
  extendsClass: string | undefined;
  implementsFormType: boolean;
  /** Valeur de getParent() : FQCN, null, ou undefined si la méthode n'est pas déclarée ici. */
  parent: { value: string | null } | undefined;
  options: Array<{ name: string; location: SourceLocation }>;
  extendedTypes: string[];
}

const RESOLVER_METHODS = new Set(['setDefaults', 'setDefault', 'setDefined', 'setRequired', 'define']);
const CLOSURES = new Set(['anonymous_function', 'arrow_function', 'anonymous_function_creation_expression']);

function method(body: Node | null, name: string): Node | undefined {
  return body?.namedChildren.find((m) => m?.type === 'method_declaration' && m.childForFieldName('name')?.text === name) ?? undefined;
}

function staticString(node: Node | undefined): string | undefined {
  if (!node || (node.type !== 'string' && node.type !== 'encapsed_string')) return undefined;
  if (!node.namedChildren.every((c) => c?.type === 'string_content' || c?.type === 'escape_sequence')) return undefined;
  return node.text.slice(1, -1);
}

function insideClosure(node: Node, stop: Node): boolean {
  for (let n = node.parent; n && n.id !== stop.id; n = n.parent) if (CLOSURES.has(n.type)) return true;
  return false;
}

/** Options déclarées dans configureOptions(). */
function declaredOptions(file: string, configure: Node): Array<{ name: string; location: SourceLocation }> {
  const out: Array<{ name: string; location: SourceLocation }> = [];
  const add = (node: Node | undefined): void => {
    const name = staticString(node);
    if (name !== undefined && node) out.push({ name, location: { path: file, line: node.startPosition.row, character: node.startPosition.column } });
  };
  for (const call of configure.descendantsOfType(['member_call_expression', 'nullsafe_member_call_expression'])) {
    const name = call?.childForFieldName('name')?.text;
    if (!call || !name || !RESOLVER_METHODS.has(name) || insideClosure(call, configure)) continue;
    const first = phpArguments(call.childForFieldName('arguments')).positional[0];
    if (name === 'setDefaults') {
      for (const { key } of arrayElements(first)) add(key);
    } else if (first?.type === 'array_creation_expression') {
      for (const { value } of arrayElements(first)) add(value);
    } else {
      add(first);
    }
  }
  return out;
}

/** Valeurs de `return [...]` / `yield X::class` d'une méthode (getExtendedTypes). */
function returnedClasses(m: Node, scope: PhpScope, self: string): string[] {
  const out: string[] = [];
  for (const r of m.descendantsOfType(['return_statement', 'yield_expression'])) {
    const expr = r?.namedChildren[0];
    if (!expr) continue;
    const values = expr.type === 'array_creation_expression' ? arrayElements(expr).map((e) => e.value) : [expr];
    for (const v of values) {
      const cls = classReference(v, scope, self);
      if (cls) out.push(cls);
    }
  }
  return out;
}

function parseClass(file: string, scope: PhpScope, node: Node, fqcn: string): ParsedClass {
  const base = node.namedChildren.find((c) => c?.type === 'base_clause');
  const parentName = base?.namedChildren.find((c) => c?.type === 'name' || c?.type === 'qualified_name');
  const interfaces = node.namedChildren.find((c) => c?.type === 'class_interface_clause');
  const implementsFormType = (interfaces?.namedChildren ?? []).some(
    (i) => i !== null && resolveClassName(scope, i.text) === FORM_TYPE_INTERFACE,
  );
  const body = node.childForFieldName('body');

  let parent: ParsedClass['parent'];
  const getParent = method(body, 'getParent');
  if (getParent) {
    const ret = getParent.descendantsOfType('return_statement')[0]?.namedChildren[0];
    parent = { value: ret?.type === 'null' ? null : (classReference(ret, scope, fqcn) ?? null) };
  }
  const configure = method(body, 'configureOptions');
  const extended = method(body, 'getExtendedTypes');
  return {
    fqcn,
    extendsClass: parentName ? resolveClassName(scope, parentName.text) : undefined,
    implementsFormType,
    parent,
    options: configure ? declaredOptions(file, configure) : [],
    extendedTypes: extended ? returnedClasses(extended, scope, fqcn) : [],
  };
}

/** Classes d'extensions de type : services tagués form.type_extension (+ extensions du projet). */
export function formExtensionClasses(services: ServiceIndex): string[] {
  const classes = new Set<string>();
  for (const def of services.definitions()) {
    const tagged = def.tags.includes('form.type_extension');
    // Sans XML du conteneur, les extensions du projet (autoconfigurées) ne sont pas taguées.
    const projectGuess = def.source !== 'container' && /TypeExtension$/.test(def.class ?? '');
    if (!tagged && !projectGuess) continue;
    const cls = services.resolveClass(def.id);
    if (cls) classes.add(cls);
  }
  return [...classes].sort();
}

export class FormTypeResolver {
  private readonly classes = new Map<string, Promise<ParsedClass | undefined>>();
  private extensions: Promise<Map<string, ParsedClass[]>> | undefined;

  private readonly propertyReader: ClassPropertyReader;

  constructor(
    private readonly parsers: Parsers,
    private readonly psr4: readonly Psr4Entry[],
    private readonly extensionClasses: readonly string[],
  ) {
    this.propertyReader = new ClassPropertyReader(parsers, psr4);
  }

  /** Propriétés d'une classe de données (`data_class`) ; undefined si elle est illisible. */
  dataProperties(fqcn: string): Promise<ClassProperty[] | undefined> {
    return this.propertyReader.properties(fqcn);
  }

  private parse(fqcn: string): Promise<ParsedClass | undefined> {
    let pending = this.classes.get(fqcn);
    if (!pending) {
      pending = this.read(fqcn);
      this.classes.set(fqcn, pending);
    }
    return pending;
  }

  private async read(fqcn: string): Promise<ParsedClass | undefined> {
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
        const node = tree.rootNode.descendantsOfType('class_declaration').find((c) => c?.childForFieldName('name')?.text === shortName);
        if (node) return parseClass(file, scope, node, fqcn);
      } finally {
        tree.delete();
      }
    }
    return undefined;
  }

  /** La classe et ses classes parentes lisibles, jusqu'à AbstractType (exclu). */
  private async chain(fqcn: string): Promise<{ classes: ParsedClass[]; reachesAbstractType: boolean }> {
    const classes: ParsedClass[] = [];
    let current: string | undefined = fqcn;
    for (let depth = 0; current && depth < 20; depth++) {
      if (current === ABSTRACT_TYPE) return { classes, reachesAbstractType: true };
      const parsed = await this.parse(current);
      if (!parsed) break;
      classes.push(parsed);
      current = parsed.extendsClass;
    }
    return { classes, reachesAbstractType: false };
  }

  /** Classe de type de formulaire (FormTypeInterface, AbstractType, ou type natif connu). */
  async isFormType(fqcn: string): Promise<boolean> {
    if (fqcn === ABSTRACT_TYPE) return true;
    const { classes, reachesAbstractType } = await this.chain(fqcn);
    if (reachesAbstractType || classes.some((c) => c.implementsFormType)) return true;
    const last = classes.at(-1)?.extendsClass ?? (classes.length === 0 ? fqcn : undefined);
    return last !== undefined && BUILTIN[last] !== undefined;
  }

  private async parentType(chain: ParsedClass[], reachesAbstractType: boolean): Promise<string | null | undefined> {
    for (const c of chain) if (c.parent) return c.parent.value;
    return reachesAbstractType ? FORM_TYPE : undefined;
  }

  private extensionsByType(): Promise<Map<string, ParsedClass[]>> {
    this.extensions ??= (async () => {
      const byType = new Map<string, ParsedClass[]>();
      for (const cls of this.extensionClasses) {
        const parsed = await this.parse(cls);
        for (const type of parsed?.extendedTypes ?? []) byType.set(type, [...(byType.get(type) ?? []), parsed!]);
      }
      return byType;
    })();
    return this.extensions;
  }

  /** Options d'un type, triées ; undefined si ce n'est pas un type de formulaire connu. */
  async options(type: string): Promise<FormOption[] | undefined> {
    const fqcn = type.replace(/^\\/, '');
    if (!(await this.isFormType(fqcn))) return undefined;
    const extensions = await this.extensionsByType();
    const options = new Map<string, FormOption>();
    const add = (o: FormOption): void => {
      if (!options.has(o.name)) options.set(o.name, o);
    };

    const visited = new Set<string>();
    let current: string | null | undefined = fqcn;
    while (current && !visited.has(current)) {
      visited.add(current);
      const { classes, reachesAbstractType } = await this.chain(current);
      if (classes.length === 0) {
        // Type introuvable dans les sources (vendor/ absent) : table figée, héritage compris.
        for (const name of BUILTIN[current] ?? []) add({ name, declaredBy: '' });
        break;
      }
      for (const c of classes) for (const o of c.options) add({ name: o.name, declaredBy: current, location: o.location });
      for (const ext of extensions.get(current) ?? []) {
        // Options de l'extension et de ses classes parentes (ex. BaseValidatorExtension).
        for (const c of (await this.chain(ext.fqcn)).classes) {
          for (const o of c.options) add({ name: o.name, declaredBy: ext.fqcn, location: o.location });
        }
      }
      const last = classes.at(-1)!;
      if (!reachesAbstractType && last.extendsClass && BUILTIN[last.extendsClass]) {
        // Parent natif illisible : ses options (et celles de ses parents) viennent de la table.
        for (const name of BUILTIN[last.extendsClass] ?? []) add({ name, declaredBy: '' });
      }
      current = await this.parentType(classes, reachesAbstractType);
    }
    return [...options.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
}
