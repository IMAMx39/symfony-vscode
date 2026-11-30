import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Parsers } from '../../src/parsing/parsers';
import { fixtureRoot, sourceAssets } from '../helpers';

describe('Parsers (web-tree-sitter)', () => {
  let parsers: Parsers;
  beforeAll(async () => {
    parsers = await Parsers.load(sourceAssets);
  });

  it('charge les trois grammaires', () => {
    expect(parsers.languages()).toEqual(['php', 'twig', 'yaml']);
  });

  it('parse le PHP de la fixture (contrôleur avec #[Route])', () => {
    const src = readFileSync(path.join(fixtureRoot, 'src/Controller/HomeController.php'), 'utf8');
    const tree = parsers.parse('php', src);
    try {
      expect(tree.rootNode.type).toBe('program');
      expect(tree.rootNode.hasError).toBe(false);
      expect(tree.rootNode.toString()).toContain('attribute');
    } finally {
      tree.delete();
    }
  });

  it('parse le Twig de la fixture', () => {
    const src = readFileSync(path.join(fixtureRoot, 'templates/home/index.html.twig'), 'utf8');
    const tree = parsers.parse('twig', src);
    try {
      expect(tree.rootNode.type).toBe('template');
      expect(tree.rootNode.hasError).toBe(false);
    } finally {
      tree.delete();
    }
  });

  it('parse le YAML de la fixture', () => {
    const src = readFileSync(path.join(fixtureRoot, 'config/services.yaml'), 'utf8');
    const tree = parsers.parse('yaml', src);
    try {
      expect(tree.rootNode.type).toBe('stream');
      expect(tree.rootNode.hasError).toBe(false);
    } finally {
      tree.delete();
    }
  });

  it('un deuxième chargement réutilise le runtime déjà initialisé', async () => {
    const again = await Parsers.load(sourceAssets);
    expect(again.languages()).toEqual(['php', 'twig', 'yaml']);
  });

  it('échoue clairement si une grammaire est absente', async () => {
    await expect(
      Parsers.load({ ...sourceAssets, grammarsDir: path.join(fixtureRoot, 'n-existe-pas') }),
    ).rejects.toThrow(/tree-sitter-php\.wasm/);
  });
});
