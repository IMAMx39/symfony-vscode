import { describe, expect, it } from 'vitest';
import { type ParameterInfo, type ServiceDefinition, ServiceIndex } from '../../src/index/serviceIndex';

const svc = (id: string, extra: Partial<ServiceDefinition> = {}): ServiceDefinition => ({
  id,
  public: false,
  abstract: false,
  tags: [],
  source: 'container',
  ...extra,
});
const param = (name: string, value: ParameterInfo['value'], extra: Partial<ParameterInfo> = {}): ParameterInfo => ({
  name,
  value,
  source: 'container',
  ...extra,
});
const decl = { path: '/p/config/services.yaml', line: 3, character: 4 };

describe('ServiceIndex', () => {
  const index = ServiceIndex.merge({
    container: {
      services: new Map([
        ['router', svc('router', { alias: 'router.default', public: true })],
        ['router.default', svc('router.default', { class: 'Symfony\\Bundle\\FrameworkBundle\\Routing\\Router' })],
        ['app.mailer', svc('app.mailer', { alias: 'App\\Service\\Mailer', public: true })],
        ['.hidden', svc('.hidden', { class: 'X' })],
        ['abstract.base', svc('abstract.base', { class: 'X', abstract: true })],
        ['loop.a', svc('loop.a', { alias: 'loop.b' })],
        ['loop.b', svc('loop.b', { alias: 'loop.a' })],
      ]),
      parameters: new Map([['app.locale', param('app.locale', 'fr')], ['.private', param('.private', 1)]]),
    },
    staticData: {
      services: new Map([
        ['app.mailer', svc('app.mailer', { alias: 'Wrong\\Class', source: 'yaml', declaration: decl })],
        ['App\\Service\\Mailer', svc('App\\Service\\Mailer', { class: 'App\\Service\\Mailer', source: 'resource' })],
      ]),
      parameters: new Map([
        ['app.locale', param('app.locale', 'en', { source: 'yaml', declaration: decl })],
        ['app.new', param('app.new', true, { source: 'yaml' })],
      ]),
    },
  });

  it('le conteneur fait foi, l’analyse statique ajoute déclarations et services absents du XML', () => {
    expect(index.getService('app.mailer')).toMatchObject({ alias: 'App\\Service\\Mailer', source: 'container', declaration: decl });
    expect(index.getService('App\\Service\\Mailer')?.source).toBe('resource');
    expect(index.getParameter('app.locale')).toMatchObject({ value: 'fr', declaration: decl });
    expect(index.getParameter('app.new')?.value).toBe(true);
  });

  it('IDs proposés : sans services cachés (.x) ni abstraits, triés', () => {
    expect(index.serviceIds()).toEqual(['App\\Service\\Mailer', 'app.mailer', 'loop.a', 'loop.b', 'router', 'router.default']);
    expect(index.parameterNames()).toEqual(['app.locale', 'app.new']);
  });

  it('résout la classe en suivant les alias (sans boucler)', () => {
    expect(index.resolveClass('router')).toBe('Symfony\\Bundle\\FrameworkBundle\\Routing\\Router');
    expect(index.resolveClass('app.mailer')).toBe('App\\Service\\Mailer');
    expect(index.resolveClass('loop.a')).toBeUndefined();
    expect(index.resolveClass('App\\Inconnu\\Mais\\Fqcn')).toBe('App\\Inconnu\\Mais\\Fqcn');
    expect(index.resolveClass('inconnu')).toBeUndefined();
  });

  it('sans conteneur : statique seul', () => {
    const s = ServiceIndex.merge({ staticData: { services: new Map([['a', svc('a', { source: 'yaml' })]]), parameters: new Map() } });
    expect(s.serviceIds()).toEqual(['a']);
    expect(s.hasContainer).toBe(false);
  });
});
