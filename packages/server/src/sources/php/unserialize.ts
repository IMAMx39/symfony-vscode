// Lecture du format `serialize()` de PHP, limitée aux valeurs scalaires et aux tableaux
// (journal des dépréciations du conteneur…). Les longueurs de chaînes sont en octets : la
// lecture se fait sur le Buffer, pas sur une chaîne JS.

/** Valeur PHP désérialisée ; un tableau PHP devient un objet (clés dans l'ordre d'origine). */
export type PhpValue = string | number | boolean | null | PhpArray;
export interface PhpArray {
  [key: string]: PhpValue;
}

export class UnserializeError extends Error {}

/** Désérialise `data` ; lève UnserializeError sur un format inattendu (objets, références…). */
export function phpUnserialize(data: Buffer | string): PhpValue {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  let pos = 0;

  const fail = (what: string): never => {
    throw new UnserializeError(`serialize() PHP illisible à l'octet ${pos} : ${what}`);
  };
  const expect = (char: string): void => {
    if (buf[pos] !== char.charCodeAt(0)) fail(`« ${char} » attendu`);
    pos++;
  };
  const readUntil = (char: string): string => {
    const end = buf.indexOf(char.charCodeAt(0), pos);
    if (end < 0) fail(`« ${char} » attendu`);
    const text = buf.toString('latin1', pos, end);
    pos = end + 1;
    return text;
  };
  const readInt = (char: string): number => {
    const text = readUntil(char);
    if (!/^-?\d+$/.test(text)) fail(`entier attendu, « ${text} » trouvé`);
    return Number(text);
  };

  const value = (): PhpValue => {
    const type = String.fromCharCode(buf[pos] ?? 0);
    pos++;
    switch (type) {
      case 'N':
        expect(';');
        return null;
      case 'b':
        expect(':');
        return readInt(';') !== 0;
      case 'i':
        expect(':');
        return readInt(';');
      case 'd': {
        expect(':');
        const text = readUntil(';');
        if (text === 'INF') return Infinity;
        if (text === '-INF') return -Infinity;
        if (text === 'NAN') return NaN;
        const n = Number(text);
        if (Number.isNaN(n)) fail(`nombre attendu, « ${text} » trouvé`);
        return n;
      }
      case 's': {
        expect(':');
        const length = readInt(':');
        expect('"');
        if (pos + length > buf.length) fail('chaîne tronquée');
        const text = buf.toString('utf8', pos, pos + length);
        pos += length;
        expect('"');
        expect(';');
        return text;
      }
      case 'a': {
        expect(':');
        const count = readInt(':');
        expect('{');
        const out: PhpArray = {};
        for (let i = 0; i < count; i++) {
          const key = value();
          if (typeof key !== 'string' && typeof key !== 'number') fail('clé de tableau invalide');
          out[String(key)] = value();
        }
        expect('}');
        return out;
      }
      default:
        return fail(`type « ${type} » non pris en charge`);
    }
  };

  const result = value();
  return result;
}

/** Valeurs d'un tableau PHP en liste (ordre d'origine). */
export function phpList(value: PhpValue | undefined): PhpValue[] {
  return typeof value === 'object' && value !== null ? Object.values(value) : [];
}
