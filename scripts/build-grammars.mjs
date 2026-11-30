// Régénère les grammaires tree-sitter (.wasm) versionnées dans packages/server/grammars/.
//
// Ce script n'est PAS nécessaire au build normal : les .wasm sont versionnés.
// On ne le relance que pour changer de version de grammaire.
//
// - PHP et YAML : .wasm pré-compilés extraits des tarballs npm (sans `npm install`,
//   qui déclencherait une compilation native node-gyp inutile).
// - Twig : les .wasm publiés (npm et dépôt) utilisent l'ancien format `dylink`
//   refusé par web-tree-sitter >= 0.25 ; on recompile donc depuis les sources avec
//   tree-sitter-cli, qui télécharge lui-même wasi-sdk (~600 Mo, mis en cache).
//
// Prérequis : git, tar (inclus dans Windows 10+), accès réseau.

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TREE_SITTER_CLI = '0.27.2';
const GRAMMARS = {
  php: { npm: 'tree-sitter-php@0.24.2', file: 'tree-sitter-php.wasm' },
  yaml: { npm: '@tree-sitter-grammars/tree-sitter-yaml@0.7.1', file: 'tree-sitter-yaml.wasm' },
  twig: {
    git: 'https://github.com/gbprod/tree-sitter-twig.git',
    commit: '2208d2a3c3ee7ef378e97df2e51c18feb7ee9dfc', // v1.1.0 + correctifs d'août 2026
  },
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'packages/server/grammars');
const work = mkdtempSync(path.join(tmpdir(), 'sf-grammars-'));
const isWin = process.platform === 'win32';

function run(cmd, args, cwd = work) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  // `npm`/`npx` sont des .cmd sous Windows : ils exigent un shell.
  return execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], shell: isWin && /^np[mx]$/.test(cmd) })
    .toString()
    .trim();
}

try {
  mkdirSync(outDir, { recursive: true });

  for (const name of ['php', 'yaml']) {
    const { npm, file } = GRAMMARS[name];
    const tarball = run('npm', ['pack', npm, '--silent']).split(/\r?\n/).pop();
    run('tar', ['-xzf', tarball, `package/${file}`]);
    cpSync(path.join(work, 'package', file), path.join(outDir, `tree-sitter-${name}.wasm`));
  }

  const twigSrc = path.join(work, 'twig');
  run('git', ['clone', '--quiet', GRAMMARS.twig.git, twigSrc]);
  run('git', ['checkout', '--quiet', GRAMMARS.twig.commit], twigSrc);
  // Sortie relative : sous Windows, npx passe par un shell et un chemin avec espaces serait coupé.
  run('npx', ['--yes', `tree-sitter-cli@${TREE_SITTER_CLI}`, 'build', '--wasm', '-o', 'out.wasm', '.'], twigSrc);
  cpSync(path.join(twigSrc, 'out.wasm'), path.join(outDir, 'tree-sitter-twig.wasm'));

  writeFileSync(
    path.join(outDir, 'VERSIONS.json'),
    JSON.stringify({ treeSitterCli: TREE_SITTER_CLI, ...GRAMMARS }, null, 2) + '\n',
  );
  console.log(`Grammaires écrites dans ${outDir}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
