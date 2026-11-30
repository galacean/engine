import { DataObject } from "../../base/DataObject";
import { BlendOperation } from "../enums/BlendOperation";
import { BlendFactor } from "../enums/BlendFactor";
import { ColorWriteMask } from "../enums/ColorWriteMask";

/**
 * The blend state of the render target.
 */
export class RenderTargetBlendState extends DataObject {
  /** Whether to enable blend. */
  enabled: boolean = false;
  /** color (RGB) blend operation. */
  colorBlendOperation: BlendOperation = BlendOperation.Add;
  /** alpha (A) blend operation. */
  alphaBlendOperation: BlendOperation = BlendOperation.Add;
  /** color blend factor (RGB) for source. */
  sourceColorBlendFactor: BlendFactor = BlendFactor.One;
  /** alpha blend factor (A) for source. */
  sourceAlphaBlendFactor: BlendFactor = BlendFactor.One;
  /** color blend factor (RGB) for destination. */
  destinationColorBlendFactor: BlendFactor = BlendFactor.Zero;
  /** alpha blend factor (A) for destination. */
  destinationAlphaBlendFactor: BlendFactor = BlendFactor.Zero;
  /** color mask. */
  colorWriteMask: ColorWriteMask = ColorWriteMask.All;

  /** @internal Whether this draw adds light while preserving the destination coverage. */
  _addsLightWithoutCoverage(): boolean {
    return (
      this.enabled &&
      this.colorBlendOperation === BlendOperation.Add &&
      this.destinationColorBlendFactor === BlendFactor.One &&
      this.sourceColorBlendFactor !== BlendFactor.Zero &&
      (!(this.colorWriteMask & ColorWriteMask.Alpha) ||
        (this.alphaBlendOperation === BlendOperation.Add &&
          this.sourceAlphaBlendFactor === BlendFactor.Zero &&
          this.destinationAlphaBlendFactor === BlendFactor.One))
    );
  }
}
