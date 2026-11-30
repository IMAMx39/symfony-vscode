// Règles de Symfony Routing reproduites pour le parsing statique.

import type { RouteValue } from '../../index/routeIndex';

export interface NormalizedPath {
  path: string;
  requirements: Record<string, string>;
  defaults: Record<string, RouteValue>;
}

/**
 * `{page<\d+>?1}` → `{page}` + exigence `\d+` + défaut `'1'` (Route::extractInlineDefaultsAndRequirements).
 * Un `?` sans valeur donne un défaut null.
 */
export function normalizeRoutePath(raw: string): NormalizedPath {
  const requirements: Record<string, string> = {};
  const defaults: Record<string, RouteValue> = {};
  const path = raw.replace(/\{(!?)([\w\x80-￿]+)(<.*?>)?(\?[^}]*)?\}/g, (_m, bang: string, name: string, req?: string, def?: string) => {
    if (req) requirements[name] = req.slice(1, -1);
    if (def !== undefined) defaults[name] = def.length > 1 ? def.slice(1) : null;
    return `{${bang}${name}}`;
  });
  return { path, requirements, defaults };
}

/** RouteCollection::addPrefix (+ `trailing_slash_on_root` des loaders YAML/XML). */
export function applyPrefix(prefix: string, path: string, trailingSlashOnRoot = true): string {
  const p = prefix.trim().replace(/^\/+|\/+$/g, '');
  if (p === '') return path;
  if (path === '/' && !trailingSlashOnRoot) return `/${p}`;
  return `/${p}${path}`;
}

/**
 * Nom généré quand #[Route] n'a pas de `name` (AttributeClassLoader + AttributeRouteControllerLoader
 * de FrameworkBundle) : `App\Controller\BlogController::edit` → `app_blog_edit`.
 * `index` = rang de la route sans nom sur cette méthode (suffixe `_1`, `_2`…).
 */
export function defaultRouteName(fqcn: string, method: string, index: number): string {
  let name = `${fqcn.replace(/\\/g, '_')}_${method}`.toLowerCase();
  if (index > 0) name += `_${index}`;
  name = name.replace(/(bundle|controller)_/g, '_');
  if (method.endsWith('Action') || method.endsWith('_action')) name = name.replace(/action(_\d+)?$/, '$1');
  return name.replaceAll('__', '_');
}
