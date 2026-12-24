import { BoundingBox, Vector4 } from "@galacean/engine-math";
import { WrapMode } from "../animation/enums/WrapMode";
import { ignoreClone } from "../clone/CloneDecorators";
import { Entity } from "../Entity";
import { RendererUpdateFlags } from "../Renderer";
import { ShaderMacro } from "../shader/ShaderMacro";
import { ShaderProperty } from "../shader/ShaderProperty";
import { BakedAnimationTexture, BakedClip } from "./BakedAnimationTexture";
import { MeshRenderer } from "./MeshRenderer";

/**
 * Mesh renderer that plays sampled skeletal poses on the GPU.
 */
export class BakedSkinnedMeshRenderer extends MeshRenderer {
  private static _jointSamplerProperty = ShaderProperty.getByName("renderer_JointSampler");
  private static _bakedSkinParamProperty = ShaderProperty.getByName("renderer_BakedSkinParam");
  private static _hasSkinMacro = ShaderMacro.getByName("RENDERER_HAS_SKIN");
  private static _useBakedSkinMacro = ShaderMacro.getByName("RENDERER_USE_BAKED_SKIN");

  /** Playback speed multiplier (1 is normal speed, negative plays in reverse, 0 pauses). */
  speed = 1;
  /** Wrap mode used when playback reaches the end of a clip. */
  wrapMode = WrapMode.Loop;

  @ignoreClone private _bakedAnimation: BakedAnimationTexture | null = null;
  @ignoreClone private _bakedSkinParam = new Vector4();
  @ignoreClone private _state: Playback = { kind: "idle" };

  /**
   * Baked animation texture bound to this renderer.
   */
  get bakedAnimation(): BakedAnimationTexture | null {
    return this._bakedAnimation;
  }

  set bakedAnimation(value: BakedAnimationTexture | null) {
    const old = this._bakedAnimation;
    if (old === value) return;
    const { shaderData } = this;
    const { _jointSamplerProperty, _hasSkinMacro, _useBakedSkinMacro } = BakedSkinnedMeshRenderer;
    if (old) this._addResourceReferCount(old, -1);
    if (value) {
      this._addResourceReferCount(value, 1);
      shaderData.enableMacro(_hasSkinMacro);
      shaderData.enableMacro(_useBakedSkinMacro);
    } else {
      shaderData.disableMacro(_hasSkinMacro);
      shaderData.disableMacro(_useBakedSkinMacro);
    }
    shaderData.setTexture(_jointSamplerProperty, value?._texture ?? null);
    this._bakedAnimation = value;
    this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume;
    this._state = { kind: "idle" };
    this._refreshPose();
  }

  /**
   * Name of the active clip, or the destination clip during a cross-fade.
   */
  get currentClipName(): string | null {
    const s = this._state;
    return s.kind === "idle" ? null : (s.kind === "playing" ? s.clip : s.destClip).name;
  }

  /**
   * Current playback time in seconds of the active (or destination) clip.
   */
  get currentTime(): number {
    const s = this._state;
    return s.kind === "idle" ? 0 : s.kind === "playing" ? s.time : s.destTime;
  }

  set currentTime(seconds: number) {
    const s = this._state;
    if (s.kind === "idle") return;
    const clip = s.kind === "playing" ? s.clip : s.destClip;
    this._state = { kind: "playing", clip, time: this._wrap(seconds, clip) };
    this._refreshPose();
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this.shaderData.setVector4(BakedSkinnedMeshRenderer._bakedSkinParamProperty, this._bakedSkinParam);
  }

  /**
   * Starts playing a baked clip by name.
   * @param clipName - Name of the baked clip
   * @param normalizedTimeOffset - Starting normalized time offset in [0, 1]
   */
  play(clipName: string, normalizedTimeOffset = 0): void {
    const clip = this._getClip(clipName);
    this._state = { kind: "playing", clip, time: this._wrap(normalizedTimeOffset * clip.duration, clip) };
    this._refreshPose();
  }

  /**
   * Cross-fades from the active pose to another baked clip over a fixed duration in seconds.
   * An interrupted fade starts the new transition from the previous destination's current time.
   * @param clipName - Destination baked clip name
   * @param duration - Transition duration in seconds
   * @param normalizedTimeOffset - Destination starting normalized time offset in [0, 1]
   */
  crossFade(clipName: string, duration: number, normalizedTimeOffset = 0): void {
    const s = this._state;
    if (duration <= 0 || s.kind === "idle") return this.play(clipName, normalizedTimeOffset);
    const destClip = this._getClip(clipName);
    this._state = {
      kind: "crossFading",
      srcClip: s.kind === "playing" ? s.clip : s.destClip,
      srcTime: this.currentTime,
      destClip,
      destTime: this._wrap(normalizedTimeOffset * destClip.duration, destClip),
      elapsed: 0,
      duration
    };
    this._refreshPose();
  }

  override update(deltaTime: number): void {
    const s = this._state;
    if (s.kind === "idle") return;
    const step = deltaTime * this.speed;
    if (s.kind === "playing") {
      s.time = this._wrap(s.time + step, s.clip);
    } else {
      s.srcTime = this._wrap(s.srcTime + step, s.srcClip);
      s.destTime = this._wrap(s.destTime + step, s.destClip);
      s.elapsed += deltaTime;
      if (s.elapsed >= s.duration) this._state = { kind: "playing", clip: s.destClip, time: s.destTime };
    }
    this._refreshPose();
  }

  /**
   * @internal
   */
  override _onClone(target: BakedSkinnedMeshRenderer): void {
    super._onClone(target);
    target._bakedSkinParam = target.shaderData.getVector4(BakedSkinnedMeshRenderer._bakedSkinParamProperty);
    target.bakedAnimation = this._bakedAnimation;
    target._state = { ...this._state };
    target._refreshPose();
  }

  protected override _onDestroy(): void {
    this.bakedAnimation = null;
    super._onDestroy();
  }

  protected override _updateBounds(worldBounds: BoundingBox): void {
    if (this._bakedAnimation)
      BoundingBox.transform(this._bakedAnimation._bounds, this._transformEntity!.transform.worldMatrix, worldBounds);
    else super._updateBounds(worldBounds);
  }

  private _getClip(name: string): BakedClip {
    const clip = this._bakedAnimation?._clips.get(name);
    if (!clip) throw new Error(`Cannot play "${name}": assign a baked animation containing this clip.`);
    return clip;
  }

  private _wrap(time: number, clip: BakedClip): number {
    const { duration } = clip;
    if (!duration) return 0;
    if (time >= 0 && time < duration) return time;
    return this.wrapMode === WrapMode.Loop
      ? ((time % duration) + duration) % duration
      : Math.max(0, Math.min(time, duration));
  }

  private _refreshPose(): void {
    const s = this._state;
    if (s.kind === "crossFading")
      this._bakedSkinParam.set(frame(s.srcClip, s.srcTime), frame(s.destClip, s.destTime), s.elapsed / s.duration, 0);
    else this._bakedSkinParam.set(s.kind === "playing" ? frame(s.clip, s.time) : 0, 0, 0, 0);
  }
}

type Playback =
  | { kind: "idle" }
  | { kind: "playing"; clip: BakedClip; time: number }
  | {
      kind: "crossFading";
      srcClip: BakedClip;
      srcTime: number;
      destClip: BakedClip;
      destTime: number;
      elapsed: number;
      duration: number;
    };

function frame(clip: BakedClip, time: number): number {
  return clip.frameCount === 1 ? clip.startFrame : clip.startFrame + (time / clip.duration) * (clip.frameCount - 1);
}
