import { AssetType, type Engine, type Texture2D } from "@galacean/engine";
import {
  WaterBodyResourceSchemaVersion,
  type WaterResourceAssetDescriptorV1,
  type WaterSurfaceAppearanceAssetV2
} from "@galacean/engine-water/water/index";
import type { WaterLookAuthoringComponents } from "@galacean/engine-water/water/authoring/surface/WaterLookAuthoringSnapshot";
import {
  createWaterMaterialDefaults,
  resolveWaterMaterialFileLook,
  updateWaterMaterialParameters,
  type WaterMaterialFile
} from "@galacean/engine-water/water/native/WaterMaterialFile";
import { withSeedWorldWaterColor } from "@galacean/engine-water/world/SeedWorldWaterColor";
import {
  WaterSurfaceDetailBlend,
  WaterSurfaceDetailSource,
  WaterSurfaceDetailSpace,
  WaterSurfaceDirectionalHighlightModelV2,
  WaterSurfaceNormalConvention,
  WaterSurfaceNormalStrengthModeV2
} from "@galacean/engine-water/water/authoring/surface/WaterSurfaceAppearanceTypes";
import type { WaterRuntimeResourceFactory } from "@galacean/engine-water/water/runtime/resources/WaterRuntimeResourceRegistry";

export const OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID = "oil-paint-water-swirl-normal-512";
export const OIL_PAINT_WATER_SWIRL_NORMAL_HASH = "d072ab7dc87fc6a986a0fee28e44efe0c31f0734c782a1ebd1e9352a32d9a8e5";

export const OIL_PAINT_WATER_SWIRL_COLOR_ASSET_ID = "oil-paint-water-swirl-color-512";
export const OIL_PAINT_WATER_SWIRL_COLOR_HASH = "1d82cae451512b0974a94a2646eb37b9d7d8abc7bc38151c16a306dc30cfeca0";

export const OIL_PAINT_DEFAULT_LAKE_MATERIAL_PATH = "Water/Materials/template-oil-paint-lake.mat";
export const STOCK_LAKE_NORMAL_TEXTURE_PATH = "Water/Textures/grasslands-water-normal-1024.ktx2";
export const STOCK_LAKE_NORMAL_TEXTURE_NAME = "grasslands-water-normal-1024.ktx2";

const OIL_PAINT_WATER_SWIRL_NORMAL_URL = new URL("./assets/oil-paint-water-swirl-normal-512.ktx2", import.meta.url)
  .href;

const OIL_PAINT_WATER_SWIRL_COLOR_URL = new URL("./assets/oil-paint-water-swirl-color-512.ktx2", import.meta.url).href;

export const OIL_PAINT_WATER_SWIRL_NORMAL_RESOURCE: WaterResourceAssetDescriptorV1 = Object.freeze({
  schemaVersion: WaterBodyResourceSchemaVersion.V1,
  id: OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID,
  kind: "texture",
  contentHash: OIL_PAINT_WATER_SWIRL_NORMAL_HASH,
  ownership: "shared",
  fallbackPolicy: "required"
});

export const OIL_PAINT_WATER_SWIRL_COLOR_RESOURCE: WaterResourceAssetDescriptorV1 = Object.freeze({
  schemaVersion: WaterBodyResourceSchemaVersion.V1,
  id: OIL_PAINT_WATER_SWIRL_COLOR_ASSET_ID,
  kind: "texture",
  contentHash: OIL_PAINT_WATER_SWIRL_COLOR_HASH,
  ownership: "shared",
  fallbackPolicy: "required"
});

function createKtx2WaterTextureFactory(
  engine: Engine,
  descriptor: WaterResourceAssetDescriptorV1,
  url: string
): WaterRuntimeResourceFactory {
  return {
    descriptor,
    load: async ({ signal }) => {
      signal?.throwIfAborted();
      const texture = await engine.resourceManager.load<Texture2D>({ type: AssetType.KTX2, url });
      if (signal?.aborted) {
        texture.destroy();
        signal.throwIfAborted();
      }
      texture._addReferCount(1);
      return { texture };
    },
    destroy: (resource) => {
      const texture = (resource as { texture: Texture2D }).texture;
      texture._addReferCount(-1);
      texture.destroy();
    }
  };
}

/** Pre-baked 512x512 UASTC+Zstd KTX2 factories for oil-paint swirling lake water (lazy-loaded only by oil-paint template). */
export function createOilPaintWaterResourceFactories(engine: Engine): readonly WaterRuntimeResourceFactory[] {
  return [
    createKtx2WaterTextureFactory(engine, OIL_PAINT_WATER_SWIRL_NORMAL_RESOURCE, OIL_PAINT_WATER_SWIRL_NORMAL_URL),
    createKtx2WaterTextureFactory(engine, OIL_PAINT_WATER_SWIRL_COLOR_RESOURCE, OIL_PAINT_WATER_SWIRL_COLOR_URL)
  ];
}

/** Builds a native `WaterSurfaceAppearanceAssetV2` driving Van Gogh swirling brushwork with zero Water Shader edits. */
export function createOilPaintLakeAppearanceAsset(
  baseAppearance: WaterSurfaceAppearanceAssetV2,
  assetId: string,
  depthDistanceM: number
): WaterSurfaceAppearanceAssetV2 {
  const depthResponse =
    baseAppearance.depthResponse && "distanceMeters" in baseAppearance.depthResponse
      ? {
          ...baseAppearance.depthResponse,
          distanceMeters: Math.max(depthDistanceM, 1.15),
          color: [0.045, 0.19, 0.25, 1] as const
        }
      : baseAppearance.depthResponse;

  return {
    ...baseAppearance,
    id: assetId,
    detailNormalStrength: 0.72,
    detailLayers: [
      {
        id: "oil-paint-swirl-primary",
        source: WaterSurfaceDetailSource.NormalTexture,
        textureAssetId: OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID,
        textureContentHash: OIL_PAINT_WATER_SWIRL_NORMAL_HASH,
        space: WaterSurfaceDetailSpace.WorldXz,
        scale: [0.095, 0.095] as const,
        velocity: [0.026, -0.017] as const,
        rotationDegrees: 38,
        strength: 0.42,
        normalConvention: WaterSurfaceNormalConvention.OpenGl,
        strengthMode: WaterSurfaceNormalStrengthModeV2.PreserveSourceZ,
        blend: WaterSurfaceDetailBlend.PartialDerivative
      },
      {
        id: "oil-paint-swirl-secondary",
        source: WaterSurfaceDetailSource.NormalTexture,
        textureAssetId: OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID,
        textureContentHash: OIL_PAINT_WATER_SWIRL_NORMAL_HASH,
        space: WaterSurfaceDetailSpace.WorldXz,
        scale: [0.058, 0.058] as const,
        velocity: [-0.018, 0.022] as const,
        rotationDegrees: -14,
        strength: 0.34,
        normalConvention: WaterSurfaceNormalConvention.OpenGl,
        strengthMode: WaterSurfaceNormalStrengthModeV2.PreserveSourceZ,
        blend: WaterSurfaceDetailBlend.PartialDerivative
      }
    ],
    caustics: {
      id: "oil-paint-swirl-ribbons",
      textureAssetId: OIL_PAINT_WATER_SWIRL_COLOR_ASSET_ID,
      textureContentHash: OIL_PAINT_WATER_SWIRL_COLOR_HASH,
      scale: [0.068, 0.068] as const,
      velocity: [0.016, 0.011] as const,
      intensity: 0.56,
      distortion: 0.15,
      parallaxOffset: 0.035,
      parallaxBias: 1.0,
      fadeCoefficientPerMeter: 0.0,
      opacityContribution: 0.38
    },
    directionalHighlight: {
      model: WaterSurfaceDirectionalHighlightModelV2.BlinnPhongPerturbed,
      strength: 0.28,
      exponent: 36,
      distortion: 0.78,
      sharp: false
    },
    depthResponse,
    refraction: {
      ...baseAppearance.refraction,
      uvScale: 0.17
    }
  };
}

export const OIL_PAINT_LAKE_OPTICS_PROFILE: Pick<
  WaterLookAuthoringComponents["optics"]["profile"],
  | "absorptionCoefficient"
  | "scatteringCoefficient"
  | "scatteringColor"
  | "maximumSurfaceOpticalDistance"
  | "roughness"
  | "reflectionIntensity"
  | "refractionStrength"
> = Object.freeze({
  absorptionCoefficient: [1.15, 0.24, 0.22] as const,
  scatteringCoefficient: 0.42,
  scatteringColor: [0.08, 0.34, 0.4] as const,
  maximumSurfaceOpticalDistance: 2.2,
  roughness: 0.06,
  reflectionIntensity: 0.82,
  refractionStrength: 0.055
});

/**
 * Overlays native `.mat` optical, depth, and lighting edits onto the oil-paint lake Look
 * while preserving the pre-baked Van Gogh swirl normal layers and ribbon caustics unless
 * custom textures or explicit caustics disablement were authored on the Material.
 */
export function mergeOilPaintLakeMaterialLook(
  baseLook: WaterLookAuthoringComponents,
  materialLook: WaterLookAuthoringComponents,
  customDetailTextureSlots: readonly boolean[],
  lookId: string
): WaterLookAuthoringComponents {
  const baseAppearance = baseLook.appearance.appearance;
  const matAppearance = materialLook.appearance.appearance;
  const detailLayers = matAppearance.detailLayers.map((layer, index) => {
    if (customDetailTextureSlots[index]) return layer;
    const swirlLayer = baseAppearance.detailLayers[index];
    if (!swirlLayer) return layer;
    return {
      ...layer,
      id: swirlLayer.id,
      textureAssetId: swirlLayer.textureAssetId,
      textureContentHash: swirlLayer.textureContentHash
    };
  });
  const baseDepth = baseAppearance.depthResponse;
  const matDepth = matAppearance.depthResponse;
  const baseDist = "distanceMeters" in baseDepth ? Math.max(baseDepth.distanceMeters, 0.01) : 1.15;
  const nextDist = "distanceMeters" in matDepth ? Math.max(matDepth.distanceMeters, 0.01) : baseDist;
  const clarityDamp = nextDist > baseDist ? Math.max(0.15, Math.sqrt(baseDist / nextDist)) : 1;
  const keepCaustics = materialLook.optics.caustics !== false && baseAppearance.caustics !== undefined;
  const caustics = keepCaustics
    ? {
        ...baseAppearance.caustics!,
        intensity: baseAppearance.caustics!.intensity * Math.max(0.35, clarityDamp),
        opacityContribution: baseAppearance.caustics!.opacityContribution * clarityDamp
      }
    : undefined;
  const appearanceId = `${lookId}:appearance`;
  const surfaceId = `${lookId}:surface`;
  const opticsId = `${lookId}:optics`;
  const reflectionId = `${lookId}:reflection`;
  const renderId = `${lookId}:render`;
  return {
    appearance: {
      ...baseLook.appearance,
      featureFlags: materialLook.appearance.featureFlags,
      id: appearanceId,
      appearance: {
        ...matAppearance,
        id: surfaceId,
        detailLayers,
        ...(caustics ? { caustics } : { caustics: undefined })
      }
    },
    optics: {
      ...materialLook.optics,
      id: opticsId
    },
    reflectionPolicy: {
      ...materialLook.reflectionPolicy,
      id: reflectionId
    },
    renderState: {
      ...materialLook.renderState,
      id: renderId
    },
    look: {
      ...materialLook.look,
      id: lookId,
      appearanceAssetId: surfaceId,
      opticalProfileId: opticsId,
      reflectionPolicyId: reflectionId,
      renderStatePresetId: renderId
    }
  };
}

/**
 * Generates an oil-paint lake `.mat` file from a base lake `.mat`, clearing stock grasslands
 * normal bindings so runtime preserves Van Gogh swirl normal layers unless explicitly replaced.
 */
export function buildOilPaintLakeMaterialFile(
  baseFile: WaterMaterialFile,
  name: string,
  color?: readonly [number, number, number],
  depthTintDistanceM = 1.35
): WaterMaterialFile {
  const baseLook = resolveWaterMaterialFileLook(baseFile);
  const colored = color ? withSeedWorldWaterColor(baseLook, color) : baseLook;
  const appearance = colored.appearance.appearance;
  const oilPaintAppearance = createOilPaintLakeAppearanceAsset(appearance, appearance.id, depthTintDistanceM);
  const look: WaterLookAuthoringComponents = {
    ...colored,
    appearance: {
      ...colored.appearance,
      appearance: {
        ...oilPaintAppearance,
        detailLayers: oilPaintAppearance.detailLayers.map((layer, index) => ({
          ...layer,
          textureAssetId: appearance.detailLayers[index]?.textureAssetId ?? layer.textureAssetId,
          textureContentHash: appearance.detailLayers[index]?.textureContentHash ?? layer.textureContentHash
        })),
        caustics: undefined
      }
    },
    optics: {
      ...colored.optics,
      caustics: true,
      profile: {
        ...colored.optics.profile,
        ...OIL_PAINT_LAKE_OPTICS_PROFILE
      }
    }
  };
  const content = updateWaterMaterialParameters(structuredClone(baseFile), look);
  content.shaderData.material_Water_appearance_appearance_detailLayers_0_texture = { type: "Texture", value: null };
  content.shaderData.material_Water_appearance_appearance_detailLayers_1_texture = { type: "Texture", value: null };
  content.name = name;
  return content;
}

let cachedStockLakeLook: WaterLookAuthoringComponents | undefined;

function getStockLakeLook(): WaterLookAuthoringComponents {
  cachedStockLakeLook ??= resolveWaterMaterialFileLook(createWaterMaterialDefaults("lake"));
  return cachedStockLakeLook;
}

function valuesApproxEqual(a: unknown, b: unknown, eps = 1e-5): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= eps;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => valuesApproxEqual(item, b[idx], eps));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) => Object.hasOwn(recB, key) && valuesApproxEqual(recA[key], recB[key], eps));
  }
  return false;
}

function normalizeLookForStockComparison(
  look: WaterLookAuthoringComponents,
  customDetailTextureSlots: readonly boolean[]
) {
  return {
    look: look.look,
    optics: look.optics,
    reflectionPolicy: look.reflectionPolicy,
    renderState: look.renderState,
    featureFlags: look.appearance.featureFlags,
    appearance: {
      ...look.appearance.appearance,
      detailLayers: look.appearance.appearance.detailLayers.map((layer, index) =>
        customDetailTextureSlots[index] ? layer : { ...layer, textureAssetId: undefined, textureContentHash: undefined }
      )
    }
  };
}

/**
 * Value-based check for whether a decoded lake Material still holds unmodified stock `lake.mat`
 * parameters and no custom non-grasslands normal textures, avoiding fragile `material.name` checks.
 */
export function isUnmodifiedStockLakeMaterialLook(
  materialLook: WaterLookAuthoringComponents,
  customDetailTextureSlots: readonly boolean[]
): boolean {
  if (customDetailTextureSlots.some(Boolean)) return false;
  const stock = getStockLakeLook();
  return valuesApproxEqual(
    normalizeLookForStockComparison(materialLook, customDetailTextureSlots),
    normalizeLookForStockComparison(stock, [false, false])
  );
}

/** True when a `.mat` JSON file has not been edited away from stock `Water/Materials/lake.mat`. */
export function isUnmodifiedStockLakeMaterialFile(file: WaterMaterialFile): boolean {
  if (!file.shaderData || Object.keys(file.shaderData).length === 0) return true;
  try {
    const customSlots = (
      [
        "material_Water_appearance_appearance_detailLayers_0_texture",
        "material_Water_appearance_appearance_detailLayers_1_texture"
      ] as const
    ).map((slot) => {
      const val = file.shaderData[slot]?.value as { $ref?: string; url?: string; refId?: string } | null | undefined;
      if (!val) return false;
      const ref = val.$ref ?? val.url ?? val.refId ?? "";
      return (
        ref !== "" && ref !== STOCK_LAKE_NORMAL_TEXTURE_PATH && !ref.endsWith(`/${STOCK_LAKE_NORMAL_TEXTURE_NAME}`)
      );
    });
    return isUnmodifiedStockLakeMaterialLook(resolveWaterMaterialFileLook(file), customSlots);
  } catch {
    return false;
  }
}
