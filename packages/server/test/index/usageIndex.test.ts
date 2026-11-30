import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Usage, UsageIndex } from '../../src/index/usageIndex';

const root = path.resolve('/projet');
const at = (line: number, character: number) => ({ start: { line, character }, end: { line, character: character + 3 } });

function usage(kind: Usage['kind'], name: string, file: string, line: number, character = 0, domain?: string): Usage {
  return { kind, name, path: path.join(root, file), range: at(line, character), ...(domain !== undefined ? { domain } : {}) };
}

describe('UsageIndex', () => {
  it('regroupe les usages par type et nom, triés par fichier puis position', () => {
    const index = UsageIndex.empty();
    index.setFile(path.join(root, 'templates/b.html.twig'), [usage('route', 'home', 'templates/b.html.twig', 3, 4)]);
    index.setFile(path.join(root, 'templates/a.html.twig'), [
      usage('route', 'home', 'templates/a.html.twig', 7),
      usage('route', 'home', 'templates/a.html.twig', 2),
      usage('template', 'base.html.twig', 'templates/a.html.twig', 0),
    ]);
    expect(index.usages('route', 'home').map((u) => [path.basename(u.path), u.range.start.line])).toEqual([
      ['a.html.twig', 2],
      ['a.html.twig', 7],
      ['b.html.twig', 3],
    ]);
    expect(index.usages('route', 'base.html.twig')).toEqual([]);
    expect(index.names('template')).toEqual(['base.html.twig']);
    expect(index.size).toBe(4);
    expect(index.fileCount).toBe(2);
  });

  it('setFile remplace les usages du fichier ; removeFile et removeDirectory les retirent', () => {
    const index = UsageIndex.empty();
    const a = path.join(root, 'src/A.php');
    const b = path.join(root, 'src/Sub/B.php');
    index.setFile(a, [usage('service', 'app.mailer', 'src/A.php', 1)]);
    index.setFile(b, [usage('service', 'app.mailer', 'src/Sub/B.php', 1)]);
    expect(index.usages('service', 'app.mailer')).toHaveLength(2);

    index.setFile(a, [usage('parameter', 'app.locale', 'src/A.php', 4)]);
    expect(index.usagesIn(a).map((u) => u.name)).toEqual(['app.locale']);
    expect(index.usagesIn(path.join(root, 'nope.php'))).toEqual([]);
    expect(index.usages('service', 'app.mailer')).toHaveLength(1);
    expect(index.usages('parameter', 'app.locale')).toHaveLength(1);

    expect(index.removeDirectory(path.join(root, 'src/Sub'))).toBe(true);
    expect(index.usages('service', 'app.mailer')).toEqual([]);
    expect(index.removeFile(a)).toBe(true);
    expect(index.removeFile(a)).toBe(false);
    expect(index.size).toBe(0);
  });

  it('setFile sans usage retire le fichier', () => {
    const index = UsageIndex.empty();
    const a = path.join(root, 'src/A.php');
    index.setFile(a, [usage('route', 'x', 'src/A.php', 1)]);
    index.setFile(a, []);
    expect(index.fileCount).toBe(0);
  });

  it('les traductions gardent leur domaine (undefined : inconnu statiquement)', () => {
    const index = UsageIndex.empty();
    index.setFile(path.join(root, 'src/A.php'), [
      usage('translation', 'home.title', 'src/A.php', 1, 0, 'messages'),
      usage('translation', 'home.title', 'src/A.php', 2, 0),
    ]);
    expect(index.usages('translation', 'home.title').map((u) => u.domain)).toEqual(['messages', undefined]);
  });
});
