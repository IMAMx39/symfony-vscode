// Installe les dépendances de fixtures/symfony-app, réchauffe son cache (dev) et régénère les
// données figées utilisées par les tests (packages/server/test/data/).
//
// Facultatif : `npm test` n'en a pas besoin. C'est utile pour tester l'extension à la main
// sur un vrai projet (F5) et pour régénérer les données figées après une modification de la fixture.
//
// Prérequis : PHP >= 8.2 et Composer dans le PATH.
// Usage : npm run fixture:setup

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(repo, 'fixtures/symfony-app');
const dataDir = path.join(repo, 'packages/server/test/data');
const isWin = process.platform === 'win32';

function run(cmd, args, capture = false) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  // composer est un .bat sous Windows : il exige un shell.
  const out = execFileSync(cmd, args, {
    cwd: fixture,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    shell: isWin && cmd === 'composer',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out?.toString() ?? '';
}

run('composer', ['install', '--no-interaction', '--no-progress']);
run('php', ['bin/console', 'cache:warmup', '--env=dev']);

mkdirSync(dataDir, { recursive: true });
const routes = JSON.parse(run('php', ['bin/console', 'debug:router', '--format=json'], true));
writeFileSync(path.join(dataDir, 'debug-router.json'), JSON.stringify(routes, null, 4) + '\n');
console.log(`Données figées : ${Object.keys(routes).length} routes → ${path.relative(repo, dataDir)}/debug-router.json`);

// XML du conteneur : la racine du projet (chemin de cette machine) est remplacée par /app,
// comme dans un conteneur Docker. Aucun chemin local ne se retrouve dans le dépôt.
const cacheDir = path.join(fixture, 'var/cache/dev');
const xmlName = readdirSync(cacheDir).find((f) => f.endsWith('DebugContainer.xml'));
if (!xmlName) throw new Error(`XML du conteneur introuvable dans ${cacheDir}`);
const escaped = fixture.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const xml = readFileSync(path.join(cacheDir, xmlName), 'utf8').replace(
  new RegExp(`${escaped}([^<"]*)`, 'gi'),
  (_m, rest) => `/app${rest.replaceAll('\\', '/')}`,
);
writeFileSync(path.join(dataDir, 'container.xml'), xml);
console.log(`Données figées : ${xmlName} → ${path.relative(repo, dataDir)}/container.xml`);

// Services privés retirés du XML (inlinés ou inutilisés) : ContainerXXX/removed-ids.php du
// conteneur courant, désigné par le fichier PHP voisin du XML. Il ne contient que des ID.
const loader = readFileSync(path.join(cacheDir, xmlName.replace(/\.xml$/, '.php')), 'utf8');
const containerDir = /__DIR__\s*\.\s*'\/(Container\w+)\//.exec(loader)?.[1];
if (!containerDir) throw new Error('Dossier du conteneur compilé introuvable');
writeFileSync(path.join(dataDir, 'removed-ids.php'), readFileSync(path.join(cacheDir, containerDir, 'removed-ids.php'), 'utf8'));
console.log(`Données figées : ${containerDir}/removed-ids.php → ${path.relative(repo, dataDir)}/removed-ids.php`);

// Options de chaque type de formulaire selon debug:form (oracle des tests) : propres, surchargées,
// héritées des parents et apportées par les extensions.
const formTypes = JSON.parse(run('php', ['bin/console', 'debug:form', '--format=json'], true));
const formOptions = {};
for (const type of [...formTypes.builtin_form_types, ...formTypes.service_form_types].sort()) {
  const { options } = JSON.parse(run('php', ['bin/console', 'debug:form', type, '--format=json'], true));
  const all = new Set([
    ...options.own,
    ...Object.values(options.overridden ?? {}).flat(),
    ...Object.values(options.parent ?? {}).flat(),
    ...Object.values(options.extension ?? {}).flat(),
    ...(options.required ?? []),
  ]);
  formOptions[type] = [...all].sort();
}
writeFileSync(path.join(dataDir, 'debug-form.json'), JSON.stringify(formOptions, null, 4) + '\n');
console.log(`Données figées : ${Object.keys(formOptions).length} types de formulaire → ${path.relative(repo, dataDir)}/debug-form.json`);

// Table de repli embarquée dans le serveur (projets sans vendor/) : types natifs seulement.
const builtin = Object.fromEntries(Object.entries(formOptions).filter(([type]) => !type.startsWith('App\\')));
const builtinFile = path.join(repo, 'packages/server/src/sources/forms/builtinFormOptions.json');
writeFileSync(builtinFile, JSON.stringify(builtin, null, 2) + '\n');
console.log(`Table de repli : ${Object.keys(builtin).length} types natifs → ${path.relative(repo, builtinFile)}`);
console.log('Fixture prête :', fixture);
