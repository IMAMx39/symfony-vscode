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

  it('traduit le manifeste', () => {
    const manifest = read('package.json');
    const keys = [...manifest.matchAll(/"%([\w.]+)%"/g)].map((m) => m[1]!).sort();
    expect(keys.length).toBeGreaterThan(20);
    expect(manifest).not.toMatch(FRENCH);
    expect((JSON.parse(manifest) as { l10n?: string }).l10n).toBe('./l10n');
    expect(Object.keys(json('package.nls.json')).sort()).toEqual(keys);
    expect(Object.keys(json('package.nls.fr.json')).sort()).toEqual(keys);
    for (const text of Object.values(json('package.nls.json'))) expect(text).not.toMatch(FRENCH);
  });
});
