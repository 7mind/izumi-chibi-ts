import { DefinitionError } from './errors.js';
import { type AnyKey, DIKey, type TypesOf } from './key.js';

const DEPENDENCIES: unique symbol = Symbol('distage.dependencies');
const PARAMETER_NAMES: unique symbol = Symbol('distage.parameterNames');

interface Described {
  readonly [DEPENDENCIES]?: readonly DIKey<unknown>[];
  readonly [PARAMETER_NAMES]?: Map<number, string>;
}

function fail(message: string): never {
  throw new DefinitionError([{ message, origin: undefined }]);
}

function className(cls: Function): string {
  return cls.name === '' ? '<anonymous class>' : cls.name;
}

function describe(cls: Function, deps: readonly AnyKey[]): void {
  if (typeof cls !== 'function') {
    fail('the dependencies of a constructor can be described for a class only');
  }
  if (Object.hasOwn(cls, DEPENDENCIES)) {
    fail(`the constructor of ${className(cls)} is described twice`);
  }
  if (cls.length > deps.length) {
    fail(`the constructor of ${className(cls)} declares ${cls.length} parameters and is described with ${deps.length} keys`);
  }
  // an own property: a subclass does not inherit the description of a constructor it may replace
  Object.defineProperty(cls, DEPENDENCIES, { value: Object.freeze(deps.map(dep => DIKey.from(dep))), enumerable: false, writable: false, configurable: false });
}

/**
 * Describes the parameters of the constructor of a class, in order, so that the class can be bound
 * without repeating them. The compiler checks the keys against the constructor.
 *
 *     @Reflected(Database, DIKey.of(String).named('app-name'), DIKey.set(Plugin))
 *     class UserService {
 *       constructor(db: Database, appName: string, plugins: Set<Plugin>) {}
 *     }
 *
 * Works as a standard decorator and as a legacy one (`experimentalDecorators`).
 */
export function Reflected<const Deps extends readonly AnyKey[]>(...deps: Deps) {
  return function <C extends abstract new (...args: TypesOf<Deps>) => unknown>(target: C, _context?: unknown): void {
    describe(target, deps);
  };
}

/** {@link Reflected} for a class that cannot be decorated, such as a class of another package. */
export function ApplyReflection<const Deps extends readonly AnyKey[]>(cls: abstract new (...args: TypesOf<Deps>) => unknown, ...deps: Deps): void {
  describe(cls, deps);
}

/**
 * Names the key of one constructor parameter, for projects that use legacy decorators
 * (`experimentalDecorators`); standard decorators have no parameter decorators. Equivalent to
 * naming the key in {@link Reflected}:
 *
 *     @Reflected(Database, String)
 *     class UserService {
 *       constructor(db: Database, @Id('app-name') appName: string) {}
 *     }
 */
export function Id(name: string) {
  if (typeof name !== 'string' || name === '') {
    fail('@Id needs a non-empty name');
  }
  return function (target: object, propertyKey: string | symbol | undefined, parameterIndex: number): void {
    if (propertyKey !== undefined || typeof target !== 'function') {
      fail('@Id names parameters of a constructor only');
    }
    let names = (target as Described)[PARAMETER_NAMES];
    if (names === undefined || !Object.hasOwn(target, PARAMETER_NAMES)) {
      names = new Map();
      Object.defineProperty(target, PARAMETER_NAMES, { value: names, enumerable: false, writable: false, configurable: false });
    }
    names.set(parameterIndex, name);
  };
}

/**
 * The keys of the constructor parameters of a class, from its description. A class without a
 * description is accepted only when nothing in its ancestry takes parameters: guessing would pass
 * `undefined` to a constructor.
 */
export function constructorDependencies(cls: Function): readonly DIKey<unknown>[] {
  const own = Object.hasOwn(cls, DEPENDENCIES) ? (cls as Described)[DEPENDENCIES] : undefined;
  const names = Object.hasOwn(cls, PARAMETER_NAMES) ? (cls as Described)[PARAMETER_NAMES] : undefined;
  if (own === undefined) {
    if (names !== undefined) {
      fail(`${className(cls)} uses @Id and its constructor is not described: add @Reflected(...)`);
    }
    if (cls.length > 0) {
      fail(`the constructor of ${className(cls)} takes ${cls.length} parameters and is not described: add @Reflected(...) to the class, call ApplyReflection, or list the keys at the binding`);
    }
    for (let parent: unknown = Object.getPrototypeOf(cls); typeof parent === 'function' && parent !== Function.prototype; parent = Object.getPrototypeOf(parent)) {
      const described = Object.hasOwn(parent, DEPENDENCIES) ? (parent as Described)[DEPENDENCIES] : undefined;
      if (parent.length > 0 || (described !== undefined && described.length > 0)) {
        fail(`${className(cls)} extends ${className(parent)}, whose constructor takes parameters, and does not describe its own: add @Reflected(...) to ${className(cls)}, or list the keys at the binding`);
      }
    }
    return [];
  }
  if (names === undefined) {
    return own;
  }
  const out = [...own];
  for (const [index, name] of names) {
    const key = out[index];
    if (key === undefined) {
      fail(`${className(cls)}: @Id('${name}') is on parameter ${index}, and the constructor is described with ${own.length} keys`);
    }
    if (key.name !== undefined && key.name !== name) {
      fail(`${className(cls)}: parameter ${index} is named '${key.name}' by its description and '${name}' by @Id`);
    }
    out[index] = key.named(name);
  }
  return Object.freeze(out);
}
