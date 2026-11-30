import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectSymfonyProject, findSymfonyProjects } from '../../src/project/detect';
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

describe('findSymfonyProjects', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'sf-find-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  const symfony = JSON.stringify({ require: { 'symfony/framework-bundle': '7.4.*' } });
  function write(rel: string, content: string): void {
    const file = path.join(tmp, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const roots = async (projectRoot = '') => (await findSymfonyProjects(tmp, projectRoot)).map((p) => path.relative(tmp, p.root));

  it('projet à la racine : pas de recherche plus profonde', async () => {
    write('composer.json', symfony);
    write('tools/x/composer.json', symfony);
    expect(await roots()).toEqual(['']);
  });

  it('monorepo : projets dans des sous-dossiers (2 niveaux), dans l’ordre des noms', async () => {
    write('composer.json', JSON.stringify({ require: { 'php': '>=8.2' } }));
    write('backend/composer.json', symfony);
    write('apps/admin/composer.json', symfony);
    write('apps/admin/sub/composer.json', symfony); // dans un projet déjà trouvé
    write('a/b/c/composer.json', symfony); // trop profond
    expect(await roots()).toEqual([path.join('apps', 'admin'), 'backend']);
  });

  it('ignore vendor/, node_modules/, var/ et les dossiers cachés', async () => {
    write('vendor/x/composer.json', symfony);
    write('node_modules/x/composer.json', symfony);
    write('var/x/composer.json', symfony);
    write('.git/x/composer.json', symfony);
    write('.docker/composer.json', symfony);
    expect(await roots()).toEqual([]);
  });

  it('réglage symfony.projectRoot : ce dossier seulement', async () => {
    write('backend/composer.json', symfony);
    write('other/composer.json', symfony);
    expect(await roots('backend')).toEqual(['backend']);
    expect(await roots('nope')).toEqual([]);
    expect(await roots(path.join(tmp, 'other'))).toEqual(['other']);
  });
});
