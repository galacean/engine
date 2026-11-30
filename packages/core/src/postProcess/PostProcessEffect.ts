import { IReferable } from "../asset/IReferable";
import { DataObject } from "../base/DataObject";
import { ignoreClone } from "../clone/CloneDecorators";
import { PostProcessEffectParameter, PostProcessEffectTextureParameter } from "./PostProcessEffectParameter";

/**
 * The base class for post process effect.
 */
export class PostProcessEffect extends DataObject implements IReferable {
  private _enabled = true;
  @ignoreClone
  private _refCount = 0;
  @ignoreClone
  private _parameterNames?: string[];

  /**
   * Indicates whether the post process effect is enabled.
   */
  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    if (value === this._enabled) {
      return;
    }

    this._enabled = value;
  }

  /**
   * Whether the post process effect is valid.
   * @remarks
   * This method can be overridden to control the effect's real validity.
   */
  isValid(): boolean {
    return this._enabled;
  }

  /**
   * @internal
   */
  _addReferCount(value: number): void {
    const names = this._getParameterNames();
    const trackTextureSlots = this._refCount === 0 && value > 0;
    this._refCount += value;
    for (let i = 0, n = names.length; i < n; i++) {
      const name = names[i];
      const parameter: PostProcessEffectParameter<unknown> = this[name];
      if (trackTextureSlots && parameter instanceof PostProcessEffectTextureParameter) {
        this._trackTextureSlot(name, parameter);
      }
      parameter._addReferCount(value);
    }
  }

  /**
   * @internal
   */
  _lerp(to: PostProcessEffect, factor: number): void {
    const names = this._getParameterNames();
    for (let i = 0, n = names.length; i < n; i++) {
      const name = names[i];
      const parameter: PostProcessEffectParameter<unknown> = to[name];
      if (parameter.enabled) {
        this[name]._lerp(parameter.value, factor);
      }
    }
  }

  private _getParameterNames(): string[] {
    if (!this._parameterNames) {
      const names: string[] = [];
      for (const name in this) {
        if (this[name] instanceof PostProcessEffectParameter) {
          names.push(name);
        }
      }
      this._parameterNames = names;
    }
    return this._parameterNames;
  }

  private _trackTextureSlot(name: string, parameter: PostProcessEffectTextureParameter): void {
    const descriptor = Object.getOwnPropertyDescriptor(this, name);
    if (!descriptor?.configurable || !descriptor.writable) return;

    // Transfer the texture reference when the writable parameter is replaced
    Object.defineProperty(this, name, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get: () => parameter,
      set: (next: PostProcessEffectTextureParameter) => {
        const count = this._refCount;
        if (parameter !== next && count > 0) {
          parameter._addReferCount(-count);
          next._addReferCount(count);
        }
        parameter = next;
      }
    });
  }
}
