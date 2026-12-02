import { CloneMode, registerDefaultCloneMode } from "./clone/CloneDecorators";
import { UpdateFlag } from "./UpdateFlag";
import { Utils } from "./Utils";

/**
 * @internal
 */
export class UpdateFlagManager {
  /** Monotonic counter bumped on every `dispatch`; consumers can snapshot it for lazy pull-style cache invalidation. */
  version = 0;

  _updateFlags: UpdateFlag[] = [];

  private _listeners: ((type?: number, param?: unknown) => void)[] = [];
  private _invalidationListeners?: ((type?: number) => void)[];

  /**
   * Create a UpdateFlag.
   * @returns - The UpdateFlag.
   */
  createFlag<T extends UpdateFlag>(type: new () => T): T {
    const flag = new type();
    this.addFlag(flag);
    return flag;
  }

  /**
   * Add a UpdateFlag.
   * @param flag - The UpdateFlag.
   */
  addFlag(flag: UpdateFlag): void {
    this._updateFlags.push(flag);
    flag._flagManagers.push(this);
  }

  /**
   * Remove a UpdateFlag.
   * @param flag - The UpdateFlag.
   */
  removeFlag(flag: UpdateFlag): void {
    const success = Utils.removeFromArray(this._updateFlags, flag);
    if (success) {
      Utils.removeFromArray(flag._flagManagers, this);
    }
  }

  /**
   * Add a listener.
   * @param listener - The listener
   */
  addListener(listener: (type?: number, param?: unknown) => void): void {
    this._listeners.push(listener);
  }

  /** Register cache invalidation that must run before observers can read the changed state. */
  addInvalidationListener(listener: (type?: number) => void): void {
    (this._invalidationListeners ||= []).push(listener);
  }

  /**
   * Remove a listener.
   * @param listener - The listener
   */
  removeListener(listener: (type?: number, param?: unknown) => void): void {
    if (!Utils.removeFromArray(this._listeners, listener) && this._invalidationListeners) {
      Utils.removeFromArray(this._invalidationListeners, listener);
    }
  }

  /**
   * Dispatch a event.
   * @param type - Event type, usually in the form of enumeration
   * @param param - Event param
   */
  dispatch(type?: number, param?: unknown): void {
    if (this._invalidate(type, param)) this._dispatchListeners(type, param);
  }

  /** @internal Invalidate immediately and report whether any observers need notification. */
  _invalidate(type?: number, param?: unknown): boolean {
    this.version++;
    const updateFlags = this._updateFlags;
    for (let i = updateFlags.length - 1; i >= 0; i--) {
      updateFlags[i].dispatch(type, param);
    }
    const invalidators = this._invalidationListeners;
    if (invalidators) {
      for (let i = invalidators.length - 1; i >= 0; i--) invalidators[i](type);
    }
    return this._listeners.length !== 0;
  }

  /** @internal */
  _dispatchListeners(type?: number, param?: unknown): void {
    const listeners = this._listeners;
    for (let i = listeners.length - 1; i >= 0; i--) {
      listeners[i](type, param);
    }
  }
}

registerDefaultCloneMode(UpdateFlagManager, CloneMode.Ignore);
