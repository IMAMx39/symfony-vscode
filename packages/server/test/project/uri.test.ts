import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pathToUri, uriToPath } from '../../src/project/uri';
import { fixtureRoot } from '../helpers';

describe('uri', () => {
  it('fait l’aller-retour chemin → URI → chemin', () => {
    expect(uriToPath(pathToUri(fixtureRoot))).toBe(fixtureRoot);
  });

  it('accepte les URI encodées comme VS Code (lettre de lecteur, espaces)', () => {
    // VS Code envoie « file:///e%3A/symfony%20vscode/... » sous Windows.
    const nodeUri = pathToFileURL(fixtureRoot).href;
    const vscodeStyle = nodeUri.replace(/^file:\/\/\/([a-zA-Z]):/, (_m, d: string) => `file:///${d.toLowerCase()}%3A`);
    expect(path.resolve(uriToPath(vscodeStyle)).toLowerCase()).toBe(fixtureRoot.toLowerCase());
  });

  it('refuse les schémas autres que file:', () => {
    expect(() => uriToPath('untitled:Untitled-1')).toThrow();
  });
});
