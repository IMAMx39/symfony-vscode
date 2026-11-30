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

  it('retombe sur "local" pour un exécuteur inconnu', () => {
    expect(normalizeSettings({ executor: 'ssh' }).executor).toBe('local');
  });
});
