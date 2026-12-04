// Index des services et paramètres du conteneur : fusion du XML du conteneur compilé (qui fait
// foi) et de l'analyse statique de la config (déclarations, et services privés inutilisés que
// Symfony retire du XML).

import type { SourceLocation } from './routeIndex';

export type ServiceSource = 'container' | 'yaml' | 'resource';

export interface ServiceDefinition {
  id: string;
  class?: string;
  /** Service visé si l'ID est un alias. */
  alias?: string;
  public: boolean;
  abstract: boolean;
  tags: string[];
  source: ServiceSource;
  /** Clé YAML qui déclare le service (ou le prototype `App\:`). */
  declaration?: SourceLocation;
  /**
   * Arguments du constructeur dans le conteneur compilé (XML), dans l'ordre : service injecté, ou
   * undefined pour une autre valeur. Absent si aucun argument n'est un service.
   */
  arguments?: ServiceArgument[];
}

export interface ServiceArgument {
  /** Clé de l'argument (`$name`, ou index), si le XML la donne. */
  key?: string;
  /** Service injecté (`<argument type="service" id="…">`). */
  service?: string;
}

export type ParameterValue = string | number | boolean | null | ParameterValue[] | { [key: string]: ParameterValue };

export interface ParameterInfo {
  name: string;
  value: ParameterValue;
  source: 'container' | 'yaml' | 'kernel';
  declaration?: SourceLocation;
}

/** Écouteur enregistré sur le service `event_dispatcher` du conteneur compilé (appel addListener). */
export interface ContainerListener {
  event: string;
  /** Service qui porte l'écouteur. */
  service: string;
  method: string;
  priority: number;
}

export interface ServiceData {
  services: Map<string, ServiceDefinition>;
  parameters: Map<string, ParameterInfo>;
  /** Écouteurs d'événements (XML du conteneur seulement). */
  listeners?: ContainerListener[];
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class ServiceIndex {
  private constructor(
    private readonly services: ReadonlyMap<string, ServiceDefinition>,
    private readonly parameters: ReadonlyMap<string, ParameterInfo>,
    readonly hasContainer: boolean,
    /** Services retirés du conteneur compilé (removed-ids.php) : ils existent, sans définition. */
    private readonly removedIds: ReadonlySet<string> = new Set(),
    /** Écouteurs d'événements du conteneur compilé. */
    readonly listeners: readonly ContainerListener[] = [],
  ) {}

  static empty(): ServiceIndex {
    return new ServiceIndex(new Map(), new Map(), false);
  }

  static merge(input: { container?: ServiceData; staticData: ServiceData; removedIds?: ReadonlySet<string> }): ServiceIndex {
    const services = new Map(input.staticData.services);
    for (const [id, def] of input.container?.services ?? []) {
      const declaration = services.get(id)?.declaration;
      services.set(id, declaration ? { ...def, declaration } : def);
    }
    const parameters = new Map(input.staticData.parameters);
    for (const [name, p] of input.container?.parameters ?? []) {
      const declaration = parameters.get(name)?.declaration;
      parameters.set(name, declaration ? { ...p, declaration } : p);
    }
    return new ServiceIndex(services, parameters, input.container !== undefined, input.removedIds, input.container?.listeners ?? []);
  }

  get serviceCount(): number {
    return this.services.size;
  }

  get parameterCount(): number {
    return this.parameters.size;
  }

  /** IDs proposés à la complétion : sans services cachés (`.x`) ni abstraits. */
  serviceIds(): string[] {
    return [...this.services.values()]
      .filter((s) => !s.id.startsWith('.') && !s.abstract)
      .map((s) => s.id)
      .sort(byName);
  }

  /** Toutes les définitions (services cachés et abstraits compris). */
  definitions(): ServiceDefinition[] {
    return [...this.services.values()];
  }

  getService(id: string): ServiceDefinition | undefined {
    return this.services.get(id);
  }

  /** Le service existe : défini, ou retiré du conteneur compilé (privé inliné…). */
  hasService(id: string): boolean {
    return this.services.has(id) || this.removedIds.has(id);
  }

  /** Classe d'un service, alias suivis. Un ID inconnu en forme de FQCN est sa propre classe. */
  resolveClass(id: string): string | undefined {
    const seen = new Set<string>();
    let current = id;
    for (;;) {
      if (seen.has(current)) return undefined; // alias circulaire
      seen.add(current);
      const def = this.services.get(current);
      if (!def) return current.includes('\\') ? current : undefined;
      if (def.alias) {
        current = def.alias;
        continue;
      }
      return def.class ?? (current.includes('\\') ? current : undefined);
    }
  }

  private byClass: Map<string, ServiceDefinition[]> | undefined;

  /** Définitions (ni alias ni abstraites) dont la classe est `fqcn`. */
  servicesOfClass(fqcn: string): readonly ServiceDefinition[] {
    if (!this.byClass) {
      this.byClass = new Map();
      for (const def of this.services.values()) {
        if (def.alias || def.abstract || !def.class) continue;
        const cls = def.class.replace(/^\\/, '');
        this.byClass.set(cls, [...(this.byClass.get(cls) ?? []), def]);
      }
    }
    return this.byClass.get(fqcn.replace(/^\\/, '')) ?? [];
  }

  /** Noms proposés à la complétion : sans paramètres de compilation (`.x`). */
  parameterNames(): string[] {
    return [...this.parameters.keys()].filter((n) => !n.startsWith('.')).sort(byName);
  }

  getParameter(name: string): ParameterInfo | undefined {
    return this.parameters.get(name);
  }
}
