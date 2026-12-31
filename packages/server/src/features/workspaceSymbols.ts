// Symboles du workspace (Ctrl+T) : routes, templates, services, paramètres, clés de traduction,
// composants Twig et événements, déclarés dans le projet (pas dans vendor/ ni le conteneur
// compilé seul ; les événements des classes de vendor/ sont gardés : kernel.request…).
// Recherche approximative : les caractères de la requête dans l'ordre, casse ignorée.

import path from 'node:path';
import { type SymbolInformation, SymbolKind } from 'vscode-languageserver';
import { t } from '../i18n';
import type { ComponentIndex } from '../index/componentIndex';
import type { RouteIndex, SourceLocation } from '../index/routeIndex';
import type { ServiceIndex } from '../index/serviceIndex';
import type { TemplateIndex } from '../index/templateIndex';
import type { TranslationIndex } from '../index/translationIndex';
import { pathToUri } from '../project/uri';
import type { EventIndex } from '../sources/events/events';

export interface WorkspaceSymbolContext {
  projectRoot: string;
  routes: RouteIndex;
  templates: TemplateIndex;
  services: ServiceIndex;
  translations: TranslationIndex;
  components: ComponentIndex;
  events: EventIndex;
}

export const MAX_WORKSPACE_SYMBOLS = 1000;

function insideProject(root: string, file: string): boolean {
  const rel = path.relative(root, file).split(path.sep).join('/');
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) && !/^(vendor|var|node_modules)\//.test(rel);
}

/** Les caractères de `query` apparaissent dans `name`, dans l'ordre (casse ignorée). */
export function fuzzyMatch(query: string, name: string): boolean {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const n = name.toLowerCase();
  let i = 0;
  for (const c of n) {
    if (c === q[i]) i++;
    if (i === q.length) return true;
  }
  return i === q.length;
}

function symbol(name: string, kind: SymbolKind, containerName: string, at: SourceLocation): SymbolInformation {
  const position = { line: at.line, character: at.character };
  return { name, kind, containerName, location: { uri: pathToUri(at.path), range: { start: position, end: position } } };
}

function* projectSymbols(ctx: WorkspaceSymbolContext): Generator<SymbolInformation> {
  const inside = (file: string) => insideProject(ctx.projectRoot, file);
  for (const route of ctx.routes.all()) {
    if (route.declaration && inside(route.declaration.path)) yield symbol(route.name, SymbolKind.Function, `route · ${route.path}`, route.declaration);
  }
  for (const name of ctx.templates.names()) {
    const file = ctx.templates.resolve(name)[0]?.path;
    if (file && inside(file)) yield symbol(name, SymbolKind.File, 'template', { path: file, line: 0, character: 0 });
  }
  for (const service of ctx.services.definitions()) {
    if (!service.declaration || !inside(service.declaration.path) || service.abstract) continue;
    const cls = ctx.services.resolveClass(service.id);
    yield symbol(service.id, SymbolKind.Class, cls && cls !== service.id ? `service · ${cls}` : 'service', service.declaration);
  }
  for (const name of ctx.services.parameterNames()) {
    const declaration = ctx.services.getParameter(name)?.declaration;
    if (declaration && inside(declaration.path)) yield symbol(name, SymbolKind.Constant, t('parameter'), declaration);
  }
  for (const domain of ctx.translations.domains()) {
    for (const key of ctx.translations.keys(domain)) {
      const entries = [...ctx.translations.translations(domain, key).entries()].filter(([, e]) => inside(e.location.path));
      // Locale par défaut d'abord.
      const entry = entries.find(([locale]) => locale === ctx.translations.defaultLocale) ?? entries[0];
      if (entry) yield symbol(key, SymbolKind.String, `${t('translation')} · ${domain}`, entry[1].location);
    }
  }
  for (const component of ctx.components.all()) {
    const at = component.class?.location ?? (() => {
      const file = ctx.templates.resolve(component.template)[0]?.path;
      return file ? { path: file, line: 0, character: 0 } : undefined;
    })();
    if (at && inside(at.path)) yield symbol(component.name, SymbolKind.Struct, t('component'), at);
  }
  for (const name of ctx.events.names()) {
    const event = ctx.events.get(name);
    // `App\Event\ShopEvents::ORDER_PLACED` → `ShopEvents::ORDER_PLACED`.
    const constant = event?.constant?.replace(/^.*\\/, '');
    if (event?.location) yield symbol(name, SymbolKind.Event, constant ? `${t('event')} · ${constant}` : t('event'), event.location);
  }
}

/** workspace/symbol : symboles de tous les projets dont le nom correspond à la requête. */
export function workspaceSymbols(projects: readonly WorkspaceSymbolContext[], query: string, limit = MAX_WORKSPACE_SYMBOLS): SymbolInformation[] {
  const out: SymbolInformation[] = [];
  for (const ctx of projects) {
    for (const s of projectSymbols(ctx)) {
      if (!fuzzyMatch(query, s.name)) continue;
      out.push(s);
      if (out.length >= limit) return out;
    }
  }
  return out;
}
