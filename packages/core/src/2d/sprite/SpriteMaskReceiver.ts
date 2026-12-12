import { Renderer } from "../../Renderer";
import type { RenderElement } from "../../RenderPipeline/RenderElement";
import { VertexMergeBatcher } from "../../RenderPipeline/VertexMergeBatcher";
import { MaskType } from "../../RenderPipeline/enums/MaskType";
import { SpriteMaskLayer } from "../../enums/SpriteMaskLayer";
import { SpriteMaskInteraction } from "../enums/SpriteMaskInteraction";

/** @internal Common SpriteMask settings for sprite and text renderers. */
export abstract class SpriteMaskReceiver extends Renderer {
  private _maskLayer = SpriteMaskLayer.Layer0;
  private _maskInteraction = SpriteMaskInteraction.None;

  /** The SpriteMask layers that affect this renderer. */
  get maskLayer(): SpriteMaskLayer {
    return this._maskLayer;
  }

  set maskLayer(value: SpriteMaskLayer) {
    this._maskLayer = value;
  }

  /** Which part of the sprite mask is visible. */
  get maskInteraction(): SpriteMaskInteraction {
    return this._maskInteraction;
  }

  set maskInteraction(value: SpriteMaskInteraction) {
    this._maskInteraction = value;
  }

  override get _maskType(): MaskType {
    return this._maskInteraction === SpriteMaskInteraction.None ? MaskType.None : MaskType.Sprite;
  }

  override _canBatch(previous: RenderElement, current: RenderElement): boolean {
    return VertexMergeBatcher.canBatchSprite(previous, current);
  }

  override _batch(previous: RenderElement | null, current: RenderElement): void {
    VertexMergeBatcher.batch(previous, current);
  }
}
