import { DefinitionError } from './errors.js';

declare const keyBrand: unique symbol;

/** Anything with a prototype: concrete, abstract and private-constructor classes. */
export type ClassLike<T = unknown> = Function & { readonly prototype: T };

/**
 * The type of the instances of a class; for the wrappers of primitives, the primitive. The wrappers
 * are recognised by their constructors: a class that merely looks like one of them is itself.
 */
export type TypeOfClass<K> = K extends StringConstructor
  ? string
  : K extends NumberConstructor
    ? number
    : K extends BooleanConstructor
      ? boolean
      : K extends BigIntConstructor
        ? bigint
        : K extends SymbolConstructor
          ? symbol
          : K extends { readonly prototype: infer T }
            ? T
            : never;

/** A key of a component of type T: a {@link DIKey} or a class. */
export type KeyLike<T> = DIKey<T> | ClassLike<T>;

/** Any key or class. */
export type AnyKey = DIKey<unknown> | ClassLike;

/** The type of the component that a key identifies. */
export type TypeOf<K> = K extends DIKey<infer T> ? T : TypeOfClass<K>;

/** The types of the components that a list of keys identifies. */
export type TypesOf<Ks extends readonly unknown[]> = { -readonly [I in keyof Ks]: TypeOf<Ks[I]> };

/** What a key is a key of. */
export type KeyKind = 'single' | 'set' | 'subcontext';

/** The identity of a key that stands for an interface or another type without a class. */
class TokenIdentity {
  constructor(readonly description: string) {}
}

/**
 * The identity of a component: a class or a token, an optional name, and whether it is the
 * component itself, the set of such components or a subcontext that produces one.
 *
 * Two keys are the same key when they have the same class or token object, the same name and the
 * same kind. Nothing is derived from the name of a class: two classes that are both called
 * `Service` are two keys.
 */
export class DIKey<out T> {
  declare readonly [keyBrand]: T;

  private constructor(
    /** The class, or the object that stands for a token. */
    readonly identity: object,
    readonly name: string | undefined,
    readonly kind: KeyKind,
  ) {
    Object.freeze(this);
  }

  /** The key of the instances of a class. `DIKey.of(String)` is a key of `string`. */
  static of<K extends ClassLike>(cls: K): DIKey<TypeOfClass<K>> {
    if (typeof cls !== 'function') {
      throw new DefinitionError([{ message: `a key needs a class, got ${describeValue(cls)}`, origin: undefined }]);
    }
    return new DIKey(cls, undefined, 'single');
  }

  /**
   * A new key for a type that has no class, such as an interface. Every call makes a different
   * key, whatever the description, which is used in messages only:
   *
   *     interface Logger { log(message: string): void }
   *     const Logger = DIKey.token<Logger>('Logger');
   */
  static token<T>(description: string): DIKey<T> {
    if (typeof description !== 'string' || description === '') {
      throw new DefinitionError([{ message: 'a token needs a description', origin: undefined }]);
    }
    return new DIKey(new TokenIdentity(description), undefined, 'single');
  }

  /** The key of the set of the components that are added with `many(key)`. */
  static set<K extends AnyKey>(element: K): DIKey<Set<TypeOf<K>>> {
    return DIKey.from(element).as('set', 'a set of');
  }

  /** The key of the subcontext that is bound with `makeSubcontext(key)`. */
  static subcontext<K extends AnyKey>(result: K): DIKey<import('../runtime/subcontext.js').Subcontext<TypeOf<K>>> {
    return DIKey.from(result).as('subcontext', 'a subcontext of');
  }

  /** A class as its key; a key as it is. */
  static from<K extends AnyKey>(key: K): DIKey<TypeOf<K>> {
    return (key instanceof DIKey ? key : DIKey.of(key)) as DIKey<TypeOf<K>>;
  }

  private as<U>(kind: KeyKind, what: string): DIKey<U> {
    if (this.kind !== 'single') {
      throw new DefinitionError([{ message: `${what} ${this} is not supported: ${this} is not the key of a single component`, origin: undefined }]);
    }
    return new DIKey(this.identity, this.name, kind);
  }

  /** The key with a name: another key of the same type. */
  named(name: string): DIKey<T> {
    if (typeof name !== 'string' || name === '') {
      throw new DefinitionError([{ message: `the name of a key must be a non-empty string, got ${describeValue(name)}`, origin: undefined }]);
    }
    return new DIKey(this.identity, name, this.kind);
  }

  equals(other: DIKey<unknown>): boolean {
    return this.identity === other.identity && this.name === other.name && this.kind === other.kind;
  }

  /** The key of a single component with the same class or token and the same name. */
  element(): DIKey<unknown> {
    return this.kind === 'single' ? this : new DIKey(this.identity, this.name, 'single');
  }

  toString(): string {
    const identity = this.identity;
    const base = identity instanceof TokenIdentity
      ? identity.description
      : (identity as { readonly name?: unknown }).name || '<anonymous class>';
    const named = this.name === undefined ? `${base}` : `${base}@${this.name}`;
    return this.kind === 'set' ? `Set<${named}>` : this.kind === 'subcontext' ? `Subcontext<${named}>` : named;
  }
}

function describeValue(value: unknown): string {
  return value === null ? 'null' : typeof value === 'string' ? JSON.stringify(value) : typeof value;
}

/**
 * A map from keys to values, in the order of insertion. Keys are compared as {@link DIKey.equals}
 * compares them.
 */
export class KeyMap<V> {
  private readonly slots = new Map<object, Map<string, number>>();
  private readonly list: { readonly key: DIKey<unknown>; value: V }[] = [];

  private static slot(key: DIKey<unknown>): string {
    return key.name === undefined ? key.kind : `${key.kind}:${key.name}`;
  }

  private index(key: DIKey<unknown>): number | undefined {
    return this.slots.get(key.identity)?.get(KeyMap.slot(key));
  }

  get size(): number {
    return this.list.length;
  }

  has(key: DIKey<unknown>): boolean {
    return this.index(key) !== undefined;
  }

  get(key: DIKey<unknown>): V | undefined {
    const index = this.index(key);
    return index === undefined ? undefined : (this.list[index] as { value: V }).value;
  }

  set(key: DIKey<unknown>, value: V): void {
    const index = this.index(key);
    if (index !== undefined) {
      (this.list[index] as { value: V }).value = value;
      return;
    }
    let names = this.slots.get(key.identity);
    if (names === undefined) {
      names = new Map();
      this.slots.set(key.identity, names);
    }
    names.set(KeyMap.slot(key), this.list.length);
    this.list.push({ key, value });
  }

  /** The keys in the order of insertion. */
  keys(): DIKey<unknown>[] {
    return this.list.map(entry => entry.key);
  }

  entries(): (readonly [DIKey<unknown>, V])[] {
    return this.list.map(entry => [entry.key, entry.value] as const);
  }
}
