// Corrections rapides (code actions) :
//   template-not-found  → « Créer le template » dans la racine du projet de son namespace ;
//   translation-missing → « Ajouter la clé » dans chaque catalogue du projet de la locale par défaut
//                         (YAML ou XLIFF), ou création de translations/<domaine>.<locale>.yaml.

import path from 'node:path';
import { type CodeAction, CodeActionKind, type Diagnostic, type Position, type TextEdit, type WorkspaceEdit } from 'vscode-languageserver';
import { type TemplateIndex, normalizeTemplateName, templateNamespace } from '../index/templateIndex';
import type { TranslationIndex } from '../index/translationIndex';
import { pathToUri } from '../project/uri';
import { type Insertion, untranslated, xliffInsertion, yamlInsertion } from '../sources/translations/catalogueEdit';

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function relative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

/** Fichier du projet hors vendor/. */
function isProjectFile(root: string, file: string): boolean {
  return isInside(root, file) && relative(root, file).split('/')[0] !== 'vendor';
}

function positionAt(text: string, offset: number): Position {
  const before = text.slice(0, offset);
  const line = before.split('\n').length - 1;
  return { line, character: offset - (before.lastIndexOf('\n') + 1) };
}

/** Création d'un fichier, avec son contenu éventuel. */
function createFileEdit(file: string, content: string): WorkspaceEdit {
  const uri = pathToUri(file);
  const at = { line: 0, character: 0 };
  return {
    documentChanges: [
      { kind: 'create', uri, options: { ignoreIfExists: true } },
      ...(content ? [{ textDocument: { uri, version: null }, edits: [{ range: { start: at, end: at }, newText: content }] }] : []),
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Templates

export interface TemplateActionContext {
  templates: TemplateIndex;
  projectRoot: string;
}

/** Squelette d'une page : étend base.html.twig s'il existe ; vide pour un fragment (`_x`) ou un autre format. */
function templateSkeleton(ctx: TemplateActionContext, name: string): string {
  const base = path.posix.basename(name);
  if (base.startsWith('_') || !base.endsWith('.html.twig') || name === 'base.html.twig' || !ctx.templates.has('base.html.twig')) return '';
  return "{% extends 'base.html.twig' %}\n\n{% block body %}\n{% endblock %}\n";
}

export function createTemplateAction(ctx: TemplateActionContext, rawName: string, diagnostic: Diagnostic): CodeAction | undefined {
  const name = normalizeTemplateName(rawName).replace(/^@!/, '@');
  const namespace = templateNamespace(name);
  const rest = namespace ? name.slice(name.indexOf('/') + 1) : name;
  if (rest === '' || rest.split('/').some((s) => s === '..' || s === '')) return undefined;
  // Première racine du namespace dans le projet (pas une racine de bundle dans vendor/).
  const root = ctx.templates.roots.find((r) => r.namespace === namespace && isProjectFile(ctx.projectRoot, path.join(r.dir, 'x')));
  if (!root) return undefined;
  const file = path.join(root.dir, ...rest.split('/'));
  return {
    title: `Créer le template « ${relative(ctx.projectRoot, file)} »`,
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    isPreferred: true,
    edit: createFileEdit(file, templateSkeleton(ctx, rest)),
  };
}

// ---------------------------------------------------------------------------------------------
// Traductions

export interface TranslationActionContext {
  translations: TranslationIndex;
  projectRoot: string;
  /** `framework.translator.default_path` (translations/ par défaut). */
  defaultPath: string;
}

function insertionFor(file: string, text: string, key: string): Insertion | undefined {
  if (/\.ya?ml$/i.test(file)) return yamlInsertion(text, key, untranslated(key));
  if (/\.(xlf|xliff)$/i.test(file)) return xliffInsertion(text, key, untranslated(key));
  return undefined;
}

export async function addTranslationActions(
  ctx: TranslationActionContext,
  key: string,
  domain: string,
  diagnostic: Diagnostic,
  readText: (file: string) => Promise<string>,
): Promise<CodeAction[]> {
  const locale = ctx.translations.defaultLocale;
  const files = ctx.translations
    .catalogueFiles(domain, locale)
    .filter((f) => isProjectFile(ctx.projectRoot, f))
    // Catalogue simple d'abord, variante ICU (`+intl-icu`) ensuite.
    .sort((a, b) => Number(a.includes('+intl-icu.')) - Number(b.includes('+intl-icu.')));

  const actions: CodeAction[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await readText(file);
    } catch {
      continue;
    }
    const insertion = insertionFor(file, text, key);
    if (!insertion) continue;
    const at = positionAt(text, insertion.offset);
    const edit: TextEdit = { range: { start: at, end: at }, newText: insertion.text };
    actions.push({
      title: `Ajouter « ${key} » à ${relative(ctx.projectRoot, file)}`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      ...(actions.length === 0 ? { isPreferred: true } : {}),
      edit: { changes: { [pathToUri(file)]: [edit] } },
    });
  }
  if (files.length > 0) return actions;

  // Domaine fourni par un bundle (validators…) : catalogue du projet à créer.
  const file = path.join(ctx.defaultPath, `${domain}.${locale}.yaml`);
  if (!isProjectFile(ctx.projectRoot, file)) return [];
  const insertion = yamlInsertion('', key, untranslated(key));
  return [
    {
      title: `Créer ${relative(ctx.projectRoot, file)} avec « ${key} »`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      isPreferred: true,
      edit: createFileEdit(file, insertion?.text ?? ''),
    },
  ];
}
