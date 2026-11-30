// Complétion des IDs de services et des noms de paramètres (YAML de config, #[Autowire], getParameter).

import { type CompletionItem, CompletionItemKind, type Position, type Range } from 'vscode-languageserver';
import type { ParsedDocument } from '../parsing/documents';
import { shortValue } from './serviceHover';
import { type ServiceContext, type SymbolKind, symbolReferenceAt } from './serviceReferences';

export const SERVICE_TRIGGER_CHARACTERS = ['@', '%'];

interface Fallback {
  re: RegExp;
  kind: SymbolKind;
  /** Nom entre % : ajouter le % fermant s'il manque. */
  percent: boolean;
}

/**
 * Chaîne pas encore fermée (`'@app|`, `'%kernel.|`) : tree-sitter ne trouve pas de scalaire
 * complet. Le dernier groupe de chaque motif est le nom déjà tapé.
 */
const UNTERMINATED: Partial<Record<ParsedDocument['grammar'], Fallback[]>> = {
  yaml: [
    { re: /(?:^|[\s,[{:-])['"]?@\??([\w.\\-]*)$/, kind: 'service', percent: false },
    { re: /(?:^|[\s,[{:-])['"]?[^'"\s%]*(?:%[^%'"\s]*%[^'"\s%]*)*%([\w.\\-]*)$/, kind: 'parameter', percent: true },
  ],
  php: [
    { re: /\bAutowire\s*\(\s*service\s*:\s*['"]([^'"]*)$/, kind: 'service', percent: false },
    { re: /\bAutowire\s*\(\s*(?:value\s*:\s*)?['"]@\??([^'"]*)$/, kind: 'service', percent: false },
    { re: /\bAutowire\s*\(\s*(?:value\s*:\s*)?['"][^'"%]*(?:%[^%'"]*%[^'"%]*)*%([^'"%]*)$/, kind: 'parameter', percent: true },
    { re: /\bAutowire\s*\(\s*param\s*:\s*['"]([^'"]*)$/, kind: 'parameter', percent: false },
    { re: /->\s*getParameter\s*\(\s*['"]([^'"]*)$/, kind: 'parameter', percent: false },
  ],
};

function fallback(doc: ParsedDocument, position: Position): { kind: SymbolKind; range: Range; unclosed: boolean } | undefined {
  const line = doc.text.split(/\r?\n/)[position.line] ?? '';
  const before = line.slice(0, position.character);
  for (const f of UNTERMINATED[doc.grammar] ?? []) {
    const m = f.re.exec(before);
    if (!m) continue;
    const typed = m[m.length - 1]!;
    return {
      kind: f.kind,
      range: { start: { line: position.line, character: position.character - typed.length }, end: position },
      unclosed: f.percent && line[position.character] !== '%',
    };
  }
  return undefined;
}

export function serviceCompletion(ctx: ServiceContext, doc: ParsedDocument, position: Position): CompletionItem[] | null {
  const ref = symbolReferenceAt(ctx.parsers, doc, position);
  const target = ref ?? fallback(doc, position);
  if (!target) return null;

  if (target.kind === 'service') {
    return ctx.services.serviceIds().map((id, i): CompletionItem => {
      const def = ctx.services.getService(id);
      const detail = def?.alias ? `alias → ${def.alias}` : (def?.class ?? '');
      return {
        label: id,
        kind: def?.alias ? CompletionItemKind.Reference : CompletionItemKind.Class,
        ...(detail ? { detail } : {}),
        sortText: String(i).padStart(6, '0'),
        textEdit: { range: target.range, newText: id },
      };
    });
  }
  return ctx.services.parameterNames().map((name, i): CompletionItem => {
    const p = ctx.services.getParameter(name);
    return {
      label: name,
      kind: CompletionItemKind.Constant,
      ...(p ? { detail: shortValue(p.value) } : {}),
      sortText: String(i).padStart(6, '0'),
      textEdit: { range: target.range, newText: target.unclosed ? `${name}%` : name },
    };
  });
}
