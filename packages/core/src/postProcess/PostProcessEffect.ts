import { IReferable } from "../asset/IReferable";
import { DataObject } from "../base/DataObject";
import { ignoreClone } from "../clone/CloneDecorators";
import { PostProcessEffectParameter } from "./PostProcessEffectParameter";

/**
 * The base class for post process effect.
 * @remarks Keep texture parameter instances in place and update their `value` to change the texture.
 */
export class PostProcessEffect extends DataObject implements IReferable {
  private _enabled = true;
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
    for (let i = 0, n = names.length; i < n; i++) {
      const parameter: PostProcessEffectParameter<unknown> = this[names[i]];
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
}
