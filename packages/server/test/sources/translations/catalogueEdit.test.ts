import { describe, expect, it } from 'vitest';
import { type Insertion, type Replacement, untranslated, xliffInsertion, xliffTargetReplacement, yamlInsertion, yamlValueReplacement } from '../../../src/sources/translations/catalogueEdit';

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

// ---------------------------------------------------------------------------------------------
// Modification d'une valeur (gestionnaire de traductions)

function replace(text: string, r: Replacement | undefined): string {
  if (!r) throw new Error('aucun remplacement');
  return text.slice(0, r.offset) + r.text + text.slice(r.offset + r.length);
}

describe('modification d’une valeur YAML', () => {
  const nested = "home:\n    title: Bienvenue\n    subtitle: 'Le site'\nnav.blog: Blog\n'Welcome to %site%': 'Bienvenue sur %site%'\n";
  const set = (text: string, key: string, value: string) => replace(text, yamlValueReplacement(text, key, value));

  it('seule la valeur change, style de guillemets gardé', () => {
    expect(set(nested, 'home.title', 'Accueil')).toBe(nested.replace('title: Bienvenue', 'title: Accueil'));
    expect(set(nested, 'home.subtitle', "L'autre site")).toBe(nested.replace("'Le site'", "'L''autre site'"));
    expect(set(nested, 'nav.blog', 'Le blog')).toBe(nested.replace('nav.blog: Blog', 'nav.blog: Le blog'));
    expect(set(nested, 'Welcome to %site%', 'Salut %site%')).toBe(nested.replace("'Bienvenue sur %site%'", "'Salut %site%'"));
    expect(set('a: "x"\n', 'a', 'y "z"')).toBe('a: "y \\"z\\""\n');
  });

  it('guillemets ajoutés quand la valeur ne peut pas rester nue', () => {
    expect(set(nested, 'home.title', 'Bienvenue : oui')).toBe(nested.replace('title: Bienvenue', "title: 'Bienvenue : oui'"));
    expect(set(nested, 'home.title', 'a #b')).toBe(nested.replace('title: Bienvenue', "title: 'a #b'"));
    expect(set(nested, 'home.title', '12')).toBe(nested.replace('title: Bienvenue', "title: '12'"));
    expect(set(nested, 'home.title', 'yes')).toBe(nested.replace('title: Bienvenue', "title: 'yes'"));
    expect(set(nested, 'home.title', '')).toBe(nested.replace('title: Bienvenue', "title: ''"));
    expect(set(nested, 'home.title', '%name% !')).toBe(nested.replace('title: Bienvenue', "title: '%name% !'"));
  });

  it('valeur sur plusieurs lignes, bloc |, valeur vide, table en ligne, CRLF', () => {
    expect(set(nested, 'home.title', 'a\nb')).toBe(nested.replace('title: Bienvenue', 'title: "a\\nb"'));
    expect(set('a: |\n    x\n    y\nb: c\n', 'a', 'z')).toBe('a: z\nb: c\n');
    expect(set('a:\nb: c\n', 'a', 'z')).toBe('a: z\nb: c\n');
    expect(set('a: { b: x, c: y }\n', 'a.c', 'w')).toBe('a: { b: x, c: w }\n');
    expect(set('home:\r\n    title: x\r\n', 'home.title', 'ok')).toBe('home:\r\n    title: ok\r\n');
  });

  it('clé absente, table ou YAML invalide : aucun remplacement', () => {
    expect(yamlValueReplacement(nested, 'home.intro', 'x')).toBeUndefined();
    expect(yamlValueReplacement(nested, 'home', 'x')).toBeUndefined();
    expect(yamlValueReplacement('a: [b\n', 'a', 'x')).toBeUndefined();
  });
});

describe('modification d’une valeur XLIFF', () => {
  const v12 = [
    '<xliff version="1.2">',
    '    <file>',
    '        <body>',
    '            <trans-unit id="a" resname="home.title">',
    '                <source>home.title</source>',
    '                <target>Welcome</target>',
    '            </trans-unit>',
    '            <trans-unit id="b">',
    '                <source>home.subtitle</source>',
    '                <target state="needs-translation"/>',
    '            </trans-unit>',
    '            <trans-unit id="c" resname="nav.blog">',
    '                <source>nav.blog</source>',
    '            </trans-unit>',
    '        </body>',
    '    </file>',
    '</xliff>',
    '',
  ].join('\n');
  const v20 = [
    '<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0">',
    '    <file id="f">',
    '        <unit id="u1" name="dashboard.title">',
    '            <segment>',
    '                <source>dashboard.title</source>',
    '                <target><![CDATA[Tableau]]></target>',
    '            </segment>',
    '        </unit>',
    '        <unit id="u2">',
    '            <segment>',
    '                <source>a &amp; b</source>',
    '                <target>x</target>',
    '            </segment>',
    '        </unit>',
    '    </file>',
    '</xliff>',
    '',
  ].join('\n');
  const set = (text: string, key: string, value: string) => replace(text, xliffTargetReplacement(text, key, value));

  it('contenu du <target> remplacé (clé resname/name, sinon source), texte échappé', () => {
    expect(set(v12, 'home.title', 'Hello & <welcome>')).toBe(v12.replace('<target>Welcome</target>', '<target>Hello &amp; &lt;welcome&gt;</target>'));
    expect(set(v20, 'dashboard.title', 'Tableau de bord')).toBe(v20.replace('<![CDATA[Tableau]]>', 'Tableau de bord'));
    expect(set(v20, 'a & b', 'y "z"')).toBe(v20.replace('<target>x</target>', '<target>y "z"</target>'));
  });

  it('<target/> vide (attributs gardés) ou absent (ajouté après <source>)', () => {
    expect(set(v12, 'home.subtitle', 'Sub')).toBe(v12.replace('<target state="needs-translation"/>', '<target state="needs-translation">Sub</target>'));
    expect(set(v12, 'nav.blog', 'Blog')).toBe(
      v12.replace('<source>nav.blog</source>', '<source>nav.blog</source>\n                <target>Blog</target>'),
    );
  });

  it('clé absente : aucun remplacement', () => {
    expect(xliffTargetReplacement(v12, 'home.intro', 'x')).toBeUndefined();
  });
});
