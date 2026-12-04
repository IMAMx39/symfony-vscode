// Types PHP utiles à Symfony : classes possibles d'une valeur et type de ses éléments quand elle est
// itérable. Lus dans les déclarations (`?Product`, `A|B`) et les docblocks (`Product[]`,
// `list<Product>`, `array<int, Product>`, `Collection<int, Product>`), dont la syntaxe englobe
// celle des types déclarés. Les scalaires, formes de tableau (`array{…}`) et paramètres de type
// (`@template T`) ne donnent aucune classe.

export interface PhpType {
  /** Classes (FQCN) possibles de la valeur ; vide pour un scalaire, un tableau ou un type inconnu. */
  classes: string[];
  /** Type des éléments d'un itérable. */
  element?: PhpType;
  /** Repository Doctrine de cette entité (`getRepository(X::class)`), classe du repository inconnue. */
  repositoryOf?: string;
}

/** Résout un nom de classe tel qu'écrit ; undefined pour un paramètre de type (`T`). */
export type NameResolver = (name: string) => string | undefined;

/** Pseudo-types qui ne désignent pas de classe. */
const NON_CLASS = new Set([
  'int', 'integer', 'float', 'double', 'string', 'bool', 'boolean', 'true', 'false', 'null', 'void', 'never', 'mixed',
  'array', 'iterable', 'callable', 'object', 'resource', 'scalar', 'numeric', 'array-key', 'positive-int', 'negative-int',
  'non-positive-int', 'non-negative-int', 'non-zero-int', 'non-empty-string', 'non-empty-array', 'class-string',
  'list', 'non-empty-list', 'literal-string', 'non-falsy-string', 'truthy-string', 'numeric-string', 'lowercase-string',
  'callable-string', 'closed-resource', 'open-resource', 'key-of', 'value-of', 'int-mask', 'int-mask-of', 'empty',
  'interface-string', 'trait-string', 'enum-string', 'non-empty-lowercase-string', 'callable-array', 'callable-object',
  'pure-callable', 'closure',
]);

/** Génériques dont le dernier paramètre est le type des éléments, sans être une classe. */
const ITERABLE_PSEUDO = new Set(['array', 'list', 'iterable', 'non-empty-array', 'non-empty-list']);

export const EMPTY_TYPE: PhpType = { classes: [] };

/** Découpe au niveau supérieur (hors `<>`, `()`, `{}`, `[]`). */
function splitTop(text: string, separators: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '<' || c === '(' || c === '{' || c === '[') depth++;
    else if (c === '>' || c === ')' || c === '}' || c === ']') depth--;
    else if (depth === 0 && separators.includes(c)) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

/** Réunion de types : classes sans doublon, premier type d'éléments connu. */
export function mergeTypes(types: ReadonlyArray<PhpType | undefined>): PhpType | undefined {
  const known = types.filter((t): t is PhpType => t !== undefined);
  if (known.length === 0) return undefined;
  const classes = [...new Set(known.flatMap((t) => t.classes))];
  const elements = known.map((t) => t.element).filter((e): e is PhpType => e !== undefined);
  const repositoryOf = known.find((t) => t.repositoryOf)?.repositoryOf;
  return {
    classes,
    ...(elements.length > 0 ? { element: mergeTypes(elements)! } : {}),
    ...(repositoryOf ? { repositoryOf } : {}),
  };
}

/** Type d'un texte de type PHP ou de docblock. */
export function parseDocType(text: string, resolve: NameResolver): PhpType {
  const parts = splitTop(text.trim().replace(/^\?/, ''), '|&');
  return mergeTypes(parts.map((p) => parsePart(p, resolve))) ?? { classes: [] };
}

function parsePart(raw: string, resolve: NameResolver): PhpType | undefined {
  let part = raw.trim().replace(/^\?/, '');
  if (part.startsWith('(') && part.endsWith(')')) return parseDocType(part.slice(1, -1), resolve);
  if (part.endsWith('[]')) return { classes: [], element: parsePart(part.slice(0, -2), resolve) ?? { classes: [] } };
  const generic = /^([\\\w-]+)\s*<(.*)>$/s.exec(part);
  if (generic) {
    const base = generic[1]!;
    const args = splitTop(generic[2]!, ',');
    const last = args.at(-1);
    const element = last !== undefined ? parseDocType(last, resolve) : undefined;
    const keepElement = element && (element.classes.length > 0 || element.element) ? { element } : {};
    if (ITERABLE_PSEUDO.has(base.toLowerCase())) return { classes: [], ...keepElement };
    const cls = classOf(base, resolve);
    return { classes: cls ? [cls] : [], ...keepElement };
  }
  // Forme de tableau ou d'objet (`array{a: int}`), littéraux, `$this`.
  if (/[{'"]/.test(part)) return { classes: [] };
  part = part.replace(/\s+/g, '');
  const cls = classOf(part, resolve);
  return { classes: cls ? [cls] : [] };
}

function classOf(name: string, resolve: NameResolver): string | undefined {
  if (!/^\\?[A-Za-z_][\w]*(\\[A-Za-z_]\w*)*$/.test(name) && name !== '$this') return undefined;
  if (NON_CLASS.has(name.toLowerCase())) return undefined;
  return resolve(name);
}

// ---------------------------------------------------------------------------------------------
// Docblocks

/** Texte du type qui suit une position (s'arrête au premier blanc hors `<>`, `()`, `{}`). */
function readType(text: string, start: number): string {
  let i = start;
  while (text[i] === ' ' || text[i] === '\t') i++;
  let depth = 0;
  const begin = i;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === '<' || c === '(' || c === '{') depth++;
    else if (c === '>' || c === ')' || c === '}') depth--;
    else if (depth === 0 && /\s/.test(c)) {
      // `A | B`, `array<int, X>` déjà couvert par depth ; espaces autour de `|` tolérés.
      const rest = text.slice(i).match(/^\s*([|&])\s*/);
      if (rest) {
        i += rest[0].length - 1;
        continue;
      }
      break;
    } else if (depth === 0 && c === '*' && text[i + 1] === '/') break;
  }
  return text.slice(begin, i).trim();
}

/**
 * Type d'une balise de docblock (`@return`, `@var`, `@param`) ; les variantes `@phpstan-` et
 * `@psalm-` passent en premier. `variable` (`$x`) : seulement la balise qui la nomme (`@var` sans
 * nom de variable accepté).
 */
export function docTagType(comment: string, tag: 'return' | 'var' | 'param', variable?: string): string | undefined {
  if (!comment.startsWith('/**')) return undefined;
  for (const prefix of ['phpstan-', 'psalm-', '']) {
    const re = new RegExp(`@${prefix}${tag}(?![\\w-])`, 'g');
    for (let m = re.exec(comment); m; m = re.exec(comment)) {
      const type = readType(comment, m.index + m[0].length);
      if (!type || type.startsWith('$')) continue;
      if (variable !== undefined) {
        const after = comment.slice(m.index + m[0].length).trimStart().slice(type.length);
        const name = /^\s*(?:\.\.\.)?(\$\w+)/.exec(after)?.[1];
        if (name !== undefined ? name !== variable : tag !== 'var') continue;
      }
      return type;
    }
  }
  return undefined;
}

/** Paramètres de type déclarés (`@template T`, `@template-covariant`, `@phpstan-template`). */
export function docTemplates(comment: string | undefined): string[] {
  if (!comment?.startsWith('/**')) return [];
  return [...comment.matchAll(/@(?:phpstan-|psalm-)?template(?:-covariant|-contravariant)?\s+(\w+)/g)].map((m) => m[1]!);
}
