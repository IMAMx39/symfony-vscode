// Installe les dépendances de fixtures/symfony-app et réchauffe son cache (dev).
//
// Facultatif : `npm test` n'en a pas besoin. C'est utile pour tester l'extension à la main
// sur un vrai projet (F5) et pour régénérer les données figées (container XML, debug:router).
//
// Prérequis : PHP >= 8.2 et Composer dans le PATH.
// Usage : npm run fixture:setup

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/symfony-app');
const isWin = process.platform === 'win32';

function run(cmd, args) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  // composer est un .bat sous Windows : il exige un shell.
  execFileSync(cmd, args, { cwd: fixture, stdio: 'inherit', shell: isWin && cmd === 'composer' });
}

run('composer', ['install', '--no-interaction', '--no-progress']);
run('php', ['bin/console', 'cache:warmup', '--env=dev']);
console.log('Fixture prête :', fixture);
