import { describe, expect, it } from 'vitest';
import { parseStimulusSource } from '../../src/sources/assets/stimulusSource';

const names = (list: Array<{ name: string }>) => list.map((m) => m.name);

describe('lecture d’un contrôleur Stimulus', () => {
  it('JavaScript : targets, values, classes, outlets, méthodes', () => {
    const s = parseStimulusSource(`import { Controller } from '@hotwired/stimulus';
/* class Faux { non() {} } */
export default class extends Controller {
    static targets = ['name', "output"]
    static values = { url: String, 'max': { type: Number, default: 3 }, opts: { type: Object, default: { a: 1, b: [2] } } }
    static classes = ['loading'];
    static outlets = ['user-list'];
    static defaults() { return {}; }

    connect() { if (true) { this.x() } }
    async load(event) {
        const re = /["'{]/g; // greet() {
        for (const a of []) { run(a); }
        return \`\${a} {\`;
    }
    count = 0
    toggle = (e) => { this.off(); }
    later = async e => this.load(e)
    get size() { return 1 / 2; }
    #secret() {}
    urlValueChanged() {}
    last() {}
}
function outside() {}
`);
    expect(names(s.targets)).toEqual(['name', 'output']);
    expect(s.values.map((v) => [v.name, v.type, v.default])).toEqual([
      ['url', 'String', undefined],
      ['max', 'Number', '3'],
      ['opts', 'Object', '{ a: 1, b: [2] }'],
    ]);
    expect(names(s.classes)).toEqual(['loading']);
    expect(names(s.outlets)).toEqual(['user-list']);
    expect(names(s.methods)).toEqual(['load', 'toggle', 'later', 'last']);
    expect(s.targets[1]).toEqual({ name: 'output', line: 3, character: 31 });
    expect(s.methods[0]).toEqual({ name: 'load', line: 10, character: 10 });
  });

  it('TypeScript : annotations, declare, visibilité, génériques, accesseur static get', () => {
    const s = parseStimulusSource(`export default class Search extends Controller<HTMLFormElement> {
  static targets: string[] = ['input'];
  static get values() { return { delay: Number }; }
  declare readonly inputTarget: HTMLInputElement;
  declare delayValue: number;
  private timer?: number;
  public submit(event: Event): void { event.preventDefault(); }
  private hidden(): void {}
  map<T>(items: T[]): { a: T } | null {
    return null;
  }
  reset = (event: Event): void => {};
}`);
    expect(names(s.targets)).toEqual(['input']);
    expect(s.values.map((v) => [v.name, v.type])).toEqual([['delay', 'Number']]);
    expect(names(s.methods)).toContain('submit');
    expect(names(s.methods)).toContain('reset');
    expect(names(s.methods)).toContain('map');
    expect(names(s.methods)).not.toContain('hidden');
  });

  it('fichier incomplet ou sans classe : aucune erreur', () => {
    expect(parseStimulusSource('').methods).toEqual([]);
    expect(names(parseStimulusSource("class A extends B {\n static targets = ['a', 'b\n greet() {").targets)).toContain('a');
    expect(names(parseStimulusSource('class A { static values = { a: ').values)).toEqual(['a']);
    expect(parseStimulusSource('class A { static targets').targets).toEqual([]);
  });
});
