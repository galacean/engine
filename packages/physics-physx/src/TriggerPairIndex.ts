import type { ITriggerEvent, PhysicsEventState } from "@galacean/engine-design";

/**
 * @internal
 */
export class TriggerEvent implements ITriggerEvent {
  shape0Id: number;
  shape1Id: number;
  state: PhysicsEventState;
  _pendingState: PhysicsEventState;
  _pairNext: TriggerEvent | null;
}

/**
 * @internal
 */
export class TriggerPairIndex {
  private static readonly _minCapacity = 16;
  private static readonly _empty = new Uint32Array(0);

  private static _pairSlot(small: number, big: number, mask: number): number {
    let hash = (Math.imul(small, 0x85ebca6b) + big) | 0;
    hash = Math.imul(hash ^ (hash >>> 16), 0x9e3779b1);
    return (hash ^ (hash >>> 16)) & mask;
  }

  private static _shapeSlot(id: number, mask: number): number {
    const hash = Math.imul(id, 0x9e3779b1);
    return (hash ^ (hash >>> 16)) & mask;
  }

  private static _capacity(count: number): number {
    let capacity = TriggerPairIndex._minCapacity;
    while (capacity < count) capacity *= 2;
    return capacity;
  }

  private readonly _active: TriggerEvent[] = [];
  // Each pair is stored once, with the smaller ID first. Pooled events double as bucket links.
  private _pairBuckets: (TriggerEvent | null)[] = [];
  // Both shapes count the pair. A zero count marks an empty slot, so ID zero is valid.
  private _shapeKeys = TriggerPairIndex._empty;
  private _pairCounts = TriggerPairIndex._empty;
  private _distinctShapeCount = 0;

  get _activePairs(): readonly TriggerEvent[] {
    return this._active;
  }

  _get(small: number, big: number): TriggerEvent | null {
    const buckets = this._pairBuckets;
    if (!buckets.length) return null;
    let event = buckets[TriggerPairIndex._pairSlot(small, big, buckets.length - 1)];
    while (event) {
      if (event.shape0Id === small && event.shape1Id === big) return event;
      event = event._pairNext;
    }
    return null;
  }

  _getPairCount(id: number): number {
    return this._distinctShapeCount ? this._pairCounts[this._findShapeSlot(id)] : 0;
  }

  _add(event: TriggerEvent): void {
    const capacity = this._pairBuckets.length;
    if (this._active.length === capacity) {
      this._resizePairs(capacity ? capacity * 2 : TriggerPairIndex._minCapacity);
    }
    this._active.push(event);
    this._link(event);
    this._incrementShape(event.shape0Id);
    this._incrementShape(event.shape1Id);
  }

  _removeAt(index: number): TriggerEvent {
    const active = this._active;
    const event = active[index];
    const last = active.pop()!;
    if (last !== event) active[index] = last;

    this._unlink(event);
    this._decrementShape(event.shape0Id);
    this._decrementShape(event.shape1Id);
    return event;
  }

  _gc(): void {
    const pairCount = this._active.length;
    if (!pairCount) {
      this._pairBuckets.length = 0;
      this._shapeKeys = this._pairCounts = TriggerPairIndex._empty;
      return;
    }
    const pairCapacity = TriggerPairIndex._capacity(pairCount);
    const shapeCapacity = TriggerPairIndex._capacity(this._distinctShapeCount * 2);
    if (this._pairBuckets.length > pairCapacity * 2) this._resizePairs(pairCapacity);
    if (this._pairCounts.length > shapeCapacity * 2) this._resizeShapes(shapeCapacity);
  }

  private _link(event: TriggerEvent): void {
    const buckets = this._pairBuckets;
    const slot = TriggerPairIndex._pairSlot(event.shape0Id, event.shape1Id, buckets.length - 1);
    event._pairNext = buckets[slot];
    buckets[slot] = event;
  }

  private _unlink(event: TriggerEvent): void {
    const buckets = this._pairBuckets;
    const slot = TriggerPairIndex._pairSlot(event.shape0Id, event.shape1Id, buckets.length - 1);
    const head = buckets[slot]!;
    if (head === event) {
      buckets[slot] = event._pairNext;
    } else {
      let previous = head;
      while (previous._pairNext !== event) previous = previous._pairNext!;
      previous._pairNext = event._pairNext;
    }
    event._pairNext = null;
  }

  private _resizePairs(capacity: number): void {
    const active = this._active;
    this._pairBuckets = new Array<TriggerEvent | null>(capacity).fill(null);
    for (let i = 0, n = active.length; i < n; i++) this._link(active[i]);
  }

  private _findShapeSlot(id: number): number {
    const counts = this._pairCounts;
    const mask = counts.length - 1;
    let slot = TriggerPairIndex._shapeSlot(id, mask);
    while (counts[slot] && this._shapeKeys[slot] !== id) slot = (slot + 1) & mask;
    return slot;
  }

  private _incrementShape(id: number): void {
    if (!this._pairCounts.length) this._resizeShapes(TriggerPairIndex._minCapacity);
    let slot = this._findShapeSlot(id);
    if (this._pairCounts[slot]) {
      this._pairCounts[slot]++;
      return;
    }
    // Keep at least half the slots free to bound the average probe length.
    if (this._distinctShapeCount * 2 === this._pairCounts.length) {
      this._resizeShapes(this._pairCounts.length * 2);
      slot = this._findShapeSlot(id);
    }
    this._shapeKeys[slot] = id;
    this._pairCounts[slot] = 1;
    this._distinctShapeCount++;
  }

  private _decrementShape(id: number): void {
    const counts = this._pairCounts;
    let hole = this._findShapeSlot(id);
    if (--counts[hole]) return;
    this._distinctShapeCount--;

    // A lookup stops at the first empty slot. Move back only keys whose search crosses the hole.
    const keys = this._shapeKeys;
    const mask = counts.length - 1;
    for (let next = (hole + 1) & mask; counts[next]; next = (next + 1) & mask) {
      const home = TriggerPairIndex._shapeSlot(keys[next], mask);
      if (((hole - home) & mask) < ((next - home) & mask)) {
        keys[hole] = keys[next];
        counts[hole] = counts[next];
        hole = next;
      }
    }
    counts[hole] = 0;
  }

  private _resizeShapes(capacity: number): void {
    const keys = this._shapeKeys;
    const counts = this._pairCounts;
    this._shapeKeys = new Uint32Array(capacity);
    this._pairCounts = new Uint32Array(capacity);
    for (let i = 0, n = counts.length; i < n; i++) {
      if (!counts[i]) continue;
      const slot = this._findShapeSlot(keys[i]);
      this._shapeKeys[slot] = keys[i];
      this._pairCounts[slot] = counts[i];
    }
  }
}
