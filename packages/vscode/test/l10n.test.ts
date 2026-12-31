// Textes du client, de la vue des traductions et du manifeste : anglais par défaut, tables
// françaises complètes et sans reste.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const json = (file: string) => JSON.parse(read(file)) as Record<string, string>;
const code = (file: string) => read(file).replace(/\/\*[*\s][\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

const FRENCH = /[«»’éèêàçÉÀ]/;
const placeholders = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

describe('traductions du client', () => {
  const client = ['src/extension.ts', 'src/translationsPanel.ts'].map(code);
  const webview = code('media/translations.js');
  const fr = json('l10n/bundle.l10n.fr.json');

  it('traduit chaque message, sans reste', () => {
    const used = new Set<string>();
    for (const text of client) {
      const calls = [...text.matchAll(/vscode\.l10n\.t\(\s*(?:'([^'\\]*)')?/g)];
      for (const m of calls) {
        expect(m[1], `chaîne littérale attendue : ${text.slice(m.index, m.index + 60)}`).toBeDefined();
        used.add(m[1]!);
      }
    }
    for (const m of webview.matchAll(/(?<![\w.$])t\('([^'\\]*)'/g)) used.add(m[1]!);
    expect(used.size).toBeGreaterThan(50);
    expect(Object.keys(fr).sort()).toEqual([...used].sort());
    for (const [en, translated] of Object.entries(fr)) expect(placeholders(translated), en).toEqual(placeholders(en));
  });

  it('ne laisse pas de texte français dans le code', () => {
    for (const text of [...client, webview]) expect(text.split('\n').filter((l) => FRENCH.test(l))).toEqual([]);
  });

  it('page de bienvenue : médias dans les deux langues, commandes existantes', () => {
    const { contributes } = JSON.parse(read('package.json')) as {
      contributes: { commands: Array<{ command: string }>; walkthroughs: Array<{ steps: Array<{ media: { markdown: string }; completionEvents?: string[] }> }> };
    };
    const steps = contributes.walkthroughs.flatMap((w) => w.steps);
    expect(steps.length).toBeGreaterThan(0);
    for (const { media } of steps) {
      expect(read(media.markdown)).not.toMatch(FRENCH);
      expect(read(media.markdown.replace(/\.md$/, '.nls.fr.md')).trim()).not.toBe('');
    }
    const known = new Set(contributes.commands.map((c) => c.command));
    const texts = [...Object.values(json('package.nls.json')), ...Object.values(json('package.nls.fr.json')), ...steps.flatMap((s) => s.completionEvents ?? [])];
    const used = texts.flatMap((t) => [...t.matchAll(/ommand:(symfony\.\w+)/g)].map((m) => m[1]!));
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((c) => !known.has(c))).toEqual([]);
  });

  it('n’écrit aucun texte dans la feuille de style', () => {
    const contents = [...read('media/translations.css').matchAll(/content:\s*([^;]+);/g)].map((m) => m[1]!);
    expect(contents.filter((c) => /['"].*[a-z]/i.test(c))).toEqual([]);
  });

  it('traduit le manifeste', () => {
    const manifest = read('package.json');
    const keys = [...manifest.matchAll(/"%([\w.]+)%"/g)].map((m) => m[1]!).sort();
    expect(keys.length).toBeGreaterThan(20);
    expect(manifest).not.toMatch(FRENCH);
    expect((JSON.parse(manifest) as { l10n?: string }).l10n).toBe('./l10n');
    expect(Object.keys(json('package.nls.json')).sort()).toEqual(keys);
    expect(Object.keys(json('package.nls.fr.json')).sort()).toEqual(keys);
    // VS Code n'interprète pas le Markdown des descriptions de la page de bienvenue (liens exceptés).
    for (const file of ['package.nls.json', 'package.nls.fr.json']) {
      for (const [key, text] of Object.entries(json(file))) if (key.startsWith('walkthrough.')) expect(text).not.toContain('`');
    }
    for (const text of Object.values(json('package.nls.json'))) expect(text).not.toMatch(FRENCH);
  });
});
