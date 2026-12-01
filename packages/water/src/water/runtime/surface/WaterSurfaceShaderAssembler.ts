/** Deterministic assembly plan joining one geometry adapter to the shared Water fragment closure. */
import {
  WaterSurfaceCompositionV2,
  WaterSurfacePrimaryColorClosure
} from "../../authoring/surface/WaterSurfaceAppearanceTypes";
import { hashStableValue } from "../../compiler/shared/determinism";
import type { CompiledWaterRenderContractV1 } from "../../compiler/surface/CompiledWaterRenderContractTypes";
import type { CompiledWaterSurfaceAppearanceV2 } from "../../compiler/surface/CompiledWaterSurfaceAppearanceTypes";
import { createWaterSurfaceBrdfShaderFunctions } from "./WaterSurfaceBrdfShader";
import {
  createWaterSurfaceClosureShaderFunctions,
  type WaterSurfaceClosureCodegenOptions,
  type WaterSurfaceClosurePolicy
} from "./WaterSurfaceClosureShader";
import {
  createWaterSurfaceGeometryAdapterBridge,
  type WaterSurfaceGeometryAdapter
} from "./WaterSurfaceGeometryAdapter";
import { createWaterSurfaceRawContributionShaderFunctions } from "./WaterSurfaceRawContributionShader";

export interface WaterSurfaceShaderAssemblyV1 {
  readonly schemaVersion: 1;
  readonly adapterId: string;
  /** Backend-independent fragment structure inherited directly from the Render Contract. */
  readonly closureVariantKey: CompiledWaterRenderContractV1["variantKey"];
  /** Full material structure; geometry and explicit optional shared policies determine backend differences. */
  readonly materialVariantKey: `water-surface-material-v1:${string}`;
  readonly sharedFunctionSource: string;
  readonly geometryBridgeSource: string;
  readonly requiredBindings: readonly string[];
}

export function createWaterSurfaceMaterialVariantKey(
  closureVariantKey: CompiledWaterRenderContractV1["variantKey"],
  geometryVariantKey: WaterSurfaceGeometryAdapter["variantKey"],
  policy?: Readonly<WaterSurfaceClosurePolicy>
): WaterSurfaceShaderAssemblyV1["materialVariantKey"] {
  return `water-surface-material-v1:${hashStableValue({
    closureVariantKey,
    geometryVariantKey,
    ...(policy ? { policy } : {})
  })}`;
}

export function assembleWaterSurfaceShader(
  contract: Pick<CompiledWaterRenderContractV1, "variantKey"> &
    Partial<Pick<CompiledWaterRenderContractV1, "surfaceClosure">>,
  adapter: Readonly<WaterSurfaceGeometryAdapter>,
  appearanceOverride?: Readonly<CompiledWaterSurfaceAppearanceV2>,
  policy?: Readonly<WaterSurfaceClosurePolicy>
): Readonly<WaterSurfaceShaderAssemblyV1> {
  const appearance = contract.surfaceClosure?.appearance ?? appearanceOverride;
  const isOceanNear = adapter.id === "ocean-gerstner-nearshore-v1";
  const isOceanFar = adapter.id === "ocean-projected-horizon-v1";
  const isOcean = isOceanNear || isOceanFar;
  const primaryClosure = appearance?.primaryColorClosure;
  const directSpecularMode: -1 | 0 | 1 | 2 = isOcean
    ? 0
    : primaryClosure === WaterSurfacePrimaryColorClosure.LitSceneColorDepthRamp ||
        primaryClosure === WaterSurfacePrimaryColorClosure.SceneColorCompositeDepthRamp
      ? 1
      : primaryClosure !== undefined
        ? 2
        : -1;
  const hasBoundaryAlphaOutput =
    appearance?.boundaryEffects.some((effect) => effect.outputs.alpha !== undefined) ?? false;
  const codegen: WaterSurfaceClosureCodegenOptions = {
    primaryColorClosure: primaryClosure,
    precomposedReplace: isOcean
      ? true
      : appearance !== undefined
        ? appearance.composition === WaterSurfaceCompositionV2.PrecomposedReplace
        : undefined,
    coastalAlphaFullOverride: isOcean,
    useMacroCoastalAlphaOverride: adapter.id === "heightfield" && hasBoundaryAlphaOutput,
    includeFinalClosure: !isOceanFar
  };
  return Object.freeze({
    schemaVersion: 1,
    adapterId: adapter.id,
    closureVariantKey: contract.variantKey,
    materialVariantKey: createWaterSurfaceMaterialVariantKey(contract.variantKey, adapter.variantKey, policy),
    sharedFunctionSource: `${createWaterSurfaceBrdfShaderFunctions(directSpecularMode)}\n${createWaterSurfaceRawContributionShaderFunctions(
      {
        surfaceFoamFacts: adapter.id !== "heightfield" && !isOceanFar,
        supportsSsr: !isOcean,
        includeRawContributionHelpers: !isOceanFar
      }
    )}\n${createWaterSurfaceClosureShaderFunctions(
      !isOceanFar && (appearance?.directionalHighlight !== undefined || appearance?.macroNormalStrength !== undefined),
      !isOceanFar && appearance?.primaryColorClosure === WaterSurfacePrimaryColorClosure.SceneColorCompositeDepthRamp,
      policy,
      codegen
    )}`,
    geometryBridgeSource: createWaterSurfaceGeometryAdapterBridge(adapter),
    requiredBindings: adapter.requiredBindings
  });
}
