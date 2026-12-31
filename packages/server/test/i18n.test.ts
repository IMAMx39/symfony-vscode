// Messages : anglais par défaut, table française complète et sans reste.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatDiagnosis } from '../src/features/diagnose';
import { setLocale, t } from '../src/i18n';
import fr from '../src/i18n/fr.json';
import { formatStatus } from '../src/project/status';

const SRC = path.resolve(import.meta.dirname, '../src');
const FRENCH = /[«»’éèêàçÉÀ]/;

/** Code sans ses commentaires (rédigés en français) ; numéros de ligne gardés. */
function withoutComments(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
    .replace(/(^|\s)\/\*\*?\s[\s\S]*?\*\//gm, (c) => c.replace(/[^\n]/g, ' '));
}

const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !f.startsWith('i18n'))
  .map((f) => ({ file: f, text: withoutComments(readFileSync(path.join(SRC, f), 'utf8')) }));

/** Premier argument des appels `t('…')` ; `undefined` s'il n'est pas une chaîne littérale. */
function messagesIn(text: string): Array<string | undefined> {
  return [...text.matchAll(/(?<![\w.$])t\(\s*(?:'((?:[^'\\]|\\.)*)'|(?=[^)]))/g)].map((m) => m[1]?.replace(/\\(.)/g, '$1'));
}

const placeholders = (s: string): string[] => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

afterEach(() => setLocale('fr'));

describe('messages', () => {
  it('uses English by default and French when the editor is in French', () => {
    for (const locale of [undefined, 'en', 'en-US', 'de', 'constructor']) {
      setLocale(locale);
      expect(t('Unknown route: "{0}"', 'x')).toBe('Unknown route: "x"');
    }
    for (const locale of ['fr', 'fr-CA', 'FR_fr']) {
      setLocale(locale);
      expect(t('Unknown route: "{0}"', 'x')).toBe('Route inconnue : « x »');
    }
  });

  it('does not expand placeholders found in the arguments', () => {
    setLocale('en');
    expect(t('Add "{0}" to {1}', '{1}', 'a.yaml')).toBe('Add "{1}" to a.yaml');
  });

  it('has a French translation for every message, and no leftover', () => {
    const used = new Set<string>();
    for (const { file, text } of sources) {
      for (const message of messagesIn(text)) {
        expect(message, `${file} : t() attend une chaîne littérale`).toBeDefined();
        used.add(message!);
      }
    }
    expect(used.size).toBeGreaterThan(200);
    expect(Object.keys(fr).sort()).toEqual([...used].sort());
  });

  it('keeps the placeholders in the translations', () => {
    for (const [en, translated] of Object.entries(fr)) expect(placeholders(translated), en).toEqual(placeholders(en));
  });

  it('leaves no French string in the code', () => {
    const found: string[] = [];
    for (const { file, text } of sources) {
      text.split('\n').forEach((line, i) => {
        if (FRENCH.test(line)) found.push(`${file}:${i + 1} ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });

  it('writes the reports in English', () => {
    setLocale('en');
    expect(formatStatus({ indexing: true, projects: [], heapMb: 42 })).toBe('Indexing…\n\nNo Symfony project detected.\nServer memory: 42 MB');
    expect(formatDiagnosis({ folders: ['/app'], projects: [] })).not.toMatch(FRENCH);
  });
});
