// Build du monorepo avec esbuild.
//
// - packages/server/dist/server.js      : serveur LSP autonome (réutilisable par Zed)
// - packages/server/dist/wasm/*.wasm    : runtime web-tree-sitter + grammaires
// - packages/vscode/dist/extension.js   : client VS Code
// - packages/vscode/dist/server/        : copie du serveur embarquée dans l'extension
//
// Usage : node scripts/build.mjs [--watch]

import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'packages/server');
const clientDir = path.join(root, 'packages/vscode');
const watch = process.argv.includes('--watch');

const requireFromServer = createRequire(path.join(serverDir, 'package.json'));

function copyServerAssets() {
  const wasmOut = path.join(serverDir, 'dist/wasm');
  mkdirSync(wasmOut, { recursive: true });
  cpSync(requireFromServer.resolve('web-tree-sitter/web-tree-sitter.wasm'), path.join(wasmOut, 'web-tree-sitter.wasm'));
  const grammarsDir = path.join(serverDir, 'grammars');
  for (const file of readdirSync(grammarsDir)) {
    if (file.endsWith('.wasm')) cpSync(path.join(grammarsDir, file), path.join(wasmOut, file));
  }
  // Les requêtes tree-sitter (.scm) sont lues à l'exécution.
  const queriesDir = path.join(serverDir, 'src/parsing/queries');
  if (existsSync(queriesDir)) cpSync(queriesDir, path.join(serverDir, 'dist/queries'), { recursive: true });

  const embedded = path.join(clientDir, 'dist/server');
  rmSync(embedded, { recursive: true, force: true });
  cpSync(path.join(serverDir, 'dist'), embedded, { recursive: true });
}

/** @type {import('esbuild').Plugin} */
const assetsPlugin = {
  name: 'server-assets',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) return;
      try {
        copyServerAssets();
        if (watch) console.log(`[build] ${new Date().toLocaleTimeString()} ok`);
      } catch (err) {
        console.error('[build] copie des assets impossible :', err);
        if (!watch) process.exitCode = 1;
      }
    });
  },
};

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  // Noms de fonctions gardés : les piles d'erreur des rapports d'utilisateurs restent lisibles (pas de .map dans le .vsix).
  minify: !watch,
  keepNames: true,
  logLevel: 'warning',
};

const serverOptions = {
  ...common,
  entryPoints: [path.join(serverDir, 'src/server.ts')],
  outfile: path.join(serverDir, 'dist/server.js'),
  // web-tree-sitter (version ESM bundlée) lit import.meta.url, vide en sortie CJS.
  define: { 'import.meta.url': '__importMetaUrl' },
  banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
  plugins: [assetsPlugin],
};

const clientOptions = {
  ...common,
  entryPoints: [path.join(clientDir, 'src/extension.ts')],
  outfile: path.join(clientDir, 'dist/extension.js'),
  external: ['vscode'],
};

if (watch) {
  const contexts = await Promise.all([esbuild.context(serverOptions), esbuild.context(clientOptions)]);
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  console.log('[build] watch actif');
} else {
  await Promise.all([esbuild.build(serverOptions), esbuild.build(clientOptions)]);
  console.log('[build] ok');
}
