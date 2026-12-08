import { describe, expect, it } from 'vitest';
import { DIKey, DefinitionError, Injector, ModuleDef } from '../../src/distage/index.js';
import { KeyMap } from '../../src/distage/model/key.js';

class Database {}

describe('keys', () => {
  it('are compared by class, name and kind', () => {
    expect(DIKey.of(Database).equals(DIKey.of(Database))).toBe(true);
    expect(DIKey.of(Database).equals(DIKey.of(Database).named('primary'))).toBe(false);
    expect(DIKey.of(Database).named('primary').equals(DIKey.of(Database).named('primary'))).toBe(true);
    expect(DIKey.of(Database).equals(DIKey.set(Database))).toBe(false);
    expect(DIKey.of(Database).equals(DIKey.subcontext(Database))).toBe(false);
    expect(DIKey.set(DIKey.of(Database).named('x')).equals(DIKey.set(Database).named('x'))).toBe(true);
    expect(DIKey.from(Database).equals(DIKey.of(Database))).toBe(true);
  });

  // 0.0.7 compared keys by their printed form: two classes called Service were one key
  it('keep two classes of one name apart', () => {
    const first = (() => { class Service { readonly origin = 'first'; } return Service; })();
    const second = (() => { class Service { readonly origin = 'second'; } return Service; })();
    expect(first.name).toBe(second.name);
    expect(DIKey.of(first).equals(DIKey.of(second))).toBe(false);
    const module = new ModuleDef().make(first).from().type(first).make(second).from().type(second);
    const locator = new Injector().produce(module, [first, second]);
    expect(locator.get(first).origin).toBe('first');
    expect(locator.get(second).origin).toBe('second');
  });

  it('keep two tokens of one description apart', () => {
    const a = DIKey.token<string>('Config');
    const b = DIKey.token<string>('Config');
    expect(a.equals(b)).toBe(false);
    const locator = new Injector().produce(new ModuleDef().make(a).from().value('a').make(b).from().value('b'), [a, b]);
    expect([locator.get(a), locator.get(b)]).toEqual(['a', 'b']);
  });

  it('print themselves for messages', () => {
    expect(String(DIKey.of(Database))).toBe('Database');
    expect(String(DIKey.of(Database).named('primary'))).toBe('Database@primary');
    expect(String(DIKey.set(Database))).toBe('Set<Database>');
    expect(String(DIKey.set(Database).named('all'))).toBe('Set<Database@all>');
    expect(String(DIKey.subcontext(Database))).toBe('Subcontext<Database>');
    expect(String(DIKey.token('Logger'))).toBe('Logger');
    expect(String(DIKey.of(class {}))).toBe('<anonymous class>');
    expect(String(DIKey.of(String))).toBe('String');
  });

  it('refuse what cannot be a key', () => {
    expect(() => DIKey.of(Database).named('')).toThrow(DefinitionError);
    expect(() => DIKey.of(Database).named(7 as unknown as string)).toThrow(/non-empty string/);
    expect(() => DIKey.token('')).toThrow(/description/);
    expect(() => DIKey.of('Database' as unknown as typeof Database)).toThrow(/needs a class/);
    expect(() => DIKey.set(DIKey.set(Database))).toThrow(/a set of Set<Database> is not supported/);
    expect(() => DIKey.subcontext(DIKey.set(Database))).toThrow(/not the key of a single component/);
  });

  it('are immutable', () => {
    const key = DIKey.of(Database);
    expect(Object.isFrozen(key)).toBe(true);
    expect(key.named('x')).not.toBe(key);
    expect(key.name).toBeUndefined();
  });

  it('identify the wrappers of primitives with the primitives', () => {
    const module = new ModuleDef()
      .make(String).named('host').from().value('localhost')
      .make(Number).named('port').from().value(8080)
      .make(Boolean).from().value(false)
      .make(BigInt).from().value(1n);
    const locator = new Injector().produce(module, [DIKey.of(String).named('host'), DIKey.of(Number).named('port'), Boolean, BigInt]);
    const host: string = locator.get(DIKey.of(String).named('host'));
    const port: number = locator.get(DIKey.of(Number).named('port'));
    expect([host, port, locator.get(Boolean), locator.get(BigInt)]).toEqual(['localhost', 8080, false, 1n]);
  });
});

describe('KeyMap', () => {
  it('maps equal keys to one entry and keeps the order of insertion', () => {
    const map = new KeyMap<number>();
    map.set(DIKey.of(Database).named('b'), 1);
    map.set(DIKey.of(Database), 2);
    map.set(DIKey.set(Database), 3);
    map.set(DIKey.of(Database).named('b'), 4);
    expect(map.size).toBe(3);
    expect(map.get(DIKey.of(Database).named('b'))).toBe(4);
    expect(map.get(DIKey.of(Database))).toBe(2);
    expect(map.has(DIKey.subcontext(Database))).toBe(false);
    expect(map.get(DIKey.of(class Database {}))).toBeUndefined();
    expect(map.keys().map(String)).toEqual(['Database@b', 'Database', 'Set<Database>']);
    expect(map.entries().map(([key, value]) => `${key}=${value}`)).toEqual(['Database@b=4', 'Database=2', 'Set<Database>=3']);
  });

  it('keeps an undefined value apart from an absent key', () => {
    const map = new KeyMap<undefined>();
    map.set(DIKey.of(Database), undefined);
    expect(map.has(DIKey.of(Database))).toBe(true);
    expect(map.has(DIKey.of(Database).named('x'))).toBe(false);
  });
});
