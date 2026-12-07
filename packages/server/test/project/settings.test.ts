import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../src/project/settings';

describe('normalizeSettings', () => {
  it('renvoie les valeurs par défaut pour une entrée vide ou invalide', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings('n’importe quoi')).toEqual(DEFAULT_SETTINGS);
  });

  it('garde les valeurs valides et remplace les invalides', () => {
    const s = normalizeSettings({
      executor: 'docker',
      dockerService: 'php',
      dockerWorkdir: '/app',
      consolePath: 42,
      phpPath: '',
      unknown: true,
    });
    expect(s).toEqual({
      ...DEFAULT_SETTINGS,
      executor: 'docker',
      dockerService: 'php',
      dockerWorkdir: '/app',
    });
  });

  it('racine du projet et familles de diagnostics (objet imbriqué, comme getConfiguration)', () => {
    expect(DEFAULT_SETTINGS.projectRoot).toBe('');
    expect(DEFAULT_SETTINGS.diagnostics).toEqual({ templates: true, routes: true, translations: true, services: true, doctrine: true, deprecations: true, config: true, twig: true });
    const s = normalizeSettings({ projectRoot: ' backend ', diagnostics: { translations: false, routes: 'non', doctrine: false, deprecations: false, config: false, twig: false } });
    expect(s.projectRoot).toBe('backend');
    expect(s.diagnostics).toEqual({ templates: true, routes: true, translations: false, services: true, doctrine: false, deprecations: false, config: false, twig: false });
  });

  it('inlay hints : traductions actives, routes inactives par défaut', () => {
    expect(DEFAULT_SETTINGS.inlayHints).toEqual({ translations: true, routes: false });
    expect(normalizeSettings({ inlayHints: { translations: false, routes: true } }).inlayHints).toEqual({ translations: false, routes: true });
    expect(normalizeSettings({ inlayHints: { routes: 'oui' } }).inlayHints).toEqual({ translations: true, routes: false });
  });

  it('CodeLens activés par défaut, désactivables', () => {
    expect(DEFAULT_SETTINGS.codeLens).toBe(true);
    expect(normalizeSettings({ codeLens: false }).codeLens).toBe(false);
    expect(normalizeSettings({ codeLens: 'non' }).codeLens).toBe(true);
    expect(DEFAULT_SETTINGS.accessCodeLens).toBe(true);
    expect(normalizeSettings({ accessCodeLens: false }).accessCodeLens).toBe(false);
  });

  it('retombe sur "local" pour un exécuteur inconnu', () => {
    expect(normalizeSettings({ executor: 'ssh' }).executor).toBe('local');
  });
});
