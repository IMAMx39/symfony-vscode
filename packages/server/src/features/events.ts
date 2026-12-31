// Noms d'événements : complétion et définition (constante de la classe *Events).
//   PHP : #[AsEventListener('…')] / (event: '…'), clés de getSubscribedEvents(), addListener('…'),
//         removeListener, hasListeners, getListeners, dispatch($event, '…')
//   YAML : `event:` d'un tag de service (kernel.event_listener)
// Requêtes : parsing/queries/{php/event-name,yaml/event-key}.scm.

import { type CompletionItem, CompletionItemKind, type Hover, type LocationLink, MarkupKind, type Position, type Range } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ParsedDocument } from '../parsing/documents';
import { pathToUri } from '../project/uri';
import type { EventInfo } from '../sources/events/events';
import { type SymfonyContext, capturedStringAt, shortClass, unclosedStringAt } from './symfonyContext';

const QUERIES: Partial<Record<ParsedDocument['grammar'], string[]>> = { php: ['event-name'], yaml: ['event-key'] };

const UNCLOSED: Partial<Record<ParsedDocument['grammar'], RegExp[]>> = {
  php: [
    /#\[\s*AsEventListener\(\s*(?:event\s*:\s*)?(['"])([^'"]*)$/,
    /->\s*(?:addListener|removeListener|hasListeners|getListeners)\(\s*(['"])([^'"]*)$/,
  ],
  yaml: [/(?:^|[\s{,])event\s*:\s*(['"]?)([\w.\\-]*)$/],
};

function eventReferenceAt(ctx: SymfonyContext, doc: ParsedDocument, position: Position): { name: string; range: Range } | undefined {
  const ref = capturedStringAt(ctx.parsers, doc, QUERIES[doc.grammar] ?? [], position);
  if (ref) return { name: ref.name, range: ref.range };
  const unclosed = unclosedStringAt(doc, position, UNCLOSED[doc.grammar] ?? []);
  if (!unclosed) return undefined;
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  return { name: line.slice(unclosed.range.start.character, unclosed.range.end.character), range: unclosed.range };
}

const MAX_LISTENERS = 10;

function documentation(e: EventInfo): string {
  const lines: string[] = [];
  if (e.constant) lines.push(`\`${shortClass(e.constant.split('::')[0]!)}::${e.constant.split('::')[1]}\``);
  if (e.eventClass) lines.push(t('Event: {0}', `\`${e.eventClass}\``));
  if (e.listeners.length > 0) {
    lines.push('', t('Listeners ({0}):', e.listeners.length));
    for (const l of e.listeners.slice(0, MAX_LISTENERS)) lines.push(`- \`${shortClass(l.service)}::${l.method}\` (${l.priority})`);
    if (e.listeners.length > MAX_LISTENERS) lines.push('- …');
  }
  return lines.join('\n');
}

export async function eventCompletion(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<CompletionItem[] | null> {
  const ref = eventReferenceAt(ctx, doc, position);
  if (!ref) return null;
  const names = ctx.events.names();
  if (names.length === 0) return null;
  return names.map((name, i) => {
    const e = ctx.events.get(name)!;
    return {
      label: name,
      kind: CompletionItemKind.Event,
      detail: e.eventClass && e.eventClass !== name ? shortClass(e.eventClass) : '',
      documentation: { kind: MarkupKind.Markdown, value: documentation(e) },
      sortText: String(i).padStart(6, '0'),
      textEdit: { range: ref.range, newText: name },
    };
  });
}

export async function eventDefinition(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<LocationLink[] | null> {
  const ref = eventReferenceAt(ctx, doc, position);
  const location = ref ? ctx.events.get(ref.name)?.location : undefined;
  if (!ref || !location) return null;
  const at = { line: location.line, character: location.character };
  return [{ originSelectionRange: ref.range, targetUri: pathToUri(location.path), targetRange: { start: at, end: at }, targetSelectionRange: { start: at, end: at } }];
}

/** Survol d'un nom d'événement : constante, classe d'événement, écouteurs. */
export async function eventHover(ctx: SymfonyContext, doc: ParsedDocument, position: Position): Promise<Hover | null> {
  const ref = eventReferenceAt(ctx, doc, position);
  const event = ref && ref.name !== '' ? ctx.events.get(ref.name) : undefined;
  if (!ref || !event) return null;
  const body = documentation(event);
  return { contents: { kind: MarkupKind.Markdown, value: `**${event.name}**${body ? `\n\n${body}` : ''}` }, range: ref.range };
}
