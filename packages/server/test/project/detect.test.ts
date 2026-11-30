import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectSymfonyProject } from '../../src/project/detect';
import { fixtureRoot } from '../helpers';

describe('detectSymfonyProject', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'sf-detect-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('détecte la fixture Symfony', async () => {
    const project = await detectSymfonyProject(fixtureRoot);
    expect(project).not.toBeNull();
    expect(project?.root).toBe(fixtureRoot);
    expect(project?.frameworkBundleConstraint).toMatch(/^7\./);
  });

  it('détecte framework-bundle déclaré dans require-dev', async () => {
    writeFileSync(
      path.join(tmp, 'composer.json'),
      JSON.stringify({ 'require-dev': { 'symfony/framework-bundle': '^6.4' } }),
    );
    expect((await detectSymfonyProject(tmp))?.frameworkBundleConstraint).toBe('^6.4');
  });

  it('ignore un projet PHP sans framework-bundle', async () => {
    writeFileSync(path.join(tmp, 'composer.json'), JSON.stringify({ require: { 'symfony/console': '^7.0' } }));
    expect(await detectSymfonyProject(tmp)).toBeNull();
  });

  it('renvoie null sans composer.json', async () => {
    expect(await detectSymfonyProject(tmp)).toBeNull();
  });

  it('renvoie null (sans lever) si composer.json est invalide', async () => {
    writeFileSync(path.join(tmp, 'composer.json'), '{ pas du json');
    expect(await detectSymfonyProject(tmp)).toBeNull();
  });
});
