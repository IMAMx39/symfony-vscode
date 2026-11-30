import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { psr4Candidates, readComposerInfo } from './composer';

export interface BundleInfo {
  /** Nom court de la classe, ex. `TwigBundle`. */
  name: string;
  fqcn: string;
  /** Dossier du fichier de la classe du bundle. */
  dir: string;
}

export interface BundleDiscovery {
  bundles: BundleInfo[];
  installedPackages: Set<string>;
  vendorAvailable: boolean;
}

// `Vendor\FooBundle\FooBundle::class => ['all' => true, 'dev' => false]`
const BUNDLE_ENTRY = /([\\\w]+)::class\s*=>\s*\[([^\]]*)\]/g;

function enabledIn(envs: string, env: string): boolean {
  const flags = new Map<string, boolean>();
  for (const m of envs.matchAll(/['"](\w+)['"]\s*=>\s*(true|false)/g)) flags.set(m[1]!, m[2] === 'true');
  return flags.get(env) ?? flags.get('all') ?? false;
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bundles actifs dans l'environnement `env` (config/bundles.php), avec leur dossier résolu via
 * l'autoload PSR-4. Les bundles dont la classe est introuvable sont ignorés. Ne lève jamais.
 */
export async function discoverBundles(projectRoot: string, env = 'dev'): Promise<BundleDiscovery> {
  const composer = await readComposerInfo(projectRoot);
  const result: BundleDiscovery = {
    bundles: [],
    installedPackages: composer.installedPackages,
    vendorAvailable: composer.vendorAvailable,
  };

  let source: string;
  try {
    source = await readFile(path.join(projectRoot, 'config/bundles.php'), 'utf8');
  } catch {
    return result;
  }

  for (const [, rawFqcn, envs] of source.matchAll(BUNDLE_ENTRY)) {
    if (!rawFqcn || !enabledIn(envs ?? '', env)) continue;
    const fqcn = rawFqcn.replace(/^\\/, '');
    for (const file of psr4Candidates(composer.psr4, fqcn)) {
      if (await exists(file)) {
        result.bundles.push({ name: fqcn.slice(fqcn.lastIndexOf('\\') + 1), fqcn, dir: path.dirname(file) });
        break;
      }
    }
  }
  return result;
}
