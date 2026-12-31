// Lecture de config/reference.php (généré par Symfony 7.4+ en mode debug) : formes Psalm
// `@psalm-type FrameworkConfig = array{ clé?: type, // doc // Default: x … }` de chaque extension,
// reliées à leur clé racine par `@psalm-type ConfigType = array{ framework?: FrameworkConfig, … }`.
// Commentaires de fin de ligne : documentation, `Default: …`, `Deprecated: …`.

import type { ConfigNode } from './configTree';

// ---------------------------------------------------------------------------------------------
// Lexique

type Token =
  | { kind: 'punct'; value: string; offset: number }
  | { kind: 'string'; value: string; offset: number }
  | { kind: 'word'; value: string; offset: number };

interface Lexed {
  tokens: Token[];
  /** Ligne → texte du commentaire `//` (sans les barres). */
  comments: Map<number, string>;
}

/** Remplace les préfixes de docblock (`/**`, ` * `, `*\/`) par des espaces : offsets et colonnes gardés. */
function cleanDocblock(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const m = /^(\s*(?:\/\*\*|\*\/|\*(?!\/))\s?)/.exec(line);
      let out = m ? ' '.repeat(m[1]!.length) + line.slice(m[1]!.length) : line;
      out = out.replace(/\*\/\s*$/, (s) => ' '.repeat(s.length));
      return out;
    })
    .join('\n');
}

function lex(text: string, from: number, to: number, lineOf: (offset: number) => number): Lexed {
  const tokens: Token[] = [];
  const comments = new Map<number, string>();
  let i = from;
  while (i < to) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      let end = text.indexOf('\n', i);
      if (end < 0 || end > to) end = to;
      const line = lineOf(i);
      if (!comments.has(line)) comments.set(line, text.slice(i + 2, end).trim());
      i = end;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let value = '';
      while (j < to && text[j] !== c) {
        if (text[j] === '\\' && j + 1 < to) {
          value += text[j + 1];
          j += 2;
        } else {
          value += text[j++];
        }
      }
      tokens.push({ kind: 'string', value, offset: i });
      i = j + 1;
    } else if (text.startsWith('...', i)) {
      tokens.push({ kind: 'punct', value: '...', offset: i });
      i += 3;
    } else if (text.startsWith('::', i)) {
      tokens.push({ kind: 'punct', value: '::', offset: i });
      i += 2;
    } else if ('{}<>,|:?()[]&='.includes(c)) {
      tokens.push({ kind: 'punct', value: c, offset: i });
      i++;
    } else {
      const m = /^[-\w\\@.$]+/.exec(text.slice(i, Math.min(to, i + 200)));
      if (!m) {
        i++;
        continue;
      }
      tokens.push({ kind: 'word', value: m[0], offset: i });
      i += m[0].length;
    }
  }
  return { tokens, comments };
}

// ---------------------------------------------------------------------------------------------
// Syntaxe

interface Field {
  key: string;
  type: TypeExpr;
  offset: number;
}

type Atom =
  | { kind: 'shape'; fields: Field[]; extra?: TypeExpr; extraUntyped?: boolean }
  | { kind: 'generic'; name: string; args: TypeExpr[] }
  | { kind: 'literal'; value: string }
  | { kind: 'name'; name: string };

type TypeExpr = Atom[];

class ParseError extends Error {}

class Parser {
  private i = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.i + offset];
  }

  private is(value: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.kind === 'punct' && t.value === value;
  }

  private expect(value: string): void {
    if (!this.is(value)) throw new ParseError(`« ${value} » attendu`);
    this.i++;
  }

  type(): TypeExpr {
    const members: Atom[] = [this.atom()];
    while (this.is('|') || this.is('&')) {
      this.i++;
      members.push(this.atom());
    }
    return members;
  }

  private atom(): Atom {
    const t = this.peek();
    if (!t) throw new ParseError('type attendu');
    if (t.kind === 'string') {
      this.i++;
      return { kind: 'literal', value: t.value };
    }
    if (t.kind === 'punct') {
      if (t.value === '(') {
        this.i++;
        const inner = this.type();
        this.expect(')');
        return inner[0]!;
      }
      throw new ParseError(`« ${t.value} » inattendu`);
    }
    this.i++;
    if (this.is('::')) {
      // Constante de classe (X::Y) : nom.
      this.i++;
      const c = this.peek();
      this.i++;
      return { kind: 'name', name: `${t.value}::${c?.value ?? ''}` };
    }
    if (this.is('{') && /^(?:array|list|non-empty-array|object)$/.test(t.value)) return this.shape();
    if (this.is('<')) {
      this.i++;
      const args = [this.type()];
      while (this.is(',')) {
        this.i++;
        args.push(this.type());
      }
      this.expect('>');
      return { kind: 'generic', name: t.value, args };
    }
    if (/^-?\d/.test(t.value)) return { kind: 'literal', value: t.value };
    return { kind: 'name', name: t.value };
  }

  private shape(): Atom {
    this.expect('{');
    const fields: Field[] = [];
    let extra: TypeExpr | undefined;
    let extraUntyped = false;
    while (!this.is('}')) {
      if (this.is('...')) {
        this.i++;
        if (this.is('<')) {
          this.i++;
          const args = [this.type()];
          while (this.is(',')) {
            this.i++;
            args.push(this.type());
          }
          this.expect('>');
          extra = args[args.length - 1];
        } else {
          extraUntyped = true;
        }
      } else {
        const keyToken = this.peek();
        if (!keyToken || keyToken.kind === 'punct') throw new ParseError('clé attendue');
        this.i++;
        if (this.is('?')) this.i++;
        this.expect(':');
        fields.push({ key: keyToken.value, type: this.type(), offset: keyToken.offset });
      }
      if (this.is(',')) this.i++;
      else if (!this.is('}')) throw new ParseError('« , » ou « } » attendu');
    }
    this.expect('}');
    return { kind: 'shape', fields, ...(extra ? { extra } : {}), ...(extraUntyped ? { extraUntyped } : {}) };
  }
}

// ---------------------------------------------------------------------------------------------
// Conversion en arbre d'options

const SCALAR_TYPES = new Set(['bool', 'int', 'float', 'string', 'scalar', 'null', 'mixed', 'numeric', 'non-empty-string', 'positive-int']);

interface Context {
  comments: Map<number, string>;
  lineOf: (offset: number) => number;
  columnOf: (offset: number) => number;
  file: string | undefined;
  lineBase: number;
}

function applyComment(node: ConfigNode, comment: string | undefined): void {
  if (!comment) return;
  const docs: string[] = [];
  for (const raw of comment.split(/\s\/\/\s/)) {
    const segment = raw.trim();
    const d = /^Default: ([\s\S]*)$/.exec(segment);
    const dep = /^Deprecated: ([\s\S]*)$/.exec(segment);
    if (d) node.default = d[1]!;
    else if (dep) node.deprecated = dep[1]!;
    // « Resolved at compile time » (Symfony 8, nœuds activables) n'apprend rien à l'utilisateur.
    else if (segment && segment !== 'Resolved at compile time') docs.push(segment);
  }
  if (docs.length > 0) node.doc = docs.join(' ');
}

function toNode(type: TypeExpr, ctx: Context): ConfigNode {
  const node: ConfigNode = { types: [] };
  const addType = (t: string) => {
    if (!node.types.includes(t)) node.types.push(t);
  };
  for (const atom of type) {
    switch (atom.kind) {
      case 'literal':
        (node.values ??= []).push(atom.value);
        break;
      case 'name': {
        const name = atom.name.toLowerCase();
        if (name === 'true' || name === 'false') addType('bool');
        else if (SCALAR_TYPES.has(name) && atom.name === name) addType(name);
        break;
      }
      case 'shape': {
        const children = (node.children ??= new Map());
        for (const field of atom.fields) {
          const child = toNode(field.type, ctx);
          const line = ctx.lineOf(field.offset);
          applyComment(child, ctx.comments.get(line));
          if (ctx.file) child.location = { path: ctx.file, line: ctx.lineBase + line, character: ctx.columnOf(field.offset) };
          children.set(field.key, child);
        }
        if (atom.extra || atom.extraUntyped) node.extraKeys = true;
        break;
      }
      case 'generic': {
        const name = atom.name.toLowerCase();
        if (!/^(?:array|list|non-empty-array|non-empty-list|iterable)$/.test(name)) break;
        if (node.prototype) break;
        const value = atom.args[atom.args.length - 1]!;
        const keyType = atom.args.length > 1 ? atom.args[0]! : undefined;
        const intKeys = keyType?.every((a) => a.kind === 'name' && a.name === 'int');
        node.prototype = toNode(value, ctx);
        node.prototypeKind = name.includes('list') || intKeys ? 'list' : 'map';
        break;
      }
    }
  }
  return node;
}

// ---------------------------------------------------------------------------------------------
// Point d'entrée

/** Docblock des formes de l'application (celui qui définit `ConfigType`). */
export function referenceShapesDocblock(text: string): { text: string; offset: number } | undefined {
  for (const m of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    if (m[0].includes('@psalm-type ConfigType')) return { text: m[0], offset: m.index };
  }
  return undefined;
}

/**
 * Extensions décrites par config/reference.php (ou par son docblock seul : table embarquée, sans
 * emplacements), dans l'ordre de `ConfigType`. Une définition illisible est ignorée.
 */
export function parseReferenceShapes(text: string, file?: string): Map<string, ConfigNode> {
  const extensions = new Map<string, ConfigNode>();
  const block = referenceShapesDocblock(text);
  if (!block) return extensions;
  const clean = cleanDocblock(block.text);
  const lineStarts = [0];
  for (let i = 0; i < clean.length; i++) if (clean[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (offset: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const lineBase = text.slice(0, block.offset).split('\n').length - 1;
  const firstColumn = block.offset - (text.lastIndexOf('\n', block.offset - 1) + 1);
  const columnOf = (offset: number) => {
    const line = lineOf(offset);
    return offset - lineStarts[line]! + (line === 0 ? firstColumn : 0);
  };

  // Définitions : `@psalm-type Nom = type`, jusqu'à la suivante.
  const definitions = new Map<string, TypeExpr>();
  const heads = [...clean.matchAll(/@psalm-type\s+(\w+)\s*=/g)];
  let comments = new Map<number, string>();
  heads.forEach((head, n) => {
    const from = head.index + head[0].length;
    const to = n + 1 < heads.length ? heads[n + 1]!.index : clean.length;
    const lexed = lex(clean, from, to, lineOf);
    comments = new Map([...comments, ...lexed.comments]);
    try {
      definitions.set(head[1]!, new Parser(lexed.tokens).type());
    } catch {
      // définition illisible : ignorée
    }
  });

  const ctx: Context = { comments, lineOf, columnOf, file, lineBase };
  const root = definitions.get('ConfigType')?.find((a): a is Extract<Atom, { kind: 'shape' }> => a.kind === 'shape');
  if (!root) return extensions;
  // Clés racine `alias?: XConfig` ; à défaut (pas d'extension hors when@), celles du premier when@.
  let fields = root.fields.filter((f) => !f.key.startsWith('when@'));
  const typeName = (f: Field) => (f.type.length === 1 && f.type[0]!.kind === 'name' ? f.type[0]!.name : undefined);
  if (!fields.some((f) => definitions.has(typeName(f) ?? '') && !['imports', 'parameters', 'services'].includes(f.key))) {
    const when = root.fields.find((f) => f.key.startsWith('when@'))?.type.find((a) => a.kind === 'shape');
    if (when?.kind === 'shape') fields = when.fields;
  }
  for (const field of fields) {
    if (['imports', 'parameters', 'services'].includes(field.key)) continue;
    const definition = definitions.get(typeName(field) ?? '');
    if (definition) extensions.set(field.key, toNode(definition, ctx));
  }
  return extensions;
}
