// Index des routes : fusion de la source « console » (debug:router, qui fait foi) et du parsing
// statique (attributs #[Route], YAML, XML), qui apporte les emplacements dans le code.

export type RouteSource = 'console' | 'attribute' | 'yaml' | 'xml';

/** Position 0-based (colonnes UTF-16). */
export interface SourceLocation {
  path: string;
  line: number;
  character: number;
}

export type RouteValue = string | number | boolean | null;

export interface RouteInfo {
  name: string;
  /** Chemin final, préfixes appliqués, sans exigences inline (`/blog/{slug}`). */
  path: string;
  /** En majuscules ; vide = toutes les méthodes (ANY). */
  methods: string[];
  /** `Classe::méthode`, ou `Classe` pour un contrôleur invocable. */
  controller?: string;
  /** Valeurs par défaut des paramètres (sans `_controller`). */
  defaults: Record<string, RouteValue>;
  requirements: Record<string, string>;
  source: RouteSource;
  /** Où la route est déclarée (attribut, clé YAML, élément XML). */
  declaration?: SourceLocation;
  /** Nom de la méthode du contrôleur, quand il est connu sans résolution. */
  controllerLocation?: SourceLocation;
}

export interface RouteParameter {
  name: string;
  required: boolean;
  requirement?: string;
  default?: RouteValue;
}

/** Paramètres du chemin, dans l'ordre ; facultatif = a une valeur par défaut. */
export function routeParameters(route: Pick<RouteInfo, 'path' | 'defaults' | 'requirements'>): RouteParameter[] {
  const params: RouteParameter[] = [];
  for (const m of route.path.matchAll(/\{!?([\w\x80-￿]+)\}/g)) {
    const name = m[1]!;
    const hasDefault = Object.hasOwn(route.defaults, name);
    const requirement = route.requirements[name];
    params.push({
      name,
      required: !hasDefault,
      ...(requirement !== undefined ? { requirement } : {}),
      ...(hasDefault ? { default: route.defaults[name] ?? null } : {}),
    });
  }
  return params;
}

export interface RouteMergeInput {
  staticRoutes: readonly RouteInfo[];
  /** Le parsing statique a pu lire toute la configuration de routing. */
  staticComplete: boolean;
  /** Résultat de debug:router, s'il a pu être obtenu. */
  console?: readonly RouteInfo[];
  /** Routes dont le fichier a changé après le passage de la console : la version statique fait foi. */
  preferStatic?: ReadonlySet<string>;
}

export class RouteIndex {
  private constructor(
    private readonly byName: ReadonlyMap<string, RouteInfo>,
    /** On connaît toutes les routes : un nom absent est vraiment inconnu. */
    readonly complete: boolean,
    readonly hasConsoleData: boolean,
  ) {}

  static empty(): RouteIndex {
    return new RouteIndex(new Map(), false, false);
  }

  static merge(input: RouteMergeInput): RouteIndex {
    const byName = new Map<string, RouteInfo>();
    for (const r of input.console ?? []) byName.set(r.name, r);
    for (const s of input.staticRoutes) {
      const fromConsole = byName.get(s.name);
      if (!fromConsole || input.preferStatic?.has(s.name)) {
        byName.set(s.name, s);
      } else {
        byName.set(s.name, {
          ...fromConsole,
          ...(s.declaration ? { declaration: s.declaration } : {}),
          ...(s.controllerLocation ? { controllerLocation: s.controllerLocation } : {}),
        });
      }
    }
    return new RouteIndex(byName, input.console !== undefined || input.staticComplete, input.console !== undefined);
  }

  get size(): number {
    return this.byName.size;
  }

  names(): string[] {
    return [...this.byName.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  get(name: string): RouteInfo | undefined {
    return this.byName.get(name);
  }

  all(): RouteInfo[] {
    return [...this.byName.values()];
  }

  private controllers: Map<string, RouteInfo[]> | undefined;

  /** Routes d'un contrôleur (`Classe::méthode`, ou `Classe` pour un contrôleur invocable). */
  forController(controller: string): readonly RouteInfo[] {
    if (!this.controllers) {
      this.controllers = new Map();
      for (const route of this.byName.values()) {
        if (!route.controller) continue;
        const key = route.controller.replace(/^\\/, '');
        this.controllers.set(key, [...(this.controllers.get(key) ?? []), route]);
      }
    }
    return this.controllers.get(controller) ?? [];
  }
}
