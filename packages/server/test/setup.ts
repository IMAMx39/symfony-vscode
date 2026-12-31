// Les tests vérifient les messages traduits en français ; l'anglais (défaut) est vérifié par
// i18n.test.ts et server.smoke.test.ts.
import { setLocale } from '../src/i18n';

setLocale('fr');
