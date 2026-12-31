// Routes obtenues par `bin/console debug:router --format=json` : la source qui fait foi
// (routes de bundles, imports PHP, conditions d'environnement…).

import { t } from '../../i18n';
import { type RunOptions, runConsole } from '../../console/executor';
import type { RouteInfo, RouteValue } from '../../index/routeIndex';
import type { SymfonySettings } from '../../project/settings';

interface DebugRouterEntry {
  path?: unknown;
  method?: unknown;
  defaults?: unknown;
  requirements?: unknown;
}

function scalars(value: unknown): Record<string, RouteValue> {
  const out: Record<string, RouteValue> = {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    }
  }
  return out;
}

/** Convertit la sortie JSON de debug:router. Tolère du texte avant le JSON (avertissements PHP). */
export function parseDebugRouterJson(output: string): RouteInfo[] {
  const start = output.indexOf('{');
  let data: unknown;
  try {
    data = JSON.parse(start >= 0 ? output.slice(start) : output);
  } catch {
    throw new Error(t('Unreadable debug:router output: {0}', output.trim().slice(0, 200)));
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error(t('Unexpected debug:router output (JSON object expected).'));
  }
  const routes: RouteInfo[] = [];
  for (const [name, raw] of Object.entries(data as Record<string, DebugRouterEntry>)) {
    if (typeof raw !== 'object' || raw === null || typeof raw.path !== 'string') continue;
    const defaults = scalars(raw.defaults);
    const controller = defaults['_controller'];
    delete defaults['_controller'];
    const method = typeof raw.method === 'string' ? raw.method : 'ANY';
    const requirements: Record<string, string> = {};
    for (const [k, v] of Object.entries(scalars(raw.requirements))) requirements[k] = String(v);
    routes.push({
      name,
      path: raw.path,
      methods: method === 'ANY' ? [] : method.split('|'),
      ...(typeof controller === 'string' ? { controller } : {}),
      defaults,
      requirements, // "NO CUSTOM" (chaîne) → {}
      source: 'console',
    });
  }
  return routes;
}

/** Exécute debug:router (local ou docker) ; rejette avec une ConsoleError en cas d'échec. */
export async function loadConsoleRoutes(
  settings: SymfonySettings,
  projectRoot: string,
  options: RunOptions = {},
): Promise<RouteInfo[]> {
  const res = await runConsole(settings, projectRoot, ['debug:router', '--format=json', '--no-interaction'], options);
  return parseDebugRouterJson(res.stdout);
}
