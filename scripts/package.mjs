// Produit compass-symfony.vsix à la racine du dépôt (à lancer après `npm run build`, via `npm run package`).
//
// README.md, CHANGELOG.md et LICENSE vivent à la racine du dépôt (page GitHub) : ils sont copiés
// dans packages/vscode le temps de l'empaquetage (copies ignorées par git). Les liens et images
// relatifs du README sont réécrits par vsce vers le dépôt GitHub (racine, branche par défaut).

import { execFileSync } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = path.join(repo, 'packages/vscode');
const github = 'https://github.com/IMAMx39/symfony-vscode';
const copied = ['README.md', 'CHANGELOG.md', 'LICENSE'];

for (const name of copied) copyFileSync(path.join(repo, name), path.join(extensionDir, name));
try {
  execFileSync(
    'npx',
    [
      '--yes',
      '@vscode/vsce@4.1.1',
      'package',
      '--no-dependencies',
      '--baseContentUrl',
      `${github}/blob/HEAD`,
      '--baseImagesUrl',
      `${github}/raw/HEAD`,
      '-o',
      '../../compass-symfony.vsix', // relatif à packages/vscode (le chemin du dépôt peut contenir des espaces)
    ],
    { cwd: extensionDir, stdio: 'inherit', shell: process.platform === 'win32' },
  );
} finally {
  for (const name of copied) rmSync(path.join(extensionDir, name), { force: true });
}
