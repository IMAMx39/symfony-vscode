import { describe, expect, it } from 'vitest';
import { type Insertion, untranslated, xliffInsertion, yamlInsertion } from '../../../src/sources/translations/catalogueEdit';

function apply(text: string, insertion: Insertion | undefined): string {
  if (!insertion) throw new Error('aucune insertion');
  return text.slice(0, insertion.offset) + insertion.text + text.slice(insertion.offset);
}

const yaml = (text: string, key: string) => apply(text, yamlInsertion(text, key, untranslated(key)));

describe('valeur provisoire', () => {
  it('préfixe __ (convention de translation:extract)', () => {
    expect(untranslated('home.title')).toBe('__home.title');
  });
});

describe('ajout d’une clé dans un catalogue YAML', () => {
  const nested = "home:\n    title: Bienvenue\n    subtitle: 'Le site'\nnav.blog: Blog\n";

  it('sous la table existante la plus profonde, avec son indentation', () => {
    expect(yaml(nested, 'home.intro')).toBe("home:\n    title: Bienvenue\n    subtitle: 'Le site'\n    intro: '__home.intro'\nnav.blog: Blog\n");
    expect(yaml('contact:\n  success: Merci\n', 'contact.form.email')).toBe(
      "contact:\n  success: Merci\n  form.email: '__contact.form.email'\n",
    );
    expect(yaml('a:\n    b:\n        c: x\n    d: y\n', 'a.b.e')).toBe("a:\n    b:\n        c: x\n        e: '__a.b.e'\n    d: y\n");
  });

  it('à la racine sinon (clé plate, clé « nav.blog » scalaire, table en ligne)', () => {
    expect(yaml(nested, 'footer.copyright')).toBe(`${nested}footer.copyright: '__footer.copyright'\n`);
    expect(yaml(nested, 'nav.blog.x')).toBe(`${nested}nav.blog.x: '__nav.blog.x'\n`);
    expect(yaml('a: { b: x }\n', 'a.c')).toBe("a: { b: x }\na.c: '__a.c'\n");
  });

  it('clés à guillemets, fichier vide, sans fin de ligne, CRLF', () => {
    expect(yaml('', 'Welcome to %site%')).toBe("'Welcome to %site%': '__Welcome to %site%'\n");
    expect(yaml('a: b', "it's")).toBe("a: b\n'it''s': '__it''s'\n");
    expect(yaml('a: b\n', 'yes')).toBe("a: b\n'yes': '__yes'\n");
    expect(yaml('home:\r\n    title: x\r\n', 'home.sub')).toBe("home:\r\n    title: x\r\n    sub: '__home.sub'\r\n");
  });

  it('table dont la dernière valeur est un bloc multiligne', () => {
    expect(yaml('a:\n    b: |\n        ligne 1\n        ligne 2\nz: x\n', 'a.c')).toBe(
      "a:\n    b: |\n        ligne 1\n        ligne 2\n    c: '__a.c'\nz: x\n",
    );
  });

  it('YAML invalide : pas d’insertion', () => {
    expect(yamlInsertion('a: [ : :', 'b', 'x')).toBeUndefined();
  });
});

describe('ajout d’une clé dans un catalogue XLIFF', () => {
  it('1.2 : trans-unit après la dernière, même indentation ; caractères XML échappés', () => {
    const text = [
      '<xliff version="1.2">',
      '    <file>',
      '        <body>',
      '            <trans-unit id="a" resname="a">',
      '                <source>a</source>',
      '                <target>A</target>',
      '            </trans-unit>',
      '        </body>',
      '    </file>',
      '</xliff>',
      '',
    ].join('\n');
    const result = apply(text, xliffInsertion(text, 'x<&"y', untranslated('x<&"y')));
    expect(result.split('\n').slice(6, 12)).toEqual([
      '            </trans-unit>',
      expect.stringMatching(/^ {12}<trans-unit id="[\w-]{7}" resname="x&lt;&amp;&quot;y">$/),
      '                <source>x&lt;&amp;&quot;y</source>',
      '                <target>__x&lt;&amp;&quot;y</target>',
      '            </trans-unit>',
      '        </body>',
    ]);
  });

  it('1.2 sans unité : avant </body>, au pas d’indentation du fichier (ici 2)', () => {
    const text = '<xliff version="1.2">\n  <file>\n    <body>\n    </body>\n  </file>\n</xliff>\n';
    expect(apply(text, xliffInsertion(text, 'k', 'v')).split('\n').slice(2, 8)).toEqual([
      '    <body>',
      expect.stringMatching(/^ {6}<trans-unit id="[\w-]{7}" resname="k">$/),
      '        <source>k</source>',
      '        <target>v</target>',
      '      </trans-unit>',
      '    </body>',
    ]);
  });

  it('2.0 : unit / segment, attribut name', () => {
    const text = [
      '<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0">',
      '    <file id="admin.fr">',
      '        <unit id="u1" name="a">',
      '            <segment>',
      '                <source>a</source>',
      '                <target>A</target>',
      '            </segment>',
      '        </unit>',
      '    </file>',
      '</xliff>',
    ].join('\n');
    expect(apply(text, xliffInsertion(text, 'b', 'v')).split('\n').slice(7, 15)).toEqual([
      '        </unit>',
      expect.stringMatching(/^ {8}<unit id="[\w-]{7}" name="b">$/),
      '            <segment>',
      '                <source>b</source>',
      '                <target>v</target>',
      '            </segment>',
      '        </unit>',
      '    </file>',
    ]);
  });

  it('structure non reconnue : pas d’insertion', () => {
    expect(xliffInsertion('<root/>', 'k', 'v')).toBeUndefined();
  });
});
