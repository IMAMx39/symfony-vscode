// Installe les dépendances de fixtures/symfony-app, réchauffe son cache (dev) et régénère les
// données figées utilisées par les tests (packages/server/test/data/).
//
// Facultatif : `npm test` n'en a pas besoin. C'est utile pour tester l'extension à la main
// sur un vrai projet (F5) et pour régénérer les données figées après une modification de la fixture.
//
// Prérequis : PHP >= 8.2 et Composer dans le PATH.
// Usage : npm run fixture:setup

import { execFileSync, spawnSync } from 'node:child_process';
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

// Dépréciations de la compilation du conteneur (<classe>Deprecations.log, tableau PHP sérialisé) :
// chemins de cette machine remplacés par /app, comme dans un conteneur Docker. La re-sérialisation
// est faite par PHP (longueurs de chaînes en octets).
const deprecationsLog = path.join(cacheDir, xmlName.replace(/\.xml$/, 'Deprecations.log'));
writeFileSync(
  path.join(dataDir, 'containerDeprecations.log'),
  run(
    'php',
    [
      '-r',
      `$root = $argv[1];
$map = function ($v) use (&$map, $root) {
    if (is_array($v)) return array_map($map, $v);
    if (is_string($v) && stripos($v, $root) === 0) return '/app'.str_replace('\\\\', '/', substr($v, strlen($root)));
    return $v;
};
echo serialize($map(unserialize(file_get_contents($argv[2]))));`,
      fixture,
      deprecationsLog,
    ],
    true,
  ),
);
console.log(`Données figées : ${path.basename(deprecationsLog)} → ${path.relative(repo, dataDir)}/containerDeprecations.log`);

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
// Fonctions, filtres et tests Twig selon debug:twig (oracle des tests ; loader_paths contient des
// chemins de cette machine : non conservé).
const twig = JSON.parse(run('php', ['bin/console', 'debug:twig', '--format=json'], true));
const debugTwig = { functions: twig.functions, filters: twig.filters, tests: twig.tests, globals: Object.keys(twig.globals ?? {}) };
writeFileSync(path.join(dataDir, 'debug-twig.json'), JSON.stringify(debugTwig, null, 4) + '\n');
console.log(`Données figées : debug:twig → ${path.relative(repo, dataDir)}/debug-twig.json`);

// Table de repli embarquée (projets sans vendor/) : extensions que Twig\Environment ajoute
// toujours (CoreExtension, EscaperExtension), avec la signature affichée par debug:twig.
const coreNames = JSON.parse(
  run(
    'php',
    [
      '-r',
      `require 'vendor/autoload.php';
$out = ['filters' => [], 'functions' => [], 'tests' => []];
foreach ([new Twig\\Extension\\CoreExtension(), new Twig\\Extension\\EscaperExtension()] as $ext) {
    foreach ($ext->getFilters() as $c) $out['filters'][] = $c->getName();
    foreach ($ext->getFunctions() as $c) $out['functions'][] = $c->getName();
    foreach ($ext->getTests() as $c) $out['tests'][] = $c->getName();
}
echo json_encode($out);`,
    ],
    true,
  ),
);
const builtinTwig = {};
for (const kind of ['filters', 'functions', 'tests']) {
  const signatures = Array.isArray(twig[kind]) ? {} : twig[kind];
  builtinTwig[kind] = Object.fromEntries([...new Set(coreNames[kind])].sort().map((name) => [name, signatures[name] ?? null]));
}
const builtinTwigFile = path.join(repo, 'packages/server/src/sources/twig/builtinTwig.json');
mkdirSync(path.dirname(builtinTwigFile), { recursive: true });
writeFileSync(builtinTwigFile, JSON.stringify(builtinTwig, null, 2) + '\n');
console.log(`Table de repli : fonctions, filtres et tests du cœur de Twig → ${path.relative(repo, builtinTwigFile)}`);

// Table de repli embarquée (projets sans vendor/) : événements des classes *Events connues
// (constante et classe d'événement de l'annotation @Event). Même liste que KNOWN_EVENT_CLASSES
// (packages/server/src/sources/events/events.ts) ; les classes absentes de la fixture sont ignorées.
const eventClasses = [
  'Symfony\\Component\\HttpKernel\\KernelEvents',
  'Symfony\\Component\\Console\\ConsoleEvents',
  'Symfony\\Component\\Form\\FormEvents',
  'Symfony\\Component\\Security\\Http\\SecurityEvents',
  'Symfony\\Component\\Security\\Core\\AuthenticationEvents',
  'Symfony\\Component\\Workflow\\WorkflowEvents',
];
const builtinEvents = JSON.parse(
  run(
    'php',
    [
      '-r',
      `require 'vendor/autoload.php';
$out = [];
foreach (json_decode($argv[1], true) as $class) {
    if (!class_exists($class)) continue;
    foreach ((new ReflectionClass($class))->getReflectionConstants() as $c) {
        if (!is_string($c->getValue())) continue;
        preg_match('/@Event\\\\("\\\\\\\\?([^"]+)"\\\\)/', (string) $c->getDocComment(), $m);
        $out[$c->getValue()] = ['constant' => $class.'::'.$c->getName(), 'eventClass' => $m[1] ?? null];
    }
}
ksort($out);
echo json_encode($out);`,
      JSON.stringify(eventClasses),
    ],
    true,
  ),
);
const builtinEventsFile = path.join(repo, 'packages/server/src/sources/events/builtinEvents.json');
mkdirSync(path.dirname(builtinEventsFile), { recursive: true });
writeFileSync(builtinEventsFile, JSON.stringify(builtinEvents, null, 2) + '\n');
console.log(`Table de repli : ${Object.keys(builtinEvents).length} événements des classes *Events → ${path.relative(repo, builtinEventsFile)}`);

// Clés de configuration : config:dump-reference de chaque extension (oracle des tests et données du
// lecteur de la console), et table de repli = formes du config/reference.php de la fixture (Symfony 7.4).
const dumpDir = path.join(dataDir, 'dump-reference');
mkdirSync(dumpDir, { recursive: true });
// Sans argument, la commande écrit la liste des extensions sur stderr.
const aliasTable = spawnSync('php', ['bin/console', 'config:dump-reference', '--no-ansi'], { cwd: fixture, encoding: 'utf8' }).stderr;
const aliases = [...aliasTable.matchAll(/^\s+\w+Bundle\s+(\w+)\s*$/gm)].map((m) => m[1]);
for (const alias of aliases) {
  writeFileSync(path.join(dumpDir, `${alias}.yaml`), run('php', ['bin/console', 'config:dump-reference', alias, '--format=yaml', '--no-ansi'], true));
}
console.log(`Données figées : config:dump-reference (${aliases.join(', ')}) → ${path.relative(repo, dumpDir)}/`);
const reference = readFileSync(path.join(fixture, 'config/reference.php'), 'utf8');
const shapes = [...reference.matchAll(/\/\*\*[\s\S]*?\*\//g)].map((m) => m[0]).find((c) => c.includes('@psalm-type ConfigType'));
if (!shapes) throw new Error('config/reference.php : formes introuvables');
const builtinConfigFile = path.join(repo, 'packages/server/src/sources/config/builtinConfigReference.json');
mkdirSync(path.dirname(builtinConfigFile), { recursive: true });
writeFileSync(builtinConfigFile, JSON.stringify({ source: 'fixtures/symfony-app/config/reference.php', shapes }, null, 2) + '\n');
console.log(`Table de repli : formes de config/reference.php → ${path.relative(repo, builtinConfigFile)}`);

console.log('Fixture prête :', fixture);
