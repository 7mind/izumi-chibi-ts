/**
 * A binary min-heap of integers ordered by a comparison that the owner supplies.
 */
export class IntHeap {
  private readonly items: number[] = [];

  constructor(private readonly less: (a: number, b: number) => boolean) {}

  get size(): number {
    return this.items.length;
  }

  push(value: number): void {
    const items = this.items;
    let child = items.length;
    items.push(value);
    while (child > 0) {
      const parent = (child - 1) >> 1;
      const up = items[parent]!;
      if (!this.less(value, up)) {
        break;
      }
      items[child] = up;
      child = parent;
    }
    items[child] = value;
  }

  /** Removes and returns the least item. The heap must not be empty. */
  pop(): number {
    const items = this.items;
    const least = items[0];
    const last = items.pop();
    if (least === undefined || last === undefined) {
      throw new Error('distage: internal error: pop from an empty heap');
    }
    const n = items.length;
    if (n === 0) {
      return least;
    }
    let parent = 0;
    for (;;) {
      let child = 2 * parent + 1;
      if (child >= n) {
        break;
      }
      const right = child + 1;
      if (right < n && this.less(items[right]!, items[child]!)) {
        child = right;
      }
      const down = items[child]!;
      if (!this.less(down, last)) {
        break;
      }
      items[parent] = down;
      parent = child;
    }
    items[parent] = last;
    return least;
  }
}
