import type { ModuleDef } from '../dsl/module.js';
import type { AxisPoint } from './axis.js';
import type { DIKey } from './key.js';
import type { Marker } from './marker.js';
import { formatOrigin, type Origin } from './origin.js';
import type { Provider } from './provider.js';

export type BindingKind =
  /** `make`: the component of a key */
  | 'make'
  /** `modify`: a change to the component of a key */
  | 'modify'
  /** `many(...).from()`: one element of a set */
  | 'element'
  /** `many(...).declare()`: the set exists, also without elements */
  | 'set';

/** What a subcontext is made of. */
export interface SubcontextDefinition {
  readonly module: ModuleDef;
  /** The keys that the caller of `run` supplies. */
  readonly locals: readonly DIKey<unknown>[];
  /** The key that a run produces. */
  readonly result: DIKey<unknown>;
}

/**
 * One definition of a module. A binding is immutable and is identified by itself: including one
 * binding twice is including it once.
 */
export class Binding {
  /** @internal bindings are made by the module DSL */
  constructor(
    readonly kind: BindingKind,
    /** The key that is bound; for an element, the key of its set. */
    readonly key: DIKey<unknown>,
    /** The choices under which the binding applies, at most one per axis. */
    readonly tags: readonly AxisPoint[],
    /** How the component is made; undefined for a declared set, a weak reference and a subcontext. */
    readonly provider: Provider | undefined,
    /** For an element that is a weak reference: the key whose component it is. */
    readonly weak: DIKey<unknown> | undefined,
    /** For the binding of a subcontext: its definition. */
    readonly subcontext: SubcontextDefinition | undefined,
    /** Where the binding was written. */
    readonly origin: Origin | undefined,
    markers: ReadonlyMap<Marker<unknown>, unknown>,
  ) {
    this.#markers = new Map(markers);
    Object.freeze(tags);
    Object.freeze(this);
  }

  // not a field that can be reached: a map cannot be frozen
  readonly #markers: ReadonlyMap<Marker<unknown>, unknown>;

  /** The annotations of the binding, as a copy; see {@link Marker}. */
  get markers(): ReadonlyMap<Marker<unknown>, unknown> {
    return new Map(this.#markers);
  }

  /** The value of a marker, or undefined when the binding does not carry it. */
  marker<T>(marker: Marker<T>): T | undefined {
    return this.#markers.get(marker) as T | undefined;
  }

  /** What makes the component, for messages. */
  get description(): string {
    if (this.provider !== undefined) {
      return this.provider.description;
    }
    return this.weak !== undefined ? `weak reference to ${this.weak}` : this.subcontext !== undefined ? 'subcontext' : 'declared set';
  }

  toString(): string {
    const verb = this.kind === 'modify' ? 'modify' : this.kind === 'element' ? 'element of' : this.kind === 'set' ? 'set' : 'make';
    const marked = this.#markers.size === 0 ? '' : ` marked ${[...this.#markers.keys()].join(', ')}`;
    const tags = `${marked}${this.tags.length === 0 ? '' : ` tagged ${this.tags.join(', ')}`}`;
    const how = this.kind === 'set' ? '' : ` <- ${this.description}`;
    return `${verb} ${this.key}${tags}${how} (at ${formatOrigin(this.origin)})`;
  }
}
