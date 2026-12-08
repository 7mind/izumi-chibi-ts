declare const markerBrand: unique symbol;

/**
 * A typed annotation that a definition can carry: `make(Api).marked(marker, value)`. Planning and
 * execution ignore markers. They are for what reads a module as data, such as the role launcher,
 * which finds the roles of an application by their marker.
 *
 * A marker is identified by itself, not by its description.
 */
export class Marker<out T> {
  declare readonly [markerBrand]: T;

  constructor(
    /** What the marker says, for messages. */
    readonly description: string,
  ) {
    Object.freeze(this);
  }

  toString(): string {
    return this.description;
  }
}
