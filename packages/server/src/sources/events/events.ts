// Événements proposés à `#[AsEventListener(event: …)]`, `getSubscribedEvents()`, `addListener()`… :
//   1. écouteurs du dispatcher principal dans le XML du conteneur (appels addListener : écouteurs
//      et abonnés de toute l'application) et alias de classes (`event_dispatcher.event_aliases`) ;
//   2. constantes des classes d'événements connues (KernelEvents, ConsoleEvents, FormEvents,
//      SecurityEvents, AuthenticationEvents, WorkflowEvents), lues dans vendor/, sinon table
//      embarquée (builtinEvents.json, générée par `npm run fixture:setup`) ;
//   3. constantes des classes `*Events` de src/ ; la classe d'événement vient de `@Event("…")`.

import { readFile } from 'node:fs/promises';
import type { Node } from 'web-tree-sitter';
import type { SourceLocation } from '../../index/routeIndex';
import type { ContainerListener, ServiceIndex } from '../../index/serviceIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';
import { fileScope } from '../php/phpNames';
import builtin from './builtinEvents.json';

export const KNOWN_EVENT_CLASSES = [
  'Symfony\\Component\\HttpKernel\\KernelEvents',
  'Symfony\\Component\\Console\\ConsoleEvents',
  'Symfony\\Component\\Form\\FormEvents',
  'Symfony\\Component\\Security\\Http\\SecurityEvents',
  'Symfony\\Component\\Security\\Core\\AuthenticationEvents',
  'Symfony\\Component\\Workflow\\WorkflowEvents',
];

export interface EventConstant {
  /** Nom de l'événement (valeur de la constante). */
  name: string;
  /** `Classe::CONSTANTE`. */
  constant: string;
  /** Classe de l'objet événement (`@Event("…")`). */
  eventClass?: string;
  location?: SourceLocation;
}

export interface EventInfo {
  name: string;
  eventClass?: string;
  constant?: string;
  location?: SourceLocation;
  listeners: ContainerListener[];
}

const BUILTIN: Record<string, { constant: string; eventClass: string | null } | undefined> = builtin;

/** Table embarquée (sans positions). */
export function builtinEvents(): EventConstant[] {
  return Object.entries(BUILTIN).flatMap(([name, e]) => (e ? [{ name, constant: e.constant, ...(e.eventClass ? { eventClass: e.eventClass } : {}) }] : []));
}

/** Écouteurs du conteneur et classes d'événement par nom (alias inversés). */
export function containerEventData(services: ServiceIndex): { listeners: readonly ContainerListener[]; aliases: Map<string, string> } {
  const aliases = new Map<string, string>();
  const raw = services.getParameter('event_dispatcher.event_aliases')?.value;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [cls, name] of Object.entries(raw)) if (typeof name === 'string') aliases.set(name, cls);
  }
  return { listeners: services.listeners, aliases };
}

function stringValue(node: Node | null | undefined): string | undefined {
  if (!node || (node.type !== 'string' && node.type !== 'encapsed_string')) return undefined;
  if (!node.namedChildren.every((c) => c?.type === 'string_content' || c?.type === 'escape_sequence')) return undefined;
  return node.text.slice(1, -1);
}

/** Commentaire qui précède immédiatement la déclaration (docblock). */
function docComment(declaration: Node): string {
  const prev = declaration.previousNamedSibling;
  return prev?.type === 'comment' ? prev.text : '';
}

/**
 * Constantes chaîne des classes du fichier. `onlyEventsClasses` : seulement les classes dont le
 * nom finit par `Events` (fichiers de src/).
 */
export function parseEventConstants(parsers: Parsers, file: string, text: string, onlyEventsClasses = true): EventConstant[] {
  const tree = parsers.parse('php', text);
  try {
    const scope = fileScope(tree.rootNode);
    const out: EventConstant[] = [];
    for (const cls of tree.rootNode.descendantsOfType('class_declaration')) {
      const name = cls?.childForFieldName('name')?.text;
      if (!cls || !name || (onlyEventsClasses && !name.endsWith('Events'))) continue;
      const fqcn = scope.namespace ? `${scope.namespace}\\${name}` : name;
      for (const declaration of cls.childForFieldName('body')?.namedChildren ?? []) {
        if (declaration?.type !== 'const_declaration') continue;
        const eventClass = /@Event\(\s*"\\?([^"]+)"\s*\)/.exec(docComment(declaration))?.[1]?.replaceAll('\\\\', '\\');
        for (const element of declaration.namedChildren) {
          if (element?.type !== 'const_element') continue;
          const constName = element.namedChildren.find((c) => c?.type === 'name');
          const value = stringValue(element.namedChildren.at(-1));
          if (!constName || !value) continue;
          out.push({
            name: value,
            constant: `${fqcn}::${constName.text}`,
            ...(eventClass ? { eventClass } : {}),
            location: { path: file, line: constName.startPosition.row, character: constName.startPosition.column },
          });
        }
      }
    }
    return out;
  } finally {
    tree.delete();
  }
}

/** Constantes des classes d'événements connues, lues dans vendor/ (vide sans vendor/). */
export async function readVendorEventConstants(parsers: Parsers, psr4: readonly Psr4Entry[]): Promise<EventConstant[]> {
  const out: EventConstant[] = [];
  for (const cls of KNOWN_EVENT_CLASSES) {
    for (const file of psr4Candidates(psr4, cls)) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      out.push(...parseEventConstants(parsers, file, text, false));
      break;
    }
  }
  return out;
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class EventIndex {
  private constructor(private readonly events: ReadonlyMap<string, EventInfo>) {}

  static empty(): EventIndex {
    return new EventIndex(new Map());
  }

  /** Constantes (les premières déclarées l'emportent), écouteurs, puis classes des alias. */
  static build(input: { constants: readonly EventConstant[]; listeners: readonly ContainerListener[]; aliases: ReadonlyMap<string, string> }): EventIndex {
    const events = new Map<string, EventInfo>();
    const entry = (name: string): EventInfo => {
      let e = events.get(name);
      if (!e) events.set(name, (e = { name, listeners: [] }));
      return e;
    };
    for (const c of input.constants) {
      const e = entry(c.name);
      if (e.constant) continue;
      e.constant = c.constant;
      if (c.eventClass) e.eventClass = c.eventClass;
      if (c.location) e.location = c.location;
    }
    for (const l of input.listeners) {
      // Même écouteur sur plusieurs dispatchers (principal et firewalls) : une seule fois.
      const listeners = entry(l.event).listeners;
      if (!listeners.some((o) => o.service === l.service && o.method === l.method && o.priority === l.priority)) listeners.push(l);
    }
    for (const [name, cls] of input.aliases) entry(name).eventClass ??= cls;
    // Événement nommé par sa classe (`LoginSuccessEvent::class`) : la classe est le nom.
    for (const e of events.values()) if (!e.eventClass && e.name.includes('\\')) e.eventClass = e.name;
    for (const e of events.values()) e.listeners.sort((a, b) => b.priority - a.priority);
    return new EventIndex(events);
  }

  /** Noms : événements nommés (`kernel.request`), puis ceux nommés par leur classe. */
  names(): string[] {
    return [...this.events.keys()].sort((a, b) => Number(a.includes('\\')) - Number(b.includes('\\')) || byName(a, b));
  }

  get(name: string): EventInfo | undefined {
    return this.events.get(name);
  }

  get size(): number {
    return this.events.size;
  }
}
