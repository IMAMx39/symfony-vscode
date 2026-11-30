import { stat } from 'node:fs/promises';
import path from 'node:path';
import { type BundleInfo, discoverBundles } from './bundles';
import { readTwigConfig } from './twigConfig';

export type TemplateRootOrigin = 'config' | 'bundle-override' | 'bundle' | 'default' | 'form-theme';

export interface TemplateRoot {
  /** Dossier absolu. */
  dir: string;
  /** Namespace sans `@` ; '' = namespace principal. */
  namespace: string;
  origin: TemplateRootOrigin;
}

export interface TemplateRootsDiscovery {
  /** Dans l'ordre de recherche du FilesystemLoader de Twig. */
  roots: TemplateRoot[];
  /** vendor/ a pu être lu : les namespaces de bundles sont connus. */
  vendorAvailable: boolean;
}

async function isDir(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** `TwigBundle` → `Twig` (TwigExtension::normalizeBundleName). */
function bundleNamespace(bundleName: string): string {
  return bundleName.endsWith('Bundle') ? bundleName.slice(0, -'Bundle'.length) : bundleName;
}

/** Dossiers de templates d'un bundle : Resources/views (classique) ou templates/ (moderne). */
function bundleTemplateDirs(bundle: BundleInfo): string[] {
  const dirs = [path.join(bundle.dir, 'Resources/views'), path.join(bundle.dir, 'templates')];
  // AbstractBundle : la classe est dans src/ mais getPath() renvoie la racine du paquet.
  if (path.basename(bundle.dir) === 'src') dirs.push(path.join(path.dirname(bundle.dir), 'templates'));
  return dirs;
}

/**
 * Reconstitue statiquement les chemins du loader Twig, dans l'ordre de TwigExtension :
 *   1. twig.paths
 *   2. pour chaque bundle : <default_path>/bundles/<Bundle>/ puis ses propres templates
 *   3. twig.default_path
 *   4. thèmes de formulaire de twig-bridge si symfony/form est installé (ExtensionPass)
 * Seuls les dossiers existants sont gardés.
 */
export async function discoverTemplateRoots(projectRoot: string): Promise<TemplateRootsDiscovery> {
  const [config, bundles] = await Promise.all([readTwigConfig(projectRoot), discoverBundles(projectRoot)]);

  const candidates: TemplateRoot[] = config.paths.map((p) => ({ dir: p.dir, namespace: p.namespace, origin: 'config' }));
  for (const bundle of bundles.bundles) {
    const namespace = bundleNamespace(bundle.name);
    candidates.push({ dir: path.join(config.defaultPath, 'bundles', bundle.name), namespace, origin: 'bundle-override' });
    for (const dir of bundleTemplateDirs(bundle)) candidates.push({ dir, namespace, origin: 'bundle' });
  }
  candidates.push({ dir: config.defaultPath, namespace: '', origin: 'default' });
  if (bundles.installedPackages.has('symfony/form') && bundles.installedPackages.has('symfony/twig-bridge')) {
    candidates.push({
      dir: path.join(projectRoot, 'vendor/symfony/twig-bridge/Resources/views/Form'),
      namespace: '',
      origin: 'form-theme',
    });
  }

  const present = await Promise.all(candidates.map((c) => isDir(c.dir)));
  const seen = new Set<string>();
  const roots = candidates.filter((c, i) => {
    const key = `${c.namespace}\0${c.dir}`;
    if (!present[i] || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { roots, vendorAvailable: bundles.vendorAvailable };
}
