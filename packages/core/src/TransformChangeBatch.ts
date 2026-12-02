import type { Entity } from "./Entity";

/** @internal Publishes a scene's Transform notifications after all of a batch's writes are visible. */
export class TransformChangeBatch {
  private _active = false;
  private readonly _entities: Entity[] = [];
  private readonly _flags: number[] = [];

  get active(): boolean {
    return this._active;
  }

  dispatch(entity: Entity, flags: number): void {
    if (entity._updateFlagManager._invalidate(flags)) {
      this._entities.push(entity);
      this._flags.push(flags);
    }
  }

  run(write: () => void): void {
    if (this._active) {
      write();
      return;
    }
    const entities = this._entities;
    const flags = this._flags;
    // An observer may start another batch before the outer notifications finish.
    const start = entities.length;
    this._active = true;
    try {
      write();
      this._active = false;
      for (let i = start, end = entities.length; i < end; i++) {
        const entity = entities[i];
        if (!entity.destroyed) entity._updateFlagManager._dispatchListeners(flags[i]);
      }
    } finally {
      this._active = false;
      entities.length = flags.length = start;
    }
  }
}
