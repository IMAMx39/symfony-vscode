// CodeLens : au-dessus de chaque action de contrôleur, ses routes (méthodes, chemin, nom, nombre
// d'usages) ; en tête d'un template, son nombre d'usages. Un clic affiche les usages via la
// commande client SHOW_REFERENCES_COMMAND (VS Code : editor.action.showReferences).

import type { CodeLens, Position } from 'vscode-languageserver';
import { t } from '../i18n';
import type { RouteInfo } from '../index/routeIndex';
import type { Usage } from '../index/usageIndex';
import type { ParsedDocument } from '../parsing/documents';
import { fileScope } from '../sources/php/phpNames';
import { routeSummary } from './routeReferences';
import { type ReferenceContext, usageLocation, usagesOf } from './symfonyReferences';

/**
 * Commande exécutée par le client, avec les arguments (uri, position, emplacements LSP). Elle n'est
 * pas déclarée dans executeCommandProvider : chaque client l'implémente avec son affichage natif.
 */
export const SHOW_REFERENCES_COMMAND = 'symfony.showReferences';

export function usageCount(n: number): string {
  return n === 0 ? t('no usages') : n === 1 ? t('1 usage') : t('{0} usages', n);
}

function lens(doc: ParsedDocument, position: Position, title: string, usages: readonly Usage[]): CodeLens {
  const range = { start: position, end: position };
  // Sans usage : simple texte (commande vide, non cliquable).
  if (usages.length === 0) return { range, command: { title, command: '' } };
  return { range, command: { title, command: SHOW_REFERENCES_COMMAND, arguments: [doc.uri, position, usages.map(usageLocation)] } };
}

function controllerLenses(ctx: ReferenceContext, doc: ParsedDocument): CodeLens[] {
  const lenses: CodeLens[] = [];
  const { namespace } = fileScope(doc.tree.rootNode);
  for (const cls of doc.tree.rootNode.descendantsOfType('class_declaration')) {
    const className = cls?.childForFieldName('name')?.text;
    if (!cls || !className) continue;
    const fqcn = namespace ? `${namespace}\\${className}` : className;
    for (const method of cls.childForFieldName('body')?.namedChildren ?? []) {
      if (method?.type !== 'method_declaration') continue;
      const name = method.childForFieldName('name')?.text;
      if (!name) continue;
      const routes: RouteInfo[] = [...ctx.routes.forController(`${fqcn}::${name}`)];
      // Contrôleur invocable : `Classe` désigne `Classe::__invoke`.
      if (name === '__invoke') routes.push(...ctx.routes.forController(fqcn));
      const seen = new Set<string>();
      // La position couvre les attributs : la lentille s'affiche au-dessus de #[Route].
      const position = { line: method.startPosition.row, character: method.startPosition.column };
      for (const route of routes) {
        if (seen.has(route.name)) continue;
        seen.add(route.name);
        const usages = usagesOf(ctx, { kind: 'route', name: route.name });
        lenses.push(lens(doc, position, `${routeSummary(route)} · ${route.name} · ${usageCount(usages.length)}`, usages));
      }
    }
  }
  return lenses;
}

function templateLenses(ctx: ReferenceContext, doc: ParsedDocument, file: string): CodeLens[] {
  const name = ctx.templates.namesOf(file)[0];
  if (name === undefined) return [];
  const usages = usagesOf(ctx, { kind: 'template', name, file });
  const top = { line: 0, character: 0 };
  return [lens(doc, top, usageCount(usages.length), usages), ...renderedByLenses(ctx, doc, usages)];
}

/** Au-delà, une seule lentille « rendu par N méthodes ». */
const MAX_CALLERS = 3;

/** « rendu par HomeController::about · GET /about » : méthodes PHP qui rendent le template. */
function renderedByLenses(ctx: ReferenceContext, doc: ParsedDocument, usages: readonly Usage[]): CodeLens[] {
  const byCaller = new Map<string, Usage[]>();
  for (const u of usages) if (u.caller) byCaller.set(u.caller, [...(byCaller.get(u.caller) ?? []), u]);
  const top = { line: 0, character: 0 };
  if (byCaller.size > MAX_CALLERS) {
    return [lens(doc, top, t('rendered by {0} methods', byCaller.size), [...byCaller.values()].flat())];
  }
  return [...byCaller].map(([caller, calls]) => {
    const [cls = '', method = ''] = caller.split('::');
    const route = ctx.routes.forController(caller)[0] ?? (method === '__invoke' ? ctx.routes.forController(cls)[0] : undefined);
    const title = `${t('rendered by {0}', `${cls.slice(cls.lastIndexOf('\\') + 1)}::${method}`)}${route ? ` · ${routeSummary(route)}` : ''}`;
    return lens(doc, top, title, calls);
  });
}

export function symfonyCodeLenses(ctx: ReferenceContext, doc: ParsedDocument): CodeLens[] {
  if (!doc.path) return [];
  if (doc.grammar === 'php') return controllerLenses(ctx, doc);
  if (doc.grammar === 'twig') return templateLenses(ctx, doc, doc.path);
  return [];
}
