import type { RenderStateElementMap } from "../shader/enums/RenderStateElementKey";
import { ColorWriteMask } from "../shader/enums/ColorWriteMask";
import { CompareFunction } from "../shader/enums/CompareFunction";
import { CullMode } from "../shader/enums/CullMode";
import { RenderStateElementKey as Key } from "../shader/enums/RenderStateElementKey";
import { StencilOperation } from "../shader/enums/StencilOperation";

/** @internal Receiver draws compare the stencil without changing its contents. */
export function maskReadStates(compare: CompareFunction, reference: number, mask?: number): RenderStateElementMap {
  return {
    [Key.StencilStateEnabled]: true,
    [Key.StencilStateWriteMask]: 0,
    [Key.StencilStateReferenceValue]: reference,
    [Key.StencilStateMask]: mask,
    [Key.StencilStateCompareFunctionFront]: compare,
    [Key.StencilStateCompareFunctionBack]: compare
  };
}

/** @internal Mask geometry writes stencil for both faces while preserving the color buffer. */
export function maskWriteStates(
  operation: StencilOperation,
  writeMask?: number,
  reference?: number
): RenderStateElementMap {
  return {
    [Key.StencilStateEnabled]: true,
    [Key.StencilStateWriteMask]: writeMask,
    [Key.StencilStateReferenceValue]: reference,
    [Key.StencilStatePassOperationFront]: operation,
    [Key.StencilStatePassOperationBack]: operation,
    [Key.StencilStateCompareFunctionFront]: CompareFunction.Always,
    [Key.StencilStateCompareFunctionBack]: CompareFunction.Always,
    [Key.StencilStateFailOperationFront]: StencilOperation.Keep,
    [Key.StencilStateFailOperationBack]: StencilOperation.Keep,
    [Key.StencilStateZFailOperationFront]: StencilOperation.Keep,
    [Key.StencilStateZFailOperationBack]: StencilOperation.Keep,
    [Key.BlendStateColorWriteMask0]: ColorWriteMask.None,
    [Key.DepthStateEnabled]: false,
    [Key.RasterStateCullMode]: CullMode.Off
  };
}
