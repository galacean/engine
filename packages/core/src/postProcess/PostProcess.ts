import { Logger } from "../base";
import type { ICloneHook } from "../clone/ICloneHook";
import { Component } from "../Component";
import { Layer } from "../Layer";
import type { Texture } from "../texture";
import { PostProcessEffect } from "./PostProcessEffect";

/**
 * Post Process component can be used for global or local post-processing.
 */
export class PostProcess extends Component implements ICloneHook<PostProcess> {
  /**
   * The layer to which the PostProcess belongs.
   */
  layer = Layer.Layer0;

  /**
   * The outer distance to start blending from, only takes effect when the `isGlobal` is false.
   */
  blendDistance = 0;

  /** @internal */
  _effects: PostProcessEffect[] = [];

  private _priority = 0;
  private _isGlobal = true;

  /**
   * Whether the PostProcess is global.
   * @remarks
   * Specifies whether to apply the PostProcess to the entire Scene or in Colliders.
   * Only support local PostProcess in physics enabled Scenes.
   */
  get isGlobal(): boolean {
    return this._isGlobal;
  }

  set isGlobal(value: boolean) {
    if (value !== this._isGlobal) {
      if (!value && !this.engine._physicsInitialized) {
        Logger.warn("Only support local PostProcess in physics enabled Scenes.");
        return;
      }

      this._isGlobal = value;
    }
  }

  /**
   * A value which determines which PostProcess is being used when PostProcess have an equal amount of influence on the Scene.
   * @remarks
   * PostProcess with a higher priority will override lower ones.
   */
  get priority(): number {
    return this._priority;
  }

  set priority(value: number) {
    this._priority = value;
    if (this.scene) {
      this.scene.postProcessManager._postProcessNeedSorting = true;
    }
  }

  /**
   * Get the PostProcessEffect by type.
   * @param type - The type of PostProcessEffect
   * @returns The effect, or `undefined` if none matches.
   */
  getEffect<T extends typeof PostProcessEffect>(type: T): InstanceType<T> | undefined {
    const effects = this._effects;
    const length = effects.length;

    for (let i = 0; i < length; i++) {
      const effect = effects[i] as InstanceType<T>;
      if (effect instanceof type) {
        return effect;
      }
    }
  }

  /**
   * Add a PostProcessEffect to the PostProcess.
   * @remarks Only one effect of the same type can be added to the PostProcess.
   * @param type - The type of PostProcessEffect
   * @returns The added effect, or `undefined` if the type already exists.
   */
  addEffect<T extends typeof PostProcessEffect>(type: T): InstanceType<T> | undefined {
    if (this.getEffect(type)) {
      Logger.error(`effect "${type.name}" already exists in the PostProcess.`);
      return;
    }

    const effect = new type() as InstanceType<T>;
    effect._setPostProcess(this);
    this._effects.push(effect);
    return effect;
  }

  /**
   * Remove a PostProcessEffect from the PostProcess.
   * @param type - The type of PostProcessEffect
   * @returns The removed effect, or `undefined` if none matches.
   */
  removeEffect<T extends typeof PostProcessEffect>(type: T): InstanceType<T> | undefined {
    const effects = this._effects;
    const length = effects.length;

    for (let i = 0; i < length; i++) {
      const effect = effects[i] as InstanceType<T>;
      if (effect instanceof type) {
        effect._setPostProcess(null);
        effects.splice(i, 1);
        return effect;
      }
    }
  }

  /**
   * @internal
   */
  _addTextureReferCount(texture: Texture, count: number): void {
    this._addResourceReferCount(texture, count);
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onEnableInScene() {
    this.scene!.postProcessManager._addPostProcess(this);
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onDisableInScene() {
    this.scene!.postProcessManager._removePostProcess(this);
  }

  /**
   * @internal
   */
  _onClone(target: PostProcess): void {
    const effects = target._effects;
    for (let i = 0, n = effects.length; i < n; i++) {
      effects[i]._setPostProcess(target);
    }
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onDestroy(): void {
    super._onDestroy();
    const effects = this._effects;
    for (let i = 0, n = effects.length; i < n; i++) {
      effects[i]._setPostProcess(null);
    }
    effects.length = 0;
  }
}
