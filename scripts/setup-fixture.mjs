// Installe les dépendances de fixtures/symfony-app, réchauffe son cache (dev) et régénère les
// données figées utilisées par les tests (packages/server/test/data/).
//
// Facultatif : `npm test` n'en a pas besoin. C'est utile pour tester l'extension à la main
// sur un vrai projet (F5) et pour régénérer les données figées après une modification de la fixture.
//
// Prérequis : PHP >= 8.2 et Composer dans le PATH.
// Usage : npm run fixture:setup

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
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
console.log('Fixture prête :', fixture);
