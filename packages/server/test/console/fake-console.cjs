// Faux `bin/console` pour les tests, lancé avec `node` à la place de `php`.
//   echo <mots…>                  → écrit les mots sur stdout, code 0
//   fail <code> <msg>             → écrit msg sur stderr, sort avec <code>
//   sleep <ms>                    → attend puis sort avec 0
//   flood <octets>                → écrit <octets> octets sur stdout
//   cwd                           → écrit le répertoire courant
//   debug:router --format=json    → données figées (test/data/debug-router.json)
//   cache:warmup                  → succès
//   --version                     → version de Symfony (comme la vraie console)
const fs = require('node:fs');
const path = require('node:path');

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'echo':
    process.stdout.write(rest.join(' '));
    break;
  case 'fail':
    process.stderr.write(rest.slice(1).join(' '));
    process.exit(Number(rest[0]));
    break;
  case 'sleep':
    setTimeout(() => process.exit(0), Number(rest[0]));
    break;
  case 'flood':
    process.stdout.write('x'.repeat(Number(rest[0])));
    break;
  case 'cwd':
    process.stdout.write(process.cwd());
    break;
  case 'debug:router':
    process.stdout.write(fs.readFileSync(path.join(__dirname, '../data/debug-router.json')));
    break;
  case '--version':
    process.stdout.write('Symfony 7.4.0 (env: dev, debug: true) #StandWithUkraine https://sf.to/ukraine\n');
    break;
  case 'cache:warmup':
    process.stdout.write(' [OK] Cache warmed.');
    break;
  default:
    process.stderr.write(`commande inconnue : ${cmd}`);
    process.exit(2);
}
