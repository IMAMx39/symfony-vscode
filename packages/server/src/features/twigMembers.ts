// Propriétés des objets dans Twig : complétion après `.` (`product.|`), survol et définition d'un
// attribut (`product.category`) ou d'une variable typée. Types : features/twigTypes.ts.

import {
  type CompletionItem,
  CompletionItemKind,
  type Hover,
  InsertTextFormat,
  type LocationLink,
  MarkupKind,
  type Position,
  type Range,
} from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { type TwigCursorContext, offsetAt, positionAt, twigCursorContext } from '../parsing/twigScan';
import type { ClassMember } from '../sources/php/classMembers';
import { type TwigContext, link } from './twigContext';
import { LOOP_CLASS, LOOP_MEMBERS, chainType, memberOf, twigMembers, typeLabel, variableType } from './twigTypes';

const NAME_PART = /[\w\u0080-￿]/;

function shortClass(fqcn: string): string {
  return fqcn.slice(fqcn.lastIndexOf('\\') + 1);
}

/** Déclaration PHP d'un membre : `public function getCategory(): ?Category`, `public string $type`. */
function signature(member: ClassMember): string {
  const modifiers = `${member.visibility}${member.isStatic ? ' static' : ''}`;
  if (member.kind === 'property') return `${modifiers} ${member.typeText ? `${member.typeText} ` : ''}$${member.name}`;
  return `${modifiers} function ${member.name}(${member.parameters ?? ''})${member.typeText ? `: ${member.typeText}` : ''}`;
}

function memberMarkdown(member: ClassMember, receiver: string): string {
  const lines = ['```php', signature(member), '```', '', `\`${receiver}\`${member.declaredBy !== receiver ? ` (${t('declared in {0}', `\`${member.declaredBy}\``)})` : ''}`];
  if (member.summary) lines.push('', member.summary);
  return lines.join('\n');
}

/** Complétion après `.` : membres accessibles du type de la chaîne. */
export async function memberCompletion(
  ctx: TwigContext,
  doc: ParsedDocument,
  offset: number,
  context: Extract<TwigCursorContext, { kind: 'member' }>,
): Promise<CompletionItem[] | null> {
  if (!ctx.types) return null;
  const type = await chainType(ctx, doc, offset, context.chain);
  if (!type) return null;
  const members = await twigMembers(ctx.types, type);
  if (members.length === 0) return null;
  return members.map((m): CompletionItem => {
    if (m.loop) {
      return {
        label: m.label,
        kind: CompletionItemKind.Property,
        detail: m.loop.type,
        documentation: m.loop.doc,
        textEdit: { range: context.range, newText: m.label },
      };
    }
    const member = m.member!;
    const isAccessor = member.kind === 'method' && member.name !== m.label;
    const withArguments = member.kind === 'method' && !isAccessor && member.requiredParameters;
    return {
      label: m.label,
      kind: member.kind === 'property' || isAccessor ? CompletionItemKind.Property : CompletionItemKind.Method,
      ...(member.typeText ? { detail: member.typeText } : {}),
      labelDetails: { ...(member.kind === 'method' && !isAccessor ? { detail: `(${member.parameters ?? ''})` } : {}), description: shortClass(m.receiver) },
      documentation: { kind: MarkupKind.Markdown, value: memberMarkdown(member, m.receiver) },
      textEdit: { range: context.range, newText: withArguments ? `${m.label}($1)` : m.label },
      ...(withArguments ? { insertTextFormat: InsertTextFormat.Snippet } : {}),
    };
  });
}

interface WordContext {
  word: string;
  range: Range;
  offset: number;
  context: TwigCursorContext | undefined;
}

/** Nom sous le curseur et contexte Twig à sa fin (le nom entier joue le rôle de préfixe). */
function wordAt(doc: ParsedDocument, position: Position): WordContext | undefined {
  const text = doc.text;
  const offset = offsetAt(text, position);
  let start = offset;
  let end = offset;
  while (start > 0 && NAME_PART.test(text[start - 1]!)) start--;
  while (end < text.length && NAME_PART.test(text[end]!)) end++;
  if (start === end || !/[A-Za-z_\u0080-￿]/.test(text[start]!)) return undefined;
  const context = twigCursorContext(text, end);
  return { word: text.slice(start, end), range: { start: positionAt(text, start), end: positionAt(text, end) }, offset: end, context };
}

/** Membre désigné par l'attribut sous le curseur (`product.cat|egory`). */
async function memberAt(ctx: TwigContext, doc: ParsedDocument, position: Position) {
  const at = wordAt(doc, position);
  if (!ctx.types || at?.context?.kind !== 'member' || at.context.prefix !== at.word) return undefined;
  const type = await chainType(ctx, doc, at.offset, at.context.chain);
  if (!type) return undefined;
  if (type.classes.includes(LOOP_CLASS)) {
    const loop = LOOP_MEMBERS.find(([name]) => name === at.word);
    return loop ? { at, loop } : undefined;
  }
  const { matches } = await memberOf(ctx.types, type, at.word, 'twig');
  return matches.length > 0 ? { at, matches } : undefined;
}

export async function twigHover(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<Hover | null> {
  if (doc.grammar !== 'twig' || !ctx.types) return null;
  const found = await memberAt(ctx, doc, position);
  if (found?.loop) {
    const [name, type, description] = found.loop;
    return { contents: { kind: MarkupKind.Markdown, value: `\`loop.${name}\` : \`${type}\`\n\n${description()}` }, range: found.at.range };
  }
  if (found?.matches) {
    const value = found.matches.map((m) => memberMarkdown(m.member, m.receiver)).join('\n\n---\n\n');
    return { contents: { kind: MarkupKind.Markdown, value }, range: found.at.range };
  }
  // Variable typée : `product` → App\Entity\Product.
  const at = wordAt(doc, position);
  if (at?.context?.kind !== 'expression' || at.context.prefix !== at.word) return null;
  const type = await variableType(ctx, doc, at.offset, at.word);
  const label = type ? typeLabel(type) : '';
  if (!label || type!.classes.includes(LOOP_CLASS)) return null;
  return { contents: { kind: MarkupKind.Markdown, value: `\`${at.word}\` : \`${label}\`` }, range: at.range };
}

export async function memberDefinition(ctx: TwigContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const found = await memberAt(ctx, doc, position);
  if (!found?.matches) return null;
  return found.matches.map((m) => link(found.at.range, m.member.location.path, m.member.location));
}
