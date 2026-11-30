// Faux `bin/console` pour les tests de l'exécuteur, lancé avec `node` à la place de `php`.
//   echo <mots…>        → écrit les mots sur stdout, code 0
//   fail <code> <msg>   → écrit msg sur stderr, sort avec <code>
//   sleep <ms>          → attend puis sort avec 0
//   flood <octets>      → écrit <octets> octets sur stdout
//   cwd                 → écrit le répertoire courant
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
  default:
    process.stderr.write(`commande inconnue : ${cmd}`);
    process.exit(2);
}
