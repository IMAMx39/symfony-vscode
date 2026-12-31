// Index des composants Twig (Symfony UX) : noms, classe, template et props.

import type { ComponentClass, ComponentConfig, ComponentProp } from '../sources/twig/components';
import type { SourceLocation } from './routeIndex';
import type { TemplateIndex } from './templateIndex';

export interface TwigComponent {
  name: string;
  /** Composant à classe ; absent pour un composant anonyme. */
  class?: { fqcn: string; location: SourceLocation; props: ComponentProp[]; live?: NonNullable<ComponentClass['live']> };
  /** Nom logique du template. */
  template: string;
}

/** Nom et template d'un composant à classe, comme TwigComponentPass. */
function classComponentNames(cls: ComponentClass, config: ComponentConfig): { name: string; template: string } {
  const defaults = config.defaults.find((d) => cls.fqcn.startsWith(d.namespace));
  let name = cls.name;
  let unprefixed = name;
  if (name === undefined) {
    if (defaults) {
      unprefixed = cls.fqcn.slice(defaults.namespace.length).replaceAll('\\', ':');
      name = defaults.namePrefix ? `${defaults.namePrefix}:${unprefixed}` : unprefixed;
    } else {
      // Nommage historique (avant 2.13) : nom court de la classe.
      name = cls.fqcn.slice(cls.fqcn.lastIndexOf('\\') + 1);
      unprefixed = name;
    }
  } else if (defaults?.namePrefix && name.startsWith(`${defaults.namePrefix}:`)) {
    unprefixed = name.slice(defaults.namePrefix.length + 1);
  }
  const dir = (defaults?.templateDirectory ?? 'components').replace(/\/+$/, '');
  return { name, template: cls.template ?? `${dir}/${unprefixed!.replaceAll(':', '/')}.html.twig` };
}

export class ComponentIndex {
  private constructor(private readonly byName: ReadonlyMap<string, TwigComponent>) {}

  static empty(): ComponentIndex {
    return new ComponentIndex(new Map());
  }

  static build(config: ComponentConfig, classes: readonly ComponentClass[], templates: TemplateIndex): ComponentIndex {
    const byName = new Map<string, TwigComponent>();
    if (!config.enabled) return new ComponentIndex(byName);
    for (const cls of classes) {
      const { name, template } = classComponentNames(cls, config);
      byName.set(name, { name, template, class: { fqcn: cls.fqcn, location: cls.location, props: cls.props, ...(cls.live ? { live: cls.live } : {}) } });
    }
    const classTemplates = new Set([...byName.values()].map((c) => c.template));
    const prefix = `${config.anonymousDirectory}/`;
    for (const template of templates.names()) {
      if (!template.startsWith(prefix) || !template.endsWith('.html.twig') || classTemplates.has(template)) continue;
      const name = template.slice(prefix.length, -'.html.twig'.length).replace(/\/index$/, '').replaceAll('/', ':');
      if (name !== '' && !byName.has(name)) byName.set(name, { name, template });
    }
    return new ComponentIndex(byName);
  }

  get size(): number {
    return this.byName.size;
  }

  all(): TwigComponent[] {
    return [...this.byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  get(name: string): TwigComponent | undefined {
    return this.byName.get(name);
  }

  /** Composant dont le template porte ce nom logique. */
  forTemplate(template: string): TwigComponent | undefined {
    return [...this.byName.values()].find((c) => c.template === template);
  }
}
