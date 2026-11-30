// Résolution d'une classe (ou `Classe::méthode`) → position dans le code, via PSR-4 et tree-sitter.

import { readFile } from 'node:fs/promises';
import type { SourceLocation } from '../../index/routeIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';

const CLASS_LIKE = ['class_declaration', 'interface_declaration', 'trait_declaration', 'enum_declaration'];

export class ControllerLocator {
  constructor(
    private readonly parsers: Parsers,
    private readonly psr4: readonly Psr4Entry[],
  ) {}

  /**
   * Position du nom de la méthode (ou de la classe si la méthode est introuvable).
   * `Classe` seule = contrôleur invocable (`__invoke`). Undefined pour un ID de service.
   */
  locate(controller: string): Promise<SourceLocation | undefined> {
    const [cls, method = '__invoke'] = controller.split('::');
    return this.find(cls ?? '', method);
  }

  /** Position du nom de la classe (ou interface, trait, enum). */
  locateClass(fqcn: string): Promise<SourceLocation | undefined> {
    return this.find(fqcn, undefined);
  }

  private async find(fqcn: string, method: string | undefined): Promise<SourceLocation | undefined> {
    const cls = fqcn.replace(/^\\/, '');
    if (!cls.includes('\\')) return undefined;
    const shortName = cls.slice(cls.lastIndexOf('\\') + 1);
    for (const file of psr4Candidates(this.psr4, cls)) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      const tree = this.parsers.parse('php', text);
      try {
        const classNode = tree.rootNode
          .descendantsOfType(CLASS_LIKE)
          .find((c) => c?.childForFieldName('name')?.text === shortName);
        if (!classNode) continue;
        const methodName = method
          ? classNode
              .descendantsOfType('method_declaration')
              .map((m) => m?.childForFieldName('name'))
              .find((n) => n?.text === method)
          : undefined;
        const target = methodName ?? classNode.childForFieldName('name');
        if (!target) continue;
        return { path: file, line: target.startPosition.row, character: target.startPosition.column };
      } finally {
        tree.delete();
      }
    }
    return undefined;
  }
}
