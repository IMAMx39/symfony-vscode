// Repository → entité gérée : `#[ORM\Entity(repositoryClass: …)]` (index), sinon lecture de la
// classe du repository : `parent::__construct($registry, X::class)` ou `@extends …Repository<X>`.

import { readFile } from 'node:fs/promises';
import type { Node } from 'web-tree-sitter';
import type { EntityIndex } from '../../index/entityIndex';
import type { Parsers } from '../../parsing/parsers';
import { type Psr4Entry, psr4Candidates } from '../composer';
import { argument, phpArguments } from '../php/phpArguments';
import { type PhpScope, classReference, fileScope, resolveClassName } from '../php/phpNames';

/** Entité déclarée dans la classe d'un repository (constructeur ou docblock générique). */
export function repositoryEntityFromClass(classNode: Node, scope: PhpScope, selfFqcn?: string): string | undefined {
  for (const call of classNode.descendantsOfType('scoped_call_expression')) {
    if (!call) continue;
    const [target, method] = [call.childForFieldName('scope'), call.childForFieldName('name')];
    if (target?.text.toLowerCase() !== 'parent' || method?.text !== '__construct') continue;
    const entity = classReference(argument(phpArguments(call.childForFieldName('arguments')), 1, 'entityClass'), scope, selfFqcn);
    if (entity) return entity;
  }
  let comment = classNode.previousNamedSibling;
  while (comment?.type === 'attribute_list') comment = comment.previousNamedSibling;
  const m = comment?.type === 'comment' ? /@(?:phpstan-|psalm-)?extends\s+\\?[\w\\]*Repository\s*<\s*([\\\w]+)\s*>/.exec(comment.text) : null;
  return m?.[1] ? resolveClassName(scope, m[1]) : undefined;
}

export class RepositoryResolver {
  private readonly cache = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly parsers: Parsers,
    private readonly psr4: readonly Psr4Entry[],
    private readonly entities: EntityIndex,
  ) {}

  entityOf(repository: string): Promise<string | undefined> {
    const fqcn = repository.replace(/^\\/, '');
    const known = this.entities.entityForRepository(fqcn);
    if (known) return Promise.resolve(known);
    let pending = this.cache.get(fqcn);
    if (!pending) {
      pending = this.read(fqcn);
      this.cache.set(fqcn, pending);
    }
    return pending;
  }

  private async read(fqcn: string): Promise<string | undefined> {
    const shortName = fqcn.slice(fqcn.lastIndexOf('\\') + 1);
    for (const file of psr4Candidates(this.psr4, fqcn)) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      const tree = this.parsers.parse('php', text);
      try {
        const scope = fileScope(tree.rootNode);
        const cls = tree.rootNode.descendantsOfType('class_declaration').find((c) => c?.childForFieldName('name')?.text === shortName);
        if (cls) return repositoryEntityFromClass(cls, scope, fqcn);
      } finally {
        tree.delete();
      }
    }
    return undefined;
  }
}
