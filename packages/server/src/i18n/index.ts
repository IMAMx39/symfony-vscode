// Messages affichés à l'utilisateur. Le texte anglais est dans le code (`t('Unknown route: "{0}"', name)`)
// et sert de clé dans les tables de traduction. La langue vient du client (`InitializeParams.locale`) :
// français si l'éditeur est en français, anglais sinon. Les journaux du serveur restent en anglais.
//
// `t()` se lit au moment de l'affichage : une constante de module serait évaluée avant setLocale().
// Le premier argument est toujours une chaîne littérale (test/i18n.test.ts vérifie les tables).

import fr from './fr.json';

const TABLES: Record<string, Readonly<Record<string, string>>> = { fr };

let table: Readonly<Record<string, string>> | undefined;

/** Langue des messages (`fr`, `fr-CA`, `en`…) ; inconnue ou absente : anglais. */
export function setLocale(locale: string | undefined): void {
  table = TABLES[(locale ?? '').toLowerCase().split(/[-_]/)[0]!];
}

/** Message traduit ; `{0}`, `{1}`… sont remplacés par les arguments. */
export function t(message: string, ...args: ReadonlyArray<string | number>): string {
  const text = table?.[message] ?? message;
  return text.replace(/\{(\d+)\}/g, (placeholder, index: string) => String(args[Number(index)] ?? placeholder));
}
