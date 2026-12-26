import {
  terrainChangedRectangle,
  terrainRectangleSamples,
  reversibleTerrainSteps,
  type PreparedTerrainUpdate,
  type TerrainRegionUpdate
} from "./TerrainPreparedUpdate";
import { TerrainTextureArrayPool } from "./TerrainTextureArrayPool";
import {
  ContentRestorer,
  Engine,
  Material,
  Texture,
  Texture2D,
  Texture2DArray,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode,
  Vector2,
  Vector4
} from "@galacean/engine";
import {
  packTerrainHeightAtlas,
  TERRAIN_CLIPMAP_MAX_ACTIVE_REGIONS,
  type TerrainClipmapRegionSource,
  type TerrainHeightAtlasPacking,
  type TerrainHeightAtlasRegion
} from "./TerrainHeightAtlas";
import { resolveTerrainHeightFrameDecode } from "./TerrainHeightFrame";
import { bakeTerrainNormalAtlas, packTerrainNormalAtlas } from "./TerrainNormalAtlas";
import {
  createTerrainLayerResidencyResources,
  packTerrainLayerResidency,
  TerrainLayerResidencyError,
  TerrainLayerResidencyErrorCode,
  type TerrainLayerResidencyBackend,
  type TerrainLayerResidencyRegionSource,
  type TerrainLayerResidencyResources,
  type TerrainLayerTextureKind
} from "./TerrainLayerResidency";
import {
  TerrainPuddleHydrologyCompiler,
  type TerrainPuddleHydrologyAsyncOptions,
  type TerrainPuddleHydrologyField,
  type TerrainPuddleHydrologyOptions
} from "./TerrainPuddleHydrology";

export interface TerrainPreparedHeightDirtyRect {
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly height: number;
}

export interface PreparedTerrainRegionUpdate extends PreparedTerrainUpdate {
  readonly heightsChanged?: boolean;
  readonly heightDirtyRects?: ReadonlyMap<string, TerrainPreparedHeightDirtyRect>;
}

export interface TerrainPrepareRegionUpdateOptions extends TerrainPuddleHydrologyAsyncOptions {
  /**
   * When true, updates `ownedNormalAtlas` and `ownedPuddleAtlas` in-place via sub-rectangle
   * `setPixelBuffer` uploads (with dirty-rect byte backups for `rollback()`) instead of allocating
   * full replacement `Texture2D` resources.
   */
  readonly reuseDerivedAtlases?: boolean;
}

/** Renderer-owned material and diagnostics consumed by shared Geometry Clipmap topology. */
export interface TerrainClipmapRenderBinding {
  readonly material: Material;
  /** Optional compile-time simplified Material used from {@link farMaterialFirstLod} onward. */
  readonly farMaterial?: Material;
  /** First Clipmap ring rendered by {@link farMaterial}. */
  readonly farMaterialFirstLod?: number;
  readonly activeRegionCount: number;
  readonly heightAtlasSize: readonly [width: number, height: number];
  readonly activeLayerCount: number;
  readonly activeAlphamapCount: number;
  /** Static cross-Region shallow-water drainage field shared with rain-contact VFX. */
  readonly puddleHydrology?: TerrainPuddleHydrologyField;
  /** Stable world XZ origin used by this Clipmap's nested sampling lattice. */
  readonly gridOrigin: readonly [x: number, z: number];
  /** Shared immutable GPU height residency consumed by terrain-aware environment passes. */
  readonly heightSamplingSource?: TerrainHeightGpuSamplingSource;

  /** Overrides solid layer diffuse colours in the current residency. Omit colour to restore the source remap. */
  setLayerDiffuseColors?(patches: readonly TerrainLayerDiffuseColorPatch[]): void;

  /**
   * Uploads one lossless local height rectangle into an existing Region residency slot.
   * @param patch Region-local R16 samples and rectangle coordinates.
   * @returns Nothing after both GPU residency and its device-loss backing store are updated.
   * @throws If the binding is destroyed or the patch does not fit the active Region.
   */
  updateHeightRegion(patch: TerrainHeightAtlasPatch): void;

  /**
   * Uploads one transient height-animation frame without rebuilding derived Terrain resources.
   * @param patch Region-local R16 samples and rectangle coordinates.
   * @returns Nothing after GPU height residency and its device-loss backing store are updated.
   * @throws If the binding is destroyed or the patch does not fit the active Region.
   */
  updateHeightRegionFrame?(patch: TerrainHeightAtlasFrame): void;

  /**
   * Uploads multiple height rectangles and recompiles shallow-water drainage once.
   * @param patches Active Region-local R16 rectangles.
   * @returns Nothing after height and drainage residency are synchronized.
   */
  updateHeightRegions?(patches: readonly TerrainHeightAtlasPatch[]): void;

  /**
   * Uploads one local RGBA8 Alphamap rectangle into an existing Region residency slot.
   * @param patch Region-local Alphamap index, pixels, and rectangle coordinates.
   * @returns Nothing after both GPU residency and its device-loss backing store are updated.
   * @throws If the binding is destroyed, has no layer residency, or the patch is invalid.
   */
  updateAlphamapRegion(patch: TerrainAlphamapAtlasPatch): void;

  /** Returns the live canonical R16 height buffer for an active Region, if resident. */
  getRegionHeightSamples?(regionId: string): Uint16Array | undefined;

  /** Prepare detached height/normal/alpha/drainage values on the current Region lattice. */
  prepareRegionUpdate?(
    update: TerrainRegionUpdate,
    options?: TerrainPrepareRegionUpdateOptions
  ): PreparedTerrainRegionUpdate;

  /** Time-sliced asynchronous version of {@link prepareRegionUpdate} yielding on ~4.5ms frame budget. */
  prepareRegionUpdateAsync?(
    update: TerrainRegionUpdate,
    options?: TerrainPrepareRegionUpdateOptions
  ): Promise<PreparedTerrainRegionUpdate>;

  /** Releases the Material clone and every derived residency texture. */
  destroy(): void;
}

export interface TerrainLayerDiffuseColorPatch {
  readonly regionId: string;
  readonly layerId: string;
  readonly color?: readonly [number, number, number, number];
  /** Multiply the authored remap range for a textured layer. */
  readonly tint?: boolean;
}

/** Stable GPU height-atlas view shared without coupling consumers to the Terrain Material clone. */
export interface TerrainHeightGpuSamplingSource {
  readonly texture: Texture2D;
  readonly atlasInvSize: Vector2;
  readonly regionWorldBounds: Float32Array;
  readonly regionAtlasRects: Float32Array;
  readonly regionHeightDecode: Float32Array;
  readonly regionCount: number;
  readonly revision: number;
}

/** Project-backed Clipmap binding with mutable Height and Alphamap atlas residency. */
export interface TerrainClipmapMaterialBinding extends TerrainClipmapRenderBinding {
  readonly puddleHydrology: TerrainPuddleHydrologyField;
  updateHeightRegionFrame(patch: TerrainHeightAtlasFrame): void;
  updateHeightRegions(patches: readonly TerrainHeightAtlasPatch[]): void;
}

/** Optional compile-time Material split for far Clipmap rings. */
export interface TerrainFarMaterialOptions {
  /** First zero-based Clipmap ring rendered by the simplified Material. */
  readonly firstLod: number;
  /** Compile-time macros shared by the near and far Material variants. */
  readonly sharedMacros?: readonly string[];
  /** Compile-time macro retained only by the near Material for transition logic. */
  readonly nearTransitionMacro?: string;
  /** Compile-time macro selecting the simplified far shader path. */
  readonly farMacro: string;
  /** Reapplies caller-owned Shader data whenever renderer residency creates replacement Materials. */
  readonly configureMaterial?: (material: Material) => void;
}

/** Region-local lossless R16 rectangle uploaded into an existing height atlas. */
export interface TerrainHeightAtlasPatch {
  /** Stable canonical Region id already present in the active residency set. */
  readonly regionId: string;
  /** Zero-based Region-local sample origin `[x,z]`. */
  readonly sampleOrigin: readonly [x: number, z: number];
  /** Positive patch dimensions `[width,height]`. */
  readonly sampleSize: readonly [width: number, height: number];
  /** Compact X-fast row-major R16 samples matching `sampleSize`. */
  readonly samples: Uint16Array;
}

/** Temporary region encoding; omission restores the residency's canonical encoding. */
export interface TerrainHeightAtlasFrame extends TerrainHeightAtlasPatch {
  readonly heightDecode?: Readonly<{ offset: number; scale: number }>;
}

/** Region-local RGBA8 rectangle uploaded into one existing Alphamap atlas slot. */
export interface TerrainAlphamapAtlasPatch {
  /** Stable canonical Region id already present in the active residency set. */
  readonly regionId: string;
  /** Zero-based Alphamap index inside the Region manifest. */
  readonly mapIndex: number;
  /** Zero-based Region-local texel origin `[x,z]`. */
  readonly sampleOrigin: readonly [x: number, z: number];
  /** Positive patch dimensions `[width,height]`. */
  readonly sampleSize: readonly [width: number, height: number];
  /** Compact X-fast row-major RGBA8 pixels matching `sampleSize`. */
  readonly pixels: Uint8Array;
}

/**
 * Clones one standard Project Material and binds derived height residency state.
 * @param engine Engine owning the runtime-only atlas.
 * @param sourceMaterial Standard Project Material resolved for the Region set.
 * @param sources Loaded renderer-neutral height sources.
 * @param layerSources Optional canonical alphamaps with explicitly resolved layer textures.
 * @param retainedGridOrigin Existing runtime lattice origin retained across residency swaps.
 * @param puddleHydrologyOptions Optional shallow-water drainage and coverage tuning.
 * @param farMaterialOptions Optional compile-time simplified Material for distant rings.
 * @returns Renderer-owned binding released with the Clipmap root.
 * @throws If WebGL2 or the active residency set exceeds the current renderer capability.
 */
export function createTerrainClipmapMaterialBinding(
  engine: Engine,
  sourceMaterial: Material,
  sources: readonly TerrainClipmapRegionSource[],
  layerSources?: readonly TerrainLayerResidencyRegionSource<Texture2D>[],
  retainedGridOrigin?: readonly [x: number, z: number],
  puddleHydrologyOptions: Readonly<TerrainPuddleHydrologyOptions> = {},
  farMaterialOptions?: Readonly<TerrainFarMaterialOptions>
): TerrainClipmapMaterialBinding {
  const nativeCanvas = (engine.canvas as unknown as { _webCanvas: HTMLCanvasElement | OffscreenCanvas })._webCanvas;
  const context = nativeCanvas.getContext("webgl2") as WebGL2RenderingContext | null;
  if (!context) throw new Error("Geometry Clipmap height rendering requires WebGL2");
  validateFarMaterialOptions(farMaterialOptions);
  const vertexSpacing = inferUniformVertexSpacing(sources);
  const maxTextureSize = Number(context.getParameter(context.MAX_TEXTURE_SIZE));
  let heightPacking = packTerrainHeightAtlas(sources, maxTextureSize);
  let normalPixels = packTerrainNormalAtlas(sources, heightPacking);
  let normalsProvided = sources.some((source) => source.normalSamples !== undefined);
  let puddleCompiler = new TerrainPuddleHydrologyCompiler(sources, maxTextureSize, puddleHydrologyOptions);
  let puddleHydrology = puddleCompiler.compile();
  const gridOrigin = retainedGridOrigin
    ? ([...retainedGridOrigin] as const)
    : selectTerrainGridOrigin(heightPacking.regions);
  const layerPacking = layerSources
    ? packTerrainLayerResidency(
        layerSources,
        maxTextureSize,
        Number(context.getParameter(context.MAX_ARRAY_TEXTURE_LAYERS))
      )
    : undefined;
  if (layerPacking) {
    const activeRegionIds = new Set(heightPacking.regions.map((region) => region.id));
    const inactiveLayerRegion = layerPacking.regions.find((region) => !activeRegionIds.has(region.id));
    if (inactiveLayerRegion) {
      throw new TerrainLayerResidencyError(
        TerrainLayerResidencyErrorCode.InvalidSource,
        `Terrain layer residency Region "${inactiveLayerRegion.id}" is not active in the Geometry Clipmap`
      );
    }
  }

  const worldBounds = new Float32Array(TERRAIN_CLIPMAP_MAX_ACTIVE_REGIONS * 4);
  const heightAtlasRects = new Float32Array(TERRAIN_CLIPMAP_MAX_ACTIVE_REGIONS * 4);
  const heightDecode = new Float32Array(TERRAIN_CLIPMAP_MAX_ACTIVE_REGIONS * 2);
  const heightAtlasInvSize = new Vector2(1 / heightPacking.width, 1 / heightPacking.height);
  heightPacking.regions.forEach((region, index) => {
    worldBounds.set(
      [region.worldPosition[0], region.worldPosition[2], region.worldSize[0], region.worldSize[2]],
      index * 4
    );
    heightAtlasRects.set([region.x, region.y, region.width, region.height], index * 4);
    heightDecode.set([region.heightDecodeOffset, region.heightDecodeScale], index * 2);
  });

  let heightAtlas: Texture2D | undefined;
  let normalAtlas: Texture2D | undefined;
  let puddleAtlas: Texture2D | undefined;
  let layerResources: TerrainLayerResidencyResources<Texture> | undefined;
  let material: Material | undefined;
  let farMaterial: Material | undefined;
  try {
    heightAtlas = createAtlasTexture(
      engine,
      "Terrain height residency atlas",
      heightPacking.width,
      heightPacking.height,
      TextureFormat.R8G8_UNorm,
      heightPacking.pixels
    );
    normalAtlas = createAtlasTexture(
      engine,
      "Terrain normal residency atlas",
      heightPacking.width,
      heightPacking.height,
      TextureFormat.R8G8_UNorm,
      normalPixels,
      TextureFilterMode.Bilinear
    );
    puddleAtlas = createAtlasTexture(
      engine,
      "Terrain puddle hydrology atlas",
      puddleHydrology.width,
      puddleHydrology.height,
      TextureFormat.R8G8_UNorm,
      puddleHydrology.pixels,
      TextureFilterMode.Bilinear
    );
    if (layerPacking) {
      layerResources = createTerrainLayerResidencyResources(
        layerPacking,
        createTerrainLayerResidencyBackend(engine, maxTextureSize)
      );
    }

    material = sourceMaterial.clone();
    if (puddleHydrologyOptions.authoredCoverage) {
      material.shaderData.enableMacro("MATERIAL_TERRAIN_FEATHERED_PUDDLES");
    }
    material.name = `${sourceMaterial.name} runtime terrain residency`;
    material.shaderData.setTexture("material_TerrainHeightAtlas", heightAtlas);
    material.shaderData.setVector2("material_TerrainHeightAtlasInvSize", heightAtlasInvSize);
    material.shaderData.setTexture("material_TerrainNormalAtlas", normalAtlas);
    bindTerrainPuddleHydrology(material, puddleAtlas, puddleHydrology, heightPacking.regions);
    material.shaderData.setFloatArray("material_TerrainRegionWorldBounds", worldBounds);
    material.shaderData.setFloatArray("material_TerrainRegionAtlasRects", heightAtlasRects);
    material.shaderData.setFloatArray("material_TerrainRegionHeightDecode", heightDecode);
    material.shaderData.setInt("material_TerrainRegionCount", heightPacking.regions.length);
    setTerrainMaterialMacro(material, "MATERIAL_TERRAIN_SINGLE_REGION", heightPacking.regions.length === 1);
    material.shaderData.setFloat("material_TerrainVertexSpacing", vertexSpacing);
    material.shaderData.setVector2("material_TerrainGridOrigin", new Vector2(gridOrigin[0], gridOrigin[1]));
    if (layerPacking && layerResources) {
      const alphamapRanges = new Float32Array(TERRAIN_CLIPMAP_MAX_ACTIVE_REGIONS * 2);
      const rangesByRegionId = new Map(layerPacking.regions.map((region) => [region.id, region]));
      heightPacking.regions.forEach((region, index) => {
        const range = rangesByRegionId.get(region.id);
        if (range) alphamapRanges.set([range.alphamapOffset, range.alphamapCount], index * 2);
      });
      material.shaderData.setTexture("material_TerrainAlphamapAtlas", layerResources.alphamapAtlas);
      material.shaderData.setVector2(
        "material_TerrainAlphamapAtlasInvSize",
        new Vector2(1 / layerPacking.alphamapAtlasWidth, 1 / layerPacking.alphamapAtlasHeight)
      );
      material.shaderData.setTexture("material_TerrainAlphamapMetadata", layerResources.alphamapMetadata);
      const firstRect = layerPacking.alphamapMetadataPixels;
      material.shaderData.setVector4(
        "material_TerrainFirstAlphamapRect",
        new Vector4(firstRect[0], firstRect[1], firstRect[2], firstRect[3])
      );
      material.shaderData.setTexture("material_TerrainLayerMetadata", layerResources.layerMetadata);
      if (layerResources.diffuseTextures) {
        material.shaderData.setTexture("material_TerrainLayerDiffuseTextures", layerResources.diffuseTextures);
      }
      if (layerResources.normalTextures) {
        material.shaderData.setTexture("material_TerrainLayerNormalTextures", layerResources.normalTextures);
      }
      if (layerResources.maskTextures) {
        material.shaderData.setTexture("material_TerrainLayerMaskTextures", layerResources.maskTextures);
      }
      material.shaderData.setFloatArray("material_TerrainRegionAlphamapRanges", alphamapRanges);
      material.shaderData.setInt("material_TerrainAlphamapCount", layerPacking.alphamaps.length);
      material.shaderData.setInt("material_TerrainLayerCount", layerPacking.layers.length);
      if (layerPacking.alphamaps.length === 1)
        material.shaderData.setVector4(
          "material_TerrainFirstLayerIndices",
          new Vector4(...layerPacking.alphamaps[0].layerIndices)
        );
      const textured = layerPacking.layers.filter((layer) => layer.diffuseTextureIndex >= 0);
      const singleDiffuse = layerPacking.singleDiffuseTexture;
      const sameVec4 = (a: readonly number[], b: readonly number[]) =>
        a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
      const sharedDiffuseLayer =
        singleDiffuse !== undefined &&
        textured.length > 0 &&
        textured.every(
          (layer) =>
            layer.diffuse === textured[0].diffuse &&
            layer.tileSize[0] === textured[0].tileSize[0] &&
            layer.tileSize[1] === textured[0].tileSize[1] &&
            layer.tileOffset[0] === textured[0].tileOffset[0] &&
            layer.tileOffset[1] === textured[0].tileOffset[1] &&
            sameVec4(layer.diffuseRemapMin, textured[0].diffuseRemapMin) &&
            sameVec4(layer.diffuseRemapMax, textured[0].diffuseRemapMax)
        )
          ? textured[0]
          : undefined;
      const normalLayers = layerPacking.layers.filter((layer) => layer.normalTextureIndex >= 0);
      const sharedNormalLayer =
        normalLayers.length > 0 &&
        normalLayers.every(
          (layer) =>
            layer.normal === normalLayers[0].normal &&
            layer.tileSize[0] === normalLayers[0].tileSize[0] &&
            layer.tileSize[1] === normalLayers[0].tileSize[1] &&
            layer.tileOffset[0] === normalLayers[0].tileOffset[0] &&
            layer.tileOffset[1] === normalLayers[0].tileOffset[1] &&
            layer.normalScale === normalLayers[0].normalScale
        )
          ? normalLayers[0]
          : undefined;
      const simple =
        layerPacking.alphamaps.length === 1 &&
        (!layerPacking.textureUsage.normal || sharedNormalLayer !== undefined) &&
        !layerPacking.textureUsage.mask &&
        (!layerPacking.textureUsage.diffuse || sharedDiffuseLayer !== undefined);
      setTerrainMaterialMacro(
        material,
        "MATERIAL_TERRAIN_UNTEXTURED_SINGLE_MAP",
        simple && singleDiffuse === undefined
      );
      setTerrainMaterialMacro(
        material,
        "MATERIAL_TERRAIN_SINGLE_DIFFUSE_SINGLE_MAP",
        simple && sharedDiffuseLayer !== undefined
      );
      setTerrainMaterialMacro(material, "MATERIAL_TERRAIN_LAYER_SINGLE_DIFFUSE", singleDiffuse !== undefined);
      material.shaderData.setTexture("material_TerrainLayerSingleDiffuse", singleDiffuse ?? null!);
      if (simple && sharedDiffuseLayer !== undefined) {
        const texturedLayerIndices = new Set(textured.map((layer) => layer.index));
        const channels = layerPacking.alphamaps[0].layerIndices.map((index) =>
          texturedLayerIndices.has(index) ? 1 : 0
        );
        material.shaderData.setVector4("material_TerrainSimpleTextureChannels", new Vector4(...channels));
        material.shaderData.setVector4(
          "material_TerrainSimpleTextureTransform",
          new Vector4(
            1 / sharedDiffuseLayer.tileSize[0],
            1 / sharedDiffuseLayer.tileSize[1],
            sharedDiffuseLayer.tileOffset[0] / sharedDiffuseLayer.tileSize[0],
            sharedDiffuseLayer.tileOffset[1] / sharedDiffuseLayer.tileSize[1]
          )
        );
        material.shaderData.setVector4(
          "material_TerrainSimpleTextureMin",
          new Vector4(...sharedDiffuseLayer.diffuseRemapMin)
        );
        material.shaderData.setVector4(
          "material_TerrainSimpleTextureMax",
          new Vector4(...sharedDiffuseLayer.diffuseRemapMax)
        );
      }
      if (simple && sharedNormalLayer !== undefined) {
        const normalLayerIndices = new Set(normalLayers.map((layer) => layer.index));
        const normalChannels = layerPacking.alphamaps[0].layerIndices.map((index) =>
          normalLayerIndices.has(index) ? 1 : 0
        );
        material.shaderData.setVector4("material_TerrainSimpleNormalChannels", new Vector4(...normalChannels));
        material.shaderData.setVector4(
          "material_TerrainSimpleNormalTransform",
          new Vector4(
            1 / sharedNormalLayer.tileSize[0],
            1 / sharedNormalLayer.tileSize[1],
            sharedNormalLayer.tileOffset[0] / sharedNormalLayer.tileSize[0],
            sharedNormalLayer.tileOffset[1] / sharedNormalLayer.tileSize[1]
          )
        );
        material.shaderData.setVector4(
          "material_TerrainSimpleNormalInfo",
          new Vector4(sharedNormalLayer.normalTextureIndex, sharedNormalLayer.normalScale, 0, 0)
        );
      }
      if (simple) {
        const indices = layerPacking.alphamaps[0].layerIndices;
        const colors = new Float32Array(16),
          surfaces = new Float32Array(16);
        indices.forEach((index, channel) => {
          const layer = layerPacking!.layers[index];
          if (!layer) return;
          colors.set(layer.diffuseRemapMin, channel * 4);
          surfaces.set([layer.metallic, layer.smoothness, layer.snowResponse, layer.appearanceRole], channel * 4);
        });
        material.shaderData.setFloatArray("material_TerrainSimpleColors", colors);
        material.shaderData.setFloatArray("material_TerrainSimpleSurfaces", surfaces);
        material.shaderData.setVector4("material_TerrainFirstLayerIndices", new Vector4(...indices));
      }
      material.shaderData.enableMacro("MATERIAL_TERRAIN_LAYERS");
      setTerrainMaterialMacro(material, "MATERIAL_TERRAIN_SINGLE_ALPHAMAP", layerPacking.alphamaps.length === 1);
      setTerrainMaterialMacro(material, "MATERIAL_TERRAIN_LAYER_DIFFUSE_TEXTURES", layerPacking.textureUsage.diffuse);
      setTerrainMaterialMacro(material, "MATERIAL_TERRAIN_LAYER_NORMAL_TEXTURES", layerPacking.textureUsage.normal);
      setTerrainMaterialMacro(material, "MATERIAL_TERRAIN_LAYER_MASK_TEXTURES", layerPacking.textureUsage.mask);
    } else {
      material.shaderData.disableMacro("MATERIAL_TERRAIN_UNTEXTURED_SINGLE_MAP");
      material.shaderData.disableMacro("MATERIAL_TERRAIN_SINGLE_DIFFUSE_SINGLE_MAP");
      material.shaderData.disableMacro("MATERIAL_TERRAIN_LAYER_SINGLE_DIFFUSE");
      material.shaderData.setTexture("material_TerrainLayerSingleDiffuse", null!);
      material.shaderData.disableMacro("MATERIAL_TERRAIN_LAYERS");
      material.shaderData.disableMacro("MATERIAL_TERRAIN_SINGLE_ALPHAMAP");
      material.shaderData.disableMacro("MATERIAL_TERRAIN_LAYER_DIFFUSE_TEXTURES");
      material.shaderData.disableMacro("MATERIAL_TERRAIN_LAYER_NORMAL_TEXTURES");
      material.shaderData.disableMacro("MATERIAL_TERRAIN_LAYER_MASK_TEXTURES");
    }
    for (const macro of farMaterialOptions?.sharedMacros ?? []) material.shaderData.enableMacro(macro);
    farMaterialOptions?.configureMaterial?.(material);
    // Dry terrain starts with SSR intensity = 0 so it does not register as an SSR receiver;
    // wet hydrology runtime raises intensity when water-film SSR demand becomes active.
    material.screenSpaceReflectionIntensity = 0;
    material.screenSpaceReflectionBilateral = false;
    if (farMaterialOptions) {
      if (farMaterialOptions.nearTransitionMacro) {
        material.shaderData.enableMacro(farMaterialOptions.nearTransitionMacro);
      }
      farMaterial = material.clone();
      farMaterial.name = `${sourceMaterial.name} runtime terrain far`;
      if (farMaterialOptions.nearTransitionMacro) {
        farMaterial.shaderData.disableMacro(farMaterialOptions.nearTransitionMacro);
      }
      farMaterial.shaderData.enableMacro(farMaterialOptions.farMacro);
      farMaterial.screenSpaceReflectionIntensity = 0;
      farMaterial.screenSpaceReflectionBilateral = false;
    }
  } catch (error) {
    farMaterial?.destroy();
    material?.destroy();
    layerResources?.destroy();
    puddleAtlas?.destroy();
    normalAtlas?.destroy();
    heightAtlas?.destroy();
    throw error;
  }

  let destroyed = false;
  const ownedMaterial = material!;
  const ownedFarMaterial = farMaterial;
  const ownedHeightAtlas = heightAtlas!;
  let ownedNormalAtlas = normalAtlas!;
  let ownedPuddleAtlas = puddleAtlas!;
  let puddleAtlasPixels = puddleHydrology.pixels;
  const canonicalRegionSamples = new Map<string, Uint16Array>(
    sources.map((source) => [source.id, source.heightSamples.slice()] as const)
  );
  const ownedLayerResources = layerResources;
  let heightRevision = 0;
  let patchEpoch = 0;
  // Shares the live pixel buffer until a frame overrides heights without rebuilding the derived atlases.
  let derivedHeightPacking = heightPacking;
  const preparedUpdates = new Set<PreparedTerrainUpdate>();
  const heightSamplingSource: TerrainHeightGpuSamplingSource = {
    texture: ownedHeightAtlas,
    atlasInvSize: heightAtlasInvSize,
    regionWorldBounds: worldBounds,
    regionAtlasRects: heightAtlasRects,
    regionHeightDecode: heightDecode,
    regionCount: heightPacking.regions.length,
    get revision(): number {
      return heightRevision;
    }
  };
  const heightRegionsById = new Map(heightPacking.regions.map((region) => [region.id, region] as const));
  const heightRegionIndices = new Map(heightPacking.regions.map((region, index) => [region.id, index] as const));
  const setHeightRegions = (regions: readonly TerrainHeightAtlasRegion[]) => {
    heightPacking = { ...heightPacking, regions };
    for (const region of regions) heightRegionsById.set(region.id, region);
  };
  const frameDecode = (patch: TerrainHeightAtlasFrame) => {
    const index = heightRegionIndices.get(patch.regionId)!;
    return resolveTerrainHeightFrameDecode(
      patch,
      heightRegionsById.get(patch.regionId)!,
      heightDecode[index * 2],
      heightDecode[index * 2 + 1]
    );
  };
  const bindFrameDecode = (patch: TerrainHeightAtlasFrame, decode: readonly [number, number]) => {
    heightDecode.set(decode, heightRegionIndices.get(patch.regionId)! * 2);
    ownedMaterial.shaderData.setFloatArray("material_TerrainRegionHeightDecode", heightDecode);
    ownedFarMaterial?.shaderData.setFloatArray("material_TerrainRegionHeightDecode", heightDecode);
  };
  const alphamapsByKey = new Map(
    (layerPacking?.alphamaps ?? []).map(
      (alphamap) => [`${alphamap.regionId}\u0000${alphamap.index}`, alphamap] as const
    )
  );
  const finalizePreparedRegionCandidate = (ctx: {
    readonly reuseDerivedAtlases: boolean;
    readonly epoch: number;
    readonly oldRevision: number;
    readonly patches: { next: TerrainHeightAtlasFrame; old: TerrainHeightAtlasFrame }[];
    readonly heightDirtyRects: ReadonlyMap<string, TerrainPreparedHeightDirtyRect>;
    readonly alpha: { next: TerrainAlphamapAtlasPatch; old: TerrainAlphamapAtlasPatch }[];
    readonly derivedHeightsChanged: boolean;
    readonly heightRegionsChanged: boolean;
    readonly previousNormalsProvided: boolean;
    readonly nextNormalsProvided: boolean;
    readonly normalsChanged: boolean;
    readonly nextPacking: TerrainHeightAtlasPacking;
    readonly nextNormals: Uint8Array | undefined;
    readonly nextCompiler: TerrainPuddleHydrologyCompiler | undefined;
    readonly nextHydrology: TerrainPuddleHydrologyField | undefined;
    readonly previousNormal: Texture2D | undefined;
    readonly previousPuddle: Texture2D | undefined;
    readonly previousNormals: Uint8Array | undefined;
    readonly previousPuddlePixels: Uint8Array | undefined;
    readonly previousHydrology: TerrainPuddleHydrologyField | undefined;
    readonly previousCompiler: TerrainPuddleHydrologyCompiler | undefined;
    readonly previousRegions: readonly TerrainHeightAtlasRegion[] | undefined;
    readonly previousDerivedPacking: TerrainHeightAtlasPacking | undefined;
  }): PreparedTerrainRegionUpdate => {
    const {
      epoch,
      oldRevision,
      patches,
      heightDirtyRects,
      alpha,
      derivedHeightsChanged,
      heightRegionsChanged,
      previousNormalsProvided,
      nextNormalsProvided,
      normalsChanged
    } = ctx;
    let {
      previousNormal,
      previousPuddle,
      previousNormals,
      previousPuddlePixels,
      previousHydrology,
      previousCompiler,
      previousRegions,
      previousDerivedPacking,
      nextNormals,
      nextCompiler,
      nextHydrology
    } = ctx;

    const canInPlaceNormal =
      ctx.reuseDerivedAtlases &&
      normalsChanged &&
      ctx.nextPacking.width === heightPacking.width &&
      ctx.nextPacking.height === heightPacking.height;
    const canInPlacePuddle =
      ctx.reuseDerivedAtlases &&
      derivedHeightsChanged &&
      nextHydrology!.width === puddleHydrology.width &&
      nextHydrology!.height === puddleHydrology.height;

    const normalDirtyPatch = canInPlaceNormal
      ? buildAtlasDirtyBytePatch(previousNormals!, nextNormals!, heightPacking.width, heightPacking.height, 2)
      : undefined;
    const puddleDirtyPatch = canInPlacePuddle
      ? buildAtlasDirtyBytePatch(
          previousPuddlePixels!,
          nextHydrology!.pixels,
          puddleHydrology.width,
          puddleHydrology.height,
          2
        )
      : undefined;

    let nextNormal: Texture2D | undefined =
      normalsChanged && !canInPlaceNormal
        ? createAtlasTexture(
            engine,
            "Prepared Terrain normals",
            ctx.nextPacking.width,
            ctx.nextPacking.height,
            TextureFormat.R8G8_UNorm,
            nextNormals!,
            TextureFilterMode.Bilinear
          )
        : ownedNormalAtlas;
    let nextPuddle: Texture2D | undefined = ownedPuddleAtlas;
    if (derivedHeightsChanged && !canInPlacePuddle) {
      try {
        nextPuddle = createAtlasTexture(
          engine,
          "Prepared Terrain puddles",
          nextHydrology!.width,
          nextHydrology!.height,
          TextureFormat.R8G8_UNorm,
          nextHydrology!.pixels,
          TextureFilterMode.Bilinear
        );
      } catch (error) {
        if (normalsChanged && !canInPlaceNormal) nextNormal!.destroy(true);
        throw error;
      }
    }

    const steps: { commit(): void; rollback(): void }[] = [];
    for (const patch of patches)
      steps.push({
        commit: () => {
          uploadHeightPatch(patch.next, heightRegionsById, heightPacking, ownedHeightAtlas, canonicalRegionSamples);
          bindFrameDecode(patch.next, [patch.next.heightDecode!.offset, patch.next.heightDecode!.scale]);
        },
        rollback: () => {
          uploadHeightPatch(patch.old, heightRegionsById, heightPacking, ownedHeightAtlas, canonicalRegionSamples);
          bindFrameDecode(patch.old, [patch.old.heightDecode!.offset, patch.old.heightDecode!.scale]);
        }
      });
    for (const patch of alpha)
      steps.push({
        commit: () => binding.updateAlphamapRegion(patch.next),
        rollback: () => binding.updateAlphamapRegion(patch.old)
      });

    if (canInPlaceNormal && normalDirtyPatch) {
      const targetAtlas = ownedNormalAtlas;
      const targetBacking = normalPixels;
      const atlasWidth = heightPacking.width;
      steps.push({
        commit: () => {
          writeAtlasSubrectBytes(targetBacking, atlasWidth, normalDirtyPatch.rect, normalDirtyPatch.nextBytes, 2);
          targetAtlas.setPixelBuffer(
            normalDirtyPatch.nextBytes,
            0,
            normalDirtyPatch.rect.x,
            normalDirtyPatch.rect.z,
            normalDirtyPatch.rect.width,
            normalDirtyPatch.rect.height
          );
        },
        rollback: () => {
          writeAtlasSubrectBytes(targetBacking, atlasWidth, normalDirtyPatch.rect, normalDirtyPatch.oldBytes, 2);
          targetAtlas.setPixelBuffer(
            normalDirtyPatch.oldBytes,
            0,
            normalDirtyPatch.rect.x,
            normalDirtyPatch.rect.z,
            normalDirtyPatch.rect.width,
            normalDirtyPatch.rect.height
          );
        }
      });
    }
    if (canInPlacePuddle && puddleDirtyPatch) {
      const targetAtlas = ownedPuddleAtlas;
      const targetBacking = puddleAtlasPixels;
      const atlasWidth = puddleHydrology.width;
      steps.push({
        commit: () => {
          writeAtlasSubrectBytes(targetBacking, atlasWidth, puddleDirtyPatch.rect, puddleDirtyPatch.nextBytes, 2);
          targetAtlas.setPixelBuffer(
            puddleDirtyPatch.nextBytes,
            0,
            puddleDirtyPatch.rect.x,
            puddleDirtyPatch.rect.z,
            puddleDirtyPatch.rect.width,
            puddleDirtyPatch.rect.height
          );
        },
        rollback: () => {
          writeAtlasSubrectBytes(targetBacking, atlasWidth, puddleDirtyPatch.rect, puddleDirtyPatch.oldBytes, 2);
          targetAtlas.setPixelBuffer(
            puddleDirtyPatch.oldBytes,
            0,
            puddleDirtyPatch.rect.x,
            puddleDirtyPatch.rect.z,
            puddleDirtyPatch.rect.width,
            puddleDirtyPatch.rect.height
          );
        }
      });
    }

    for (const material of ownedFarMaterial ? [ownedMaterial, ownedFarMaterial] : [ownedMaterial]) {
      if (normalsChanged && !canInPlaceNormal) {
        const committedNormal = nextNormal!;
        const rolledBackNormal = previousNormal!;
        steps.push({
          commit: () => material.shaderData.setTexture("material_TerrainNormalAtlas", committedNormal),
          rollback: () => material.shaderData.setTexture("material_TerrainNormalAtlas", rolledBackNormal)
        });
      }
      if (derivedHeightsChanged) {
        const committedPuddle = canInPlacePuddle ? ownedPuddleAtlas : nextPuddle!;
        const rolledBackPuddle = previousPuddle!;
        const committedHydrology = nextHydrology!;
        const rolledBackHydrology = previousHydrology!;
        steps.push({
          commit: () =>
            bindTerrainPuddleHydrology(material, committedPuddle, committedHydrology, heightPacking.regions),
          rollback: () =>
            bindTerrainPuddleHydrology(material, rolledBackPuddle, rolledBackHydrology, heightPacking.regions)
        });
      }
    }

    let transaction: ReturnType<typeof reversibleTerrainSteps> | undefined = reversibleTerrainSteps(steps);
    let nextRegionList: readonly TerrainHeightAtlasRegion[] | undefined = ctx.nextPacking.regions;
    let state: "prepared" | "committed" | "finished" = "prepared";
    const clearRefs = () => {
      transaction = undefined;
      previousNormal = undefined;
      previousPuddle = undefined;
      previousNormals = undefined;
      previousPuddlePixels = undefined;
      previousHydrology = undefined;
      previousCompiler = undefined;
      previousRegions = undefined;
      previousDerivedPacking = undefined;
      nextNormal = undefined;
      nextPuddle = undefined;
      nextNormals = undefined;
      nextHydrology = undefined;
      nextCompiler = undefined;
      nextRegionList = undefined;
      patches.length = 0;
      alpha.length = 0;
      steps.length = 0;
    };
    const restore = () => {
      try {
        transaction?.rollback();
      } finally {
        derivedHeightPacking = previousDerivedPacking!;
        normalsProvided = previousNormalsProvided;
        if (normalsChanged && !canInPlaceNormal) {
          ownedNormalAtlas = previousNormal!;
          normalPixels = previousNormals!;
        }
        if (derivedHeightsChanged) {
          if (!canInPlacePuddle) {
            ownedPuddleAtlas = previousPuddle!;
            puddleAtlasPixels = previousPuddlePixels!;
          }
          puddleHydrology = previousHydrology!;
          puddleCompiler = previousCompiler!;
        }
        if (heightRegionsChanged) setHeightRegions(previousRegions!);
        heightRevision = oldRevision;
        patchEpoch = epoch;
      }
    };
    const candidate: PreparedTerrainRegionUpdate = {
      heightsChanged: heightRegionsChanged,
      heightDirtyRects,
      commit: () => {
        if (state !== "prepared" || destroyed || patchEpoch !== epoch) throw Error("Stale Terrain prepared update");
        try {
          transaction!.commit();
        } catch (error) {
          heightRevision = oldRevision;
          patchEpoch = epoch;
          throw error;
        }
        normalsProvided = nextNormalsProvided;
        if (normalsChanged && !canInPlaceNormal) {
          ownedNormalAtlas = nextNormal!;
          normalPixels = nextNormals!;
        }
        if (derivedHeightsChanged) {
          if (!canInPlacePuddle) {
            ownedPuddleAtlas = nextPuddle!;
            puddleAtlasPixels = nextHydrology!.pixels;
          } else {
            // Keep puddleHydrology.pixels synchronized with the in-place mutated backing buffer.
            puddleHydrology = nextHydrology!;
            if (puddleHydrology.pixels !== puddleAtlasPixels) {
              puddleHydrology.pixels.set(puddleAtlasPixels);
            }
          }
          puddleHydrology = nextHydrology!;
          puddleCompiler = nextCompiler!;
        }
        if (heightRegionsChanged) setHeightRegions(nextRegionList!);
        derivedHeightPacking = heightPacking;
        if (patches.length) heightRevision++;
        patchEpoch++;
        state = "committed";
      },
      rollback: () => {
        if (state === "committed") {
          try {
            restore();
          } finally {
            state = "prepared";
          }
        }
      },
      finalize: () => {
        if (state !== "committed") throw Error("Terrain update is not committed");
        state = "finished";
        preparedUpdates.delete(candidate);
        const retiredNormal = previousNormal;
        const retiredPuddle = previousPuddle;
        clearRefs();
        if (normalsChanged && !canInPlaceNormal) retiredNormal?.destroy();
        if (derivedHeightsChanged && !canInPlacePuddle) retiredPuddle?.destroy();
      },
      discard: () => {
        if (state === "finished") return;
        try {
          if (state === "committed") restore();
        } finally {
          state = "finished";
          preparedUpdates.delete(candidate);
          const abortedNormal = nextNormal;
          const abortedPuddle = nextPuddle;
          clearRefs();
          if (normalsChanged && !canInPlaceNormal) abortedNormal?.destroy();
          if (derivedHeightsChanged && !canInPlacePuddle) abortedPuddle?.destroy();
        }
      }
    };
    preparedUpdates.add(candidate);
    return candidate;
  };
  const binding: TerrainClipmapMaterialBinding = {
    material: ownedMaterial,
    farMaterial: ownedFarMaterial,
    farMaterialFirstLod: farMaterialOptions?.firstLod,
    activeRegionCount: heightPacking.regions.length,
    heightAtlasSize: [heightPacking.width, heightPacking.height],
    activeLayerCount: layerPacking?.layers.length ?? 0,
    activeAlphamapCount: layerPacking?.alphamaps.length ?? 0,
    get puddleHydrology(): TerrainPuddleHydrologyField {
      return puddleHydrology;
    },
    gridOrigin,
    heightSamplingSource,
    getRegionHeightSamples(regionId: string): Uint16Array | undefined {
      return canonicalRegionSamples.get(regionId);
    },
    setLayerDiffuseColors(patches): void {
      if (destroyed) throw Error("Terrain binding is destroyed");
      if (!layerPacking || !ownedLayerResources) throw Error("Terrain has no layer residency");
      const pixels = layerPacking.layerMetadataPixels,
        next = pixels.slice();
      const identities = new Set<string>();
      for (const patch of patches) {
        const key = JSON.stringify([patch.regionId, patch.layerId]);
        if (identities.has(key)) throw Error("Duplicate Terrain layer colour override");
        identities.add(key);
        const layer = layerPacking.layers.find(
          (layer) => layer.regionId === patch.regionId && layer.id === patch.layerId
        );
        if (!layer) throw Error("Terrain layer colour target is not resident: " + key);
        if (
          patch.color &&
          (patch.color.length !== 4 || !patch.color.every((c) => Number.isFinite(c) && c >= 0 && c <= 1))
        )
          throw RangeError("Terrain diffuse colours must be finite linear RGBA in [0, 1]");
        const offset = layer.index * layerPacking.layerMetadataWidth * 4;
        const color = patch.color;
        if (patch.tint && color) {
          next.set(
            layer.diffuseRemapMin.map((value, i) => value * color[i]),
            offset + 4
          );
          next.set(
            layer.diffuseRemapMax.map((value, i) => value * color[i]),
            offset + 8
          );
        } else {
          next.set(color ?? layer.diffuseRemapMin, offset + 4);
          next.set(color ?? layer.diffuseRemapMax, offset + 8);
        }
      }
      if (next.every((value, i) => value === pixels[i])) return;
      const texture = ownedLayerResources.layerMetadata as Texture2D;
      try {
        texture.setPixelBuffer(next);
      } catch (error) {
        texture.setPixelBuffer(pixels);
        throw error;
      }
      // Keep the same backing array used by device-loss restoration.
      pixels.set(next);
      const indices = layerPacking.alphamaps[0]?.layerIndices;
      if (indices) {
        const colors = new Float32Array(16);
        indices.forEach((index, channel) => {
          if (index >= 0)
            colors.set(
              pixels.subarray(
                index * layerPacking.layerMetadataWidth * 4 + 4,
                index * layerPacking.layerMetadataWidth * 4 + 8
              ),
              channel * 4
            );
        });
        // The simple single-map variants use uniforms instead of metadata fetches.
        for (const material of [ownedMaterial, ownedFarMaterial])
          if (material) {
            material.shaderData.setFloatArray("material_TerrainSimpleColors", colors);
            if (layerPacking.singleDiffuseTexture) {
              const textured = layerPacking.layers.filter((layer) => layer.diffuseTextureIndex >= 0);
              if (textured.length > 0 && textured.every((layer) => layer.diffuse === textured[0].diffuse)) {
                const offset = textured[0].index * layerPacking.layerMetadataWidth * 4;
                material.shaderData.setVector4(
                  "material_TerrainSimpleTextureMin",
                  new Vector4(pixels[offset + 4], pixels[offset + 5], pixels[offset + 6], pixels[offset + 7])
                );
                material.shaderData.setVector4(
                  "material_TerrainSimpleTextureMax",
                  new Vector4(pixels[offset + 8], pixels[offset + 9], pixels[offset + 10], pixels[offset + 11])
                );
              }
            }
          }
      }
    },
    updateHeightRegion(patch): void {
      this.updateHeightRegions([patch]);
    },
    updateHeightRegionFrame(patch): void {
      if (destroyed) throw new Error("Terrain Clipmap material binding has been destroyed");
      validateHeightPatch(patch, heightRegionsById);
      const decode = frameDecode(patch);
      if (derivedHeightPacking.pixels === heightPacking.pixels) {
        derivedHeightPacking = { ...derivedHeightPacking, pixels: heightPacking.pixels.slice() };
      }
      patchEpoch++;
      uploadHeightPatch(patch, heightRegionsById, heightPacking, ownedHeightAtlas, canonicalRegionSamples);
      bindFrameDecode(patch, decode);
      heightRevision++;
    },
    updateHeightRegions(patches): void {
      if (destroyed) throw new Error("Terrain Clipmap material binding has been destroyed");
      if (!patches.length) return;
      for (const patch of patches) validateHeightPatch(patch, heightRegionsById);
      const decodes = patches.map(frameDecode);
      const rebuildHydrology =
        derivedHeightPacking.pixels !== heightPacking.pixels ||
        patches.some((patch, index) => {
          const offset = heightRegionIndices.get(patch.regionId)! * 2;
          const [nextOffset, nextScale] = decodes[index];
          return heightDecode[offset] !== nextOffset || heightDecode[offset + 1] !== nextScale;
        });
      patchEpoch++;
      for (const [index, patch] of patches.entries()) {
        uploadHeightPatch(patch, heightRegionsById, heightPacking, ownedHeightAtlas, canonicalRegionSamples);
        bindFrameDecode(patch, decodes[index]);
      }
      let nextPacking = derivedHeightPacking;
      let nextCompiler = puddleCompiler;
      if (rebuildHydrology) {
        // A direct edit also adopts any height samples already uploaded by animation.
        const regions = heightPacking.regions.map((region, index) => ({
          ...region,
          heightDecodeOffset: heightDecode[index * 2],
          heightDecodeScale: heightDecode[index * 2 + 1]
        }));
        nextPacking = { ...heightPacking, regions };
        nextCompiler = new TerrainPuddleHydrologyCompiler(
          regions.map((region) => ({
            ...region,
            heightSampleSize: [region.width, region.height],
            heightSamples: readHeightRegionSamples(nextPacking, region)
          })),
          maxTextureSize,
          puddleHydrologyOptions
        );
      }
      bakeTerrainNormalAtlas(nextPacking, normalPixels);
      normalsProvided = false;
      ownedNormalAtlas.setPixelBuffer(normalPixels);
      const nextHydrology = rebuildHydrology ? nextCompiler.compile() : nextCompiler.updateHeightRegions(patches);
      const nextPuddleAtlas = createAtlasTexture(
        engine,
        "Terrain puddle hydrology atlas",
        nextHydrology.width,
        nextHydrology.height,
        TextureFormat.R8G8_UNorm,
        nextHydrology.pixels,
        TextureFilterMode.Bilinear
      );
      bindTerrainPuddleHydrology(ownedMaterial, nextPuddleAtlas, nextHydrology, heightPacking.regions);
      if (ownedFarMaterial) {
        bindTerrainPuddleHydrology(ownedFarMaterial, nextPuddleAtlas, nextHydrology, heightPacking.regions);
      }
      const previousPuddleAtlas = ownedPuddleAtlas;
      ownedPuddleAtlas = nextPuddleAtlas;
      puddleAtlasPixels = nextHydrology.pixels;
      puddleHydrology = nextHydrology;
      puddleCompiler = nextCompiler;
      derivedHeightPacking = nextPacking;
      previousPuddleAtlas.destroy();
      heightRevision++;
    },
    updateAlphamapRegion(patch): void {
      if (destroyed) throw new Error("Terrain Clipmap material binding has been destroyed");
      const packing = layerPacking;
      const atlas = ownedLayerResources?.alphamapAtlas as Texture2D | undefined;
      if (!packing || !atlas) throw new Error("Terrain Clipmap has no active Alphamap residency");
      const alphamap = alphamapsByKey.get(`${patch.regionId}\u0000${patch.mapIndex}`);
      if (!alphamap) {
        throw new Error(
          `Terrain Alphamap atlas does not contain Region ${JSON.stringify(patch.regionId)} map ${patch.mapIndex}`
        );
      }
      const [originX, originZ] = patch.sampleOrigin;
      const [width, height] = patch.sampleSize;
      if (
        !Number.isInteger(originX) ||
        !Number.isInteger(originZ) ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        originX < 0 ||
        originZ < 0 ||
        width < 1 ||
        height < 1 ||
        originX + width > alphamap.width ||
        originZ + height > alphamap.height
      ) {
        throw new Error(
          `Terrain Alphamap patch is outside Region ${JSON.stringify(patch.regionId)} map ${patch.mapIndex}`
        );
      }
      if (patch.pixels.length !== width * height * 4) {
        throw new Error(
          `Terrain Alphamap patch for Region ${JSON.stringify(patch.regionId)} map ${patch.mapIndex} has an invalid payload size`
        );
      }
      for (let localZ = 0; localZ < height; localZ++) {
        const sourceOffset = localZ * width * 4;
        const atlasOffset = ((alphamap.y + originZ + localZ) * packing.alphamapAtlasWidth + alphamap.x + originX) * 4;
        packing.alphamapAtlasPixels.set(patch.pixels.subarray(sourceOffset, sourceOffset + width * 4), atlasOffset);
      }
      atlas.setPixelBuffer(patch.pixels, 0, alphamap.x + originX, alphamap.y + originZ, width, height);
      patchEpoch++;
    },
    prepareRegionUpdate(update, options): PreparedTerrainRegionUpdate {
      if (destroyed) throw Error("Terrain binding is destroyed");
      const reuseDerivedAtlases = options?.reuseDerivedAtlases === true;
      const epoch = patchEpoch,
        oldRevision = heightRevision;
      if (update.sources.length !== heightPacking.regions.length) throw Error("Terrain Region set changed");
      const sourceById = new Map<string, TerrainClipmapRegionSource>();
      for (const source of update.sources) {
        if (sourceById.has(source.id)) throw Error("Terrain Region grid changed");
        sourceById.set(source.id, source);
      }
      const patches: { next: TerrainHeightAtlasFrame; old: TerrainHeightAtlasFrame }[] = [];
      const heightDirtyRects = new Map<string, TerrainPreparedHeightDirtyRect>();
      const previousDerivedPacking: TerrainHeightAtlasPacking | undefined = derivedHeightPacking;
      const hasTransientHeights = derivedHeightPacking.pixels !== heightPacking.pixels;
      let canonicalDecodeChanged = false;
      let derivedDecodeChanged = false;
      for (const region of heightPacking.regions) {
        const source = sourceById.get(region.id);
        if (
          !source ||
          source.heightSampleSize[0] !== region.width ||
          source.heightSampleSize[1] !== region.height ||
          region.worldPosition.some((n, i) => n !== source.worldPosition[i]) ||
          region.worldSize.some((n, i) => n !== source.worldSize[i])
        )
          throw Error("Terrain Region grid changed");
        const index = heightRegionIndices.get(region.id)!;
        const oldSamples = canonicalRegionSamples.get(region.id) ?? readHeightRegionSamples(heightPacking, region);
        const oldDecode = { offset: heightDecode[index * 2], scale: heightDecode[index * 2 + 1] };
        const decode = { offset: Math.fround(source.heightDecodeOffset), scale: Math.fround(source.heightDecodeScale) };
        if (
          !Number.isFinite(decode.offset) ||
          !Number.isFinite(decode.scale) ||
          decode.scale <= 0 ||
          !Number.isFinite(Math.fround(decode.offset + decode.scale))
        )
          throw Error("Invalid Terrain decode");
        canonicalDecodeChanged ||=
          Math.fround(region.heightDecodeOffset) !== decode.offset ||
          Math.fround(region.heightDecodeScale) !== decode.scale;
        if (hasTransientHeights) {
          const derived = derivedHeightPacking.regions[index];
          derivedDecodeChanged ||=
            Math.fround(derived.heightDecodeOffset) !== decode.offset ||
            Math.fround(derived.heightDecodeScale) !== decode.scale;
        }
        const changed =
          oldDecode.offset !== decode.offset || oldDecode.scale !== decode.scale
            ? { x: 0, z: 0, width: region.width, height: region.height }
            : terrainChangedRectangle(oldSamples, source.heightSamples, region.width, region.height);
        if (changed) {
          heightDirtyRects.set(region.id, changed);
          const common = {
            regionId: region.id,
            sampleOrigin: [changed.x, changed.z] as const,
            sampleSize: [changed.width, changed.height] as const
          };
          patches.push({
            next: {
              ...common,
              samples: terrainRectangleSamples(source.heightSamples, region.width, changed),
              heightDecode: decode
            },
            old: {
              ...common,
              samples: terrainRectangleSamples(oldSamples, region.width, changed),
              heightDecode: oldDecode
            }
          });
        }
      }
      const nextNormalsProvided = update.sources.some((source) => source.normalSamples !== undefined);
      const needsNextPacking =
        hasTransientHeights || patches.length > 0 || canonicalDecodeChanged || normalsProvided !== nextNormalsProvided;
      let nextPacking = heightPacking;
      if (needsNextPacking) {
        nextPacking = packTerrainHeightAtlas(update.sources, maxTextureSize);
        if (nextPacking.width !== heightPacking.width || nextPacking.height !== heightPacking.height)
          throw Error("Terrain packing changed");
        for (const region of heightPacking.regions) {
          const nextRegion = nextPacking.regions.find((r) => r.id === region.id);
          if (!nextRegion || region.x !== nextRegion.x || region.y !== nextRegion.y)
            throw Error("Terrain Region grid changed");
        }
      }
      const alpha: { next: TerrainAlphamapAtlasPatch; old: TerrainAlphamapAtlasPatch }[] = [];
      const alphaKeys = new Set<string>();
      for (const source of update.alphamaps ?? []) {
        const key = `${source.regionId}\u0000${source.mapIndex}`;
        if (alphaKeys.has(key)) throw Error("Duplicate prepared Terrain Alphamap");
        alphaKeys.add(key);
        const region = alphamapsByKey.get(`${source.regionId}\u0000${source.mapIndex}`);
        if (!region || !layerPacking || source.sampleSize[0] !== region.width || source.sampleSize[1] !== region.height)
          throw Error("Terrain Alphamap grid changed");
        const changed = findAtlasSubrectDiff(
          layerPacking.alphamapAtlasPixels,
          layerPacking.alphamapAtlasWidth,
          region.x,
          region.y,
          region.width,
          region.height,
          source.pixels,
          4
        );
        if (changed) {
          const common = {
            regionId: source.regionId,
            mapIndex: source.mapIndex,
            sampleOrigin: [changed.x, changed.z] as const,
            sampleSize: [changed.width, changed.height] as const
          };
          alpha.push({
            next: { ...common, pixels: terrainRectangleSamples(source.pixels, region.width, changed, 4) },
            old: {
              ...common,
              pixels: extractAtlasSubrectSamples(
                layerPacking.alphamapAtlasPixels,
                layerPacking.alphamapAtlasWidth,
                region.x,
                region.y,
                changed,
                4
              )
            }
          });
        }
      }
      const previousNormal: Texture2D | undefined = ownedNormalAtlas,
        previousPuddle: Texture2D | undefined = ownedPuddleAtlas,
        previousNormals: Uint8Array | undefined = normalPixels,
        previousPuddlePixels: Uint8Array | undefined = puddleAtlasPixels;
      const previousHydrology: TerrainPuddleHydrologyField | undefined = puddleHydrology,
        previousCompiler: TerrainPuddleHydrologyCompiler | undefined = puddleCompiler,
        previousRegions: readonly TerrainHeightAtlasRegion[] | undefined = heightPacking.regions;
      const derivedHeightsChanged = hasTransientHeights
        ? derivedDecodeChanged || heightAtlasPixelsDiffer(derivedHeightPacking.pixels, nextPacking.pixels)
        : patches.length > 0;
      const heightRegionsChanged = canonicalDecodeChanged || derivedHeightsChanged;
      const previousNormalsProvided = normalsProvided;
      let nextNormals: Uint8Array | undefined = normalPixels;
      if (nextNormalsProvided) {
        const providedUnchanged =
          !derivedHeightsChanged &&
          previousNormalsProvided &&
          providedNormalsMatchCurrentAtlas(update.sources, heightPacking, normalPixels);
        nextNormals = providedUnchanged
          ? normalPixels
          : packTerrainNormalAtlas(
              update.sources,
              needsNextPacking ? nextPacking : packTerrainHeightAtlas(update.sources, maxTextureSize),
              normalPixels
            );
      } else if (derivedHeightsChanged || previousNormalsProvided) {
        nextNormals = bakeTerrainNormalAtlas(nextPacking);
      }
      const normalsChanged = nextNormals !== normalPixels;
      const canIncrementalHydrology =
        derivedHeightsChanged &&
        heightPacking.regions.length === 1 &&
        !hasTransientHeights &&
        !canonicalDecodeChanged &&
        patches.length > 0;
      const nextCompiler: TerrainPuddleHydrologyCompiler | undefined = derivedHeightsChanged
        ? canIncrementalHydrology
          ? puddleCompiler.clone()
          : new TerrainPuddleHydrologyCompiler(update.sources, maxTextureSize, puddleHydrologyOptions)
        : puddleCompiler;
      const nextHydrology: TerrainPuddleHydrologyField | undefined = derivedHeightsChanged
        ? canIncrementalHydrology
          ? nextCompiler!.updateHeightRegions(patches.map((p) => p.next))
          : nextCompiler!.compile()
        : puddleHydrology;

      return finalizePreparedRegionCandidate({
        reuseDerivedAtlases,
        epoch,
        oldRevision,
        patches,
        heightDirtyRects,
        alpha,
        derivedHeightsChanged,
        heightRegionsChanged,
        previousNormalsProvided,
        nextNormalsProvided,
        normalsChanged,
        nextPacking,
        nextNormals,
        nextCompiler,
        nextHydrology,
        previousNormal,
        previousPuddle,
        previousNormals,
        previousPuddlePixels,
        previousHydrology,
        previousCompiler,
        previousRegions,
        previousDerivedPacking
      });
    },
    async prepareRegionUpdateAsync(update, options): Promise<PreparedTerrainRegionUpdate> {
      if (destroyed) throw Error("Terrain binding is destroyed");
      const signal = options?.signal;
      signal?.throwIfAborted();
      const budget = options?.frameBudget ?? createLocalClipmapFrameBudget(4.5);
      const reuseDerivedAtlases = options?.reuseDerivedAtlases ?? true;
      const epoch = patchEpoch,
        oldRevision = heightRevision;
      if (update.sources.length !== heightPacking.regions.length) throw Error("Terrain Region set changed");
      const sourceById = new Map<string, TerrainClipmapRegionSource>();
      for (const source of update.sources) {
        if (sourceById.has(source.id)) throw Error("Terrain Region grid changed");
        sourceById.set(source.id, source);
      }
      const patches: { next: TerrainHeightAtlasFrame; old: TerrainHeightAtlasFrame }[] = [];
      const heightDirtyRects = new Map<string, TerrainPreparedHeightDirtyRect>();
      const previousDerivedPacking: TerrainHeightAtlasPacking | undefined = derivedHeightPacking;
      const hasTransientHeights = derivedHeightPacking.pixels !== heightPacking.pixels;
      let canonicalDecodeChanged = false;
      let derivedDecodeChanged = false;
      for (const region of heightPacking.regions) {
        const source = sourceById.get(region.id);
        if (
          !source ||
          source.heightSampleSize[0] !== region.width ||
          source.heightSampleSize[1] !== region.height ||
          region.worldPosition.some((n, i) => n !== source.worldPosition[i]) ||
          region.worldSize.some((n, i) => n !== source.worldSize[i])
        )
          throw Error("Terrain Region grid changed");
        const index = heightRegionIndices.get(region.id)!;
        const oldSamples = canonicalRegionSamples.get(region.id) ?? readHeightRegionSamples(heightPacking, region);
        const oldDecode = { offset: heightDecode[index * 2], scale: heightDecode[index * 2 + 1] };
        const decode = { offset: Math.fround(source.heightDecodeOffset), scale: Math.fround(source.heightDecodeScale) };
        if (
          !Number.isFinite(decode.offset) ||
          !Number.isFinite(decode.scale) ||
          decode.scale <= 0 ||
          !Number.isFinite(Math.fround(decode.offset + decode.scale))
        )
          throw Error("Invalid Terrain decode");
        canonicalDecodeChanged ||=
          Math.fround(region.heightDecodeOffset) !== decode.offset ||
          Math.fround(region.heightDecodeScale) !== decode.scale;
        if (hasTransientHeights) {
          const derived = derivedHeightPacking.regions[index];
          derivedDecodeChanged ||=
            Math.fround(derived.heightDecodeOffset) !== decode.offset ||
            Math.fround(derived.heightDecodeScale) !== decode.scale;
        }
        const changed =
          oldDecode.offset !== decode.offset || oldDecode.scale !== decode.scale
            ? { x: 0, z: 0, width: region.width, height: region.height }
            : terrainChangedRectangle(oldSamples, source.heightSamples, region.width, region.height);
        if (changed) {
          heightDirtyRects.set(region.id, changed);
          const common = {
            regionId: region.id,
            sampleOrigin: [changed.x, changed.z] as const,
            sampleSize: [changed.width, changed.height] as const
          };
          patches.push({
            next: {
              ...common,
              samples: terrainRectangleSamples(source.heightSamples, region.width, changed),
              heightDecode: decode
            },
            old: {
              ...common,
              samples: terrainRectangleSamples(oldSamples, region.width, changed),
              heightDecode: oldDecode
            }
          });
        }
      }
      await budget.yieldIfNeeded(signal);
      if (destroyed) throw Error("Terrain binding is destroyed");

      const nextNormalsProvided = update.sources.some((source) => source.normalSamples !== undefined);
      const needsNextPacking =
        hasTransientHeights || patches.length > 0 || canonicalDecodeChanged || normalsProvided !== nextNormalsProvided;
      let nextPacking = heightPacking;
      if (needsNextPacking) {
        nextPacking = packTerrainHeightAtlas(update.sources, maxTextureSize);
        if (nextPacking.width !== heightPacking.width || nextPacking.height !== heightPacking.height)
          throw Error("Terrain packing changed");
        for (const region of heightPacking.regions) {
          const nextRegion = nextPacking.regions.find((r) => r.id === region.id);
          if (!nextRegion || region.x !== nextRegion.x || region.y !== nextRegion.y)
            throw Error("Terrain Region grid changed");
        }
        await budget.yieldIfNeeded(signal);
        if (destroyed) throw Error("Terrain binding is destroyed");
      }

      const alpha: { next: TerrainAlphamapAtlasPatch; old: TerrainAlphamapAtlasPatch }[] = [];
      const alphaKeys = new Set<string>();
      for (const source of update.alphamaps ?? []) {
        const key = `${source.regionId}\u0000${source.mapIndex}`;
        if (alphaKeys.has(key)) throw Error("Duplicate prepared Terrain Alphamap");
        alphaKeys.add(key);
        const region = alphamapsByKey.get(`${source.regionId}\u0000${source.mapIndex}`);
        if (!region || !layerPacking || source.sampleSize[0] !== region.width || source.sampleSize[1] !== region.height)
          throw Error("Terrain Alphamap grid changed");
        const changed = findAtlasSubrectDiff(
          layerPacking.alphamapAtlasPixels,
          layerPacking.alphamapAtlasWidth,
          region.x,
          region.y,
          region.width,
          region.height,
          source.pixels,
          4
        );
        if (changed) {
          const common = {
            regionId: source.regionId,
            mapIndex: source.mapIndex,
            sampleOrigin: [changed.x, changed.z] as const,
            sampleSize: [changed.width, changed.height] as const
          };
          alpha.push({
            next: { ...common, pixels: terrainRectangleSamples(source.pixels, region.width, changed, 4) },
            old: {
              ...common,
              pixels: extractAtlasSubrectSamples(
                layerPacking.alphamapAtlasPixels,
                layerPacking.alphamapAtlasWidth,
                region.x,
                region.y,
                changed,
                4
              )
            }
          });
        }
        await budget.yieldIfNeeded(signal);
        if (destroyed) throw Error("Terrain binding is destroyed");
      }

      const derivedHeightsChanged = hasTransientHeights
        ? derivedDecodeChanged || heightAtlasPixelsDiffer(derivedHeightPacking.pixels, nextPacking.pixels)
        : patches.length > 0;
      const heightRegionsChanged = canonicalDecodeChanged || derivedHeightsChanged;
      const previousNormalsProvided = normalsProvided;
      let nextNormals: Uint8Array | undefined = normalPixels;
      if (nextNormalsProvided) {
        const providedUnchanged =
          !derivedHeightsChanged &&
          previousNormalsProvided &&
          providedNormalsMatchCurrentAtlas(update.sources, heightPacking, normalPixels);
        nextNormals = providedUnchanged
          ? normalPixels
          : packTerrainNormalAtlas(
              update.sources,
              needsNextPacking ? nextPacking : packTerrainHeightAtlas(update.sources, maxTextureSize),
              normalPixels
            );
      } else if (derivedHeightsChanged || previousNormalsProvided) {
        nextNormals = bakeTerrainNormalAtlas(nextPacking);
      }
      await budget.yieldIfNeeded(signal);
      if (destroyed) throw Error("Terrain binding is destroyed");

      const normalsChanged = nextNormals !== normalPixels;
      const canIncrementalHydrology =
        derivedHeightsChanged &&
        heightPacking.regions.length === 1 &&
        !hasTransientHeights &&
        !canonicalDecodeChanged &&
        patches.length > 0;
      const nextCompiler: TerrainPuddleHydrologyCompiler | undefined = derivedHeightsChanged
        ? canIncrementalHydrology
          ? puddleCompiler.clone()
          : new TerrainPuddleHydrologyCompiler(update.sources, maxTextureSize, puddleHydrologyOptions)
        : puddleCompiler;
      const nextHydrology: TerrainPuddleHydrologyField | undefined = derivedHeightsChanged
        ? canIncrementalHydrology
          ? await nextCompiler!.updateHeightRegionsAsync(
              patches.map((p) => p.next),
              { signal, frameBudget: budget }
            )
          : await nextCompiler!.compileAsync({ signal, frameBudget: budget })
        : puddleHydrology;
      if (destroyed) throw Error("Terrain binding is destroyed");

      return finalizePreparedRegionCandidate({
        reuseDerivedAtlases,
        epoch,
        oldRevision,
        patches,
        heightDirtyRects,
        alpha,
        derivedHeightsChanged,
        heightRegionsChanged,
        previousNormalsProvided,
        nextNormalsProvided,
        normalsChanged,
        nextPacking,
        nextNormals,
        nextCompiler,
        nextHydrology,
        previousNormal: ownedNormalAtlas,
        previousPuddle: ownedPuddleAtlas,
        previousNormals: normalPixels,
        previousPuddlePixels: puddleAtlasPixels,
        previousHydrology: puddleHydrology,
        previousCompiler: puddleCompiler,
        previousRegions: heightPacking.regions,
        previousDerivedPacking
      });
    },
    destroy(): void {
      if (destroyed) return;
      for (const update of [...preparedUpdates]) update.discard();
      destroyed = true;
      derivedHeightPacking = heightPacking;
      ownedFarMaterial?.destroy();
      ownedMaterial.destroy();
      ownedLayerResources?.destroy();
      ownedPuddleAtlas.destroy();
      ownedNormalAtlas.destroy();
      ownedHeightAtlas.destroy();
    }
  };
  return binding;
}

function validateFarMaterialOptions(options: Readonly<TerrainFarMaterialOptions> | undefined): void {
  if (!options) return;
  if (!Number.isInteger(options.firstLod) || options.firstLod < 1) {
    throw new RangeError("Terrain far Material must begin at a positive integer Clipmap LOD");
  }
  if (
    !options.farMacro.trim() ||
    (options.nearTransitionMacro !== undefined && !options.nearTransitionMacro.trim()) ||
    options.sharedMacros?.some((macro) => !macro.trim())
  ) {
    throw new RangeError("Terrain far Material macros must not be empty");
  }
  const macros = [options.farMacro, options.nearTransitionMacro, ...(options.sharedMacros ?? [])].filter(
    (macro): macro is string => macro !== undefined
  );
  if (new Set(macros).size !== macros.length) {
    throw new RangeError("Terrain near-transition, far, and shared Material macros must be distinct");
  }
}

function bindTerrainPuddleHydrology(
  material: Material,
  atlas: Texture2D,
  hydrology: TerrainPuddleHydrologyField,
  heightRegions: readonly TerrainHeightAtlasRegion[]
): void {
  const rects = new Float32Array(TERRAIN_CLIPMAP_MAX_ACTIVE_REGIONS * 4);
  const hydrologyById = new Map(hydrology.regions.map((region) => [region.id, region] as const));
  heightRegions.forEach((region, index) => {
    const hydrologyRegion = hydrologyById.get(region.id);
    if (!hydrologyRegion) {
      throw new Error(`Terrain puddle hydrology is missing active Region "${region.id}"`);
    }
    rects.set([hydrologyRegion.x, hydrologyRegion.y, hydrologyRegion.width, hydrologyRegion.height], index * 4);
  });
  material.shaderData.setTexture("material_TerrainPuddleAtlas", atlas);
  material.shaderData.setVector2(
    "material_TerrainPuddleAtlasInvSize",
    new Vector2(1 / hydrology.width, 1 / hydrology.height)
  );
  material.shaderData.setFloatArray("material_TerrainRegionPuddleRects", rects);
}

function validateHeightPatch(
  patch: TerrainHeightAtlasPatch,
  heightRegionsById: ReadonlyMap<string, TerrainHeightAtlasRegion>
): void {
  const region = heightRegionsById.get(patch.regionId);
  if (!region) throw new Error(`Terrain height atlas does not contain active Region "${patch.regionId}"`);
  const [originX, originZ] = patch.sampleOrigin;
  const [width, height] = patch.sampleSize;
  if (
    !Number.isInteger(originX) ||
    !Number.isInteger(originZ) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    originX < 0 ||
    originZ < 0 ||
    width < 1 ||
    height < 1 ||
    originX + width > region.width ||
    originZ + height > region.height
  ) {
    throw new Error(`Terrain height atlas patch is outside Region "${patch.regionId}"`);
  }
  if (patch.samples.length !== width * height) {
    throw new Error(`Terrain height atlas patch for Region "${patch.regionId}" has an invalid payload size`);
  }
}

function heightAtlasPixelsDiffer(before: Uint8Array, after: Uint8Array): boolean {
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) return true;
  return false;
}

function readHeightRegionSamples(packing: TerrainHeightAtlasPacking, region: TerrainHeightAtlasRegion): Uint16Array {
  const samples = new Uint16Array(region.width * region.height);
  for (let z = 0; z < region.height; z++) {
    const rowOffset = ((region.y + z) * packing.width + region.x) * 2;
    for (let x = 0; x < region.width; x++) {
      const offset = rowOffset + x * 2;
      samples[z * region.width + x] = packing.pixels[offset] | (packing.pixels[offset + 1] << 8);
    }
  }
  return samples;
}

function uploadHeightPatch(
  patch: TerrainHeightAtlasPatch,
  heightRegionsById: ReadonlyMap<string, TerrainHeightAtlasRegion>,
  heightPacking: TerrainHeightAtlasPacking,
  heightAtlas: Texture2D,
  canonicalRegionSamples?: Map<string, Uint16Array>
): void {
  const region = heightRegionsById.get(patch.regionId)!;
  const [originX, originZ] = patch.sampleOrigin;
  const [width, height] = patch.sampleSize;
  const canonical = canonicalRegionSamples?.get(patch.regionId);
  const upload = new Uint8Array(width * height * 2);
  for (let localZ = 0; localZ < height; localZ++) {
    const canonicalRowStart = canonical ? (originZ + localZ) * region.width + originX : 0;
    for (let localX = 0; localX < width; localX++) {
      const sample = patch.samples[localZ * width + localX];
      if (canonical) canonical[canonicalRowStart + localX] = sample;
      const uploadOffset = (localZ * width + localX) * 2;
      upload[uploadOffset] = sample & 0xff;
      upload[uploadOffset + 1] = sample >>> 8;
      const atlasOffset = ((region.y + originZ + localZ) * heightPacking.width + region.x + originX + localX) * 2;
      heightPacking.pixels[atlasOffset] = upload[uploadOffset];
      heightPacking.pixels[atlasOffset + 1] = upload[uploadOffset + 1];
    }
  }
  heightAtlas.setPixelBuffer(upload, 0, region.x + originX, region.y + originZ, width, height);
}

function findAtlasSubrectDiff(
  atlasPixels: Uint8Array,
  atlasStrideWidth: number,
  regionX: number,
  regionY: number,
  width: number,
  height: number,
  nextPixels: Uint8Array,
  channels: number
): TerrainPreparedHeightDirtyRect | undefined {
  const expectedLength = width * height * channels;
  if (nextPixels.length !== expectedLength) {
    throw new Error(`Terrain atlas payload length ${nextPixels.length} does not match ${width}x${height}x${channels}`);
  }
  let minX = width,
    maxX = -1,
    minZ = height,
    maxZ = -1;
  for (let z = 0; z < height; z++) {
    const atlasRowBase = ((regionY + z) * atlasStrideWidth + regionX) * channels;
    const nextRowBase = z * width * channels;
    for (let x = 0; x < width; x++) {
      const aOff = atlasRowBase + x * channels;
      const nOff = nextRowBase + x * channels;
      let differs = false;
      for (let c = 0; c < channels; c++) {
        if (atlasPixels[aOff + c] !== nextPixels[nOff + c]) {
          differs = true;
          break;
        }
      }
      if (differs) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
  }
  if (maxX < minX || maxZ < minZ) return undefined;
  return { x: minX, z: minZ, width: maxX - minX + 1, height: maxZ - minZ + 1 };
}

function extractAtlasSubrectSamples(
  atlasPixels: Uint8Array,
  atlasStrideWidth: number,
  regionX: number,
  regionY: number,
  rect: TerrainPreparedHeightDirtyRect,
  channels: number
): Uint8Array {
  const out = new Uint8Array(rect.width * rect.height * channels);
  const rowBytes = rect.width * channels;
  for (let localZ = 0; localZ < rect.height; localZ++) {
    const atlasStart = ((regionY + rect.z + localZ) * atlasStrideWidth + regionX + rect.x) * channels;
    out.set(atlasPixels.subarray(atlasStart, atlasStart + rowBytes), localZ * rowBytes);
  }
  return out;
}

function writeAtlasSubrectBytes(
  atlasPixels: Uint8Array,
  atlasStrideWidth: number,
  rect: TerrainPreparedHeightDirtyRect,
  subrectBytes: Uint8Array,
  channels: number
): void {
  const rowBytes = rect.width * channels;
  for (let localZ = 0; localZ < rect.height; localZ++) {
    const atlasStart = ((rect.z + localZ) * atlasStrideWidth + rect.x) * channels;
    const subStart = localZ * rowBytes;
    atlasPixels.set(subrectBytes.subarray(subStart, subStart + rowBytes), atlasStart);
  }
}

function buildAtlasDirtyBytePatch(
  oldPixels: Uint8Array,
  nextPixels: Uint8Array,
  width: number,
  height: number,
  channels: number
):
  | {
      readonly rect: TerrainPreparedHeightDirtyRect;
      readonly oldBytes: Uint8Array;
      readonly nextBytes: Uint8Array;
    }
  | undefined {
  const rect = findAtlasSubrectDiff(oldPixels, width, 0, 0, width, height, nextPixels, channels);
  if (!rect) return undefined;
  return {
    rect,
    oldBytes: extractAtlasSubrectSamples(oldPixels, width, 0, 0, rect, channels),
    nextBytes: extractAtlasSubrectSamples(nextPixels, width, 0, 0, rect, channels)
  };
}

function providedNormalsMatchCurrentAtlas(
  sources: readonly TerrainClipmapRegionSource[],
  packing: TerrainHeightAtlasPacking,
  currentNormalPixels: Uint8Array
): boolean {
  for (const region of packing.regions) {
    const source = sources.find((s) => s.id === region.id);
    if (!source || !source.normalSamples) return false;
    if (source.normalSamples.length !== region.width * region.height * 2) return false;
    const diff = findAtlasSubrectDiff(
      currentNormalPixels,
      packing.width,
      region.x,
      region.y,
      region.width,
      region.height,
      source.normalSamples,
      2
    );
    if (diff) return false;
  }
  return true;
}

function createLocalClipmapFrameBudget(budgetMs = 4.5): { yieldIfNeeded(signal?: AbortSignal): Promise<boolean> } {
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  let sliceStartedAt = now();
  let pending: Promise<void> | undefined;
  const yieldOnce = (): Promise<void> => {
    if (
      typeof requestAnimationFrame === "function" &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      return new Promise<void>((resolve) => {
        let done = false;
        let rafId: number | undefined;
        const finish = () => {
          if (done) return;
          done = true;
          if (rafId !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
          clearTimeout(timerId);
          resolve();
        };
        const timerId = setTimeout(finish, 24);
        rafId = requestAnimationFrame(() => finish());
      });
    }
    if (typeof MessageChannel !== "undefined") {
      return new Promise<void>((resolve, reject) => {
        const channel = new MessageChannel();
        const close = () => {
          channel.port1.onmessage = null;
          channel.port1.close();
          channel.port2.close();
        };
        channel.port1.onmessage = () => {
          close();
          resolve();
        };
        try {
          channel.port2.postMessage(null);
        } catch (error) {
          close();
          reject(error);
        }
      });
    }
    return new Promise<void>((resolve) => setTimeout(resolve, 0));
  };
  return {
    async yieldIfNeeded(signal?: AbortSignal): Promise<boolean> {
      signal?.throwIfAborted();
      if (pending !== undefined || now() - sliceStartedAt >= budgetMs) {
        if (!pending) {
          pending = yieldOnce().finally(() => {
            pending = undefined;
            sliceStartedAt = now();
          });
        }
        await pending;
        signal?.throwIfAborted();
        return true;
      }
      return false;
    }
  };
}

function selectTerrainGridOrigin(
  regions: readonly { id: string; worldPosition: readonly [x: number, y: number, z: number] }[]
): readonly [x: number, z: number] {
  const selected = [...regions].sort(
    (left, right) =>
      left.worldPosition[0] - right.worldPosition[0] ||
      left.worldPosition[2] - right.worldPosition[2] ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  )[0];
  if (!selected) throw new Error("Terrain Clipmap grid origin requires one active Region");
  return [selected.worldPosition[0], selected.worldPosition[2]];
}

const terrainTexturePools = new WeakMap<Engine, TerrainTextureArrayPool<Texture2D, Texture>>();
function createTerrainLayerResidencyBackend(
  engine: Engine,
  maxTextureSize: number
): TerrainLayerResidencyBackend<Texture2D, Texture> {
  let pool = terrainTexturePools.get(engine);
  if (!pool) terrainTexturePools.set(engine, (pool = new TerrainTextureArrayPool()));
  const borrows = new Map<Texture, { release(): void }>();
  return {
    createAlphamapAtlas(width, height, pixels, linearFiltering): Texture {
      return createAtlasTexture(
        engine,
        "Terrain alphamap residency atlas",
        width,
        height,
        TextureFormat.R8G8B8A8_UNorm,
        pixels,
        linearFiltering ? TextureFilterMode.Bilinear : TextureFilterMode.Point
      );
    },
    createMetadataTexture(name, width, height, pixels): Texture {
      return createMetadataTexture(engine, name, width, height, pixels);
    },
    createLayerTextureArray(kind, sources, contentIds): Texture {
      const lease = pool!.acquire(
        kind,
        sources,
        contentIds,
        () => createLayerTextureArray(engine, kind, sources, maxTextureSize),
        (resource) => resource.destroy()
      );
      borrows.set(lease.resource, lease);
      return lease.resource;
    },
    destroy(resource): void {
      const lease = borrows.get(resource);
      if (lease) {
        borrows.delete(resource);
        lease.release();
      } else resource.destroy();
    }
  };
}

class TerrainAtlasContentRestorer extends ContentRestorer<Texture2D> {
  constructor(
    resource: Texture2D,
    private readonly _pixels: ArrayBufferView
  ) {
    super(resource);
  }

  override restoreContent(): void {
    this.resource.setPixelBuffer(this._pixels);
  }
}

class TerrainLayerArrayContentRestorer extends ContentRestorer<Texture2DArray> {
  constructor(
    resource: Texture2DArray,
    private readonly _pixels: Uint8Array
  ) {
    super(resource);
  }

  override restoreContent(): void {
    const resource = this.resource;
    resource.setPixelBuffer(0, this._pixels, 0, 0, 0, resource.width, resource.height, resource.length);
    resource.generateMipmaps();
  }
}

function createAtlasTexture(
  engine: Engine,
  name: string,
  width: number,
  height: number,
  format: TextureFormat,
  pixels: ArrayBufferView,
  filterMode = TextureFilterMode.Point
): Texture2D {
  const texture = new Texture2D(engine, width, height, format, false, false);
  try {
    texture.name = name;
    texture.filterMode = filterMode;
    texture.wrapModeU = texture.wrapModeV = TextureWrapMode.Clamp;
    texture.setPixelBuffer(pixels);
    engine.resourceManager.addContentRestorer(new TerrainAtlasContentRestorer(texture, pixels));
    return texture;
  } catch (error) {
    texture.destroy();
    throw error;
  }
}

function createMetadataTexture(
  engine: Engine,
  name: string,
  width: number,
  height: number,
  pixels: Float32Array
): Texture2D {
  return createAtlasTexture(engine, name, width, height, TextureFormat.R32G32B32A32_SFloat, pixels);
}

function createLayerTextureArray(
  engine: Engine,
  kind: TerrainLayerTextureKind,
  sources: readonly (Texture2D | undefined)[],
  maxTextureSize: number
): Texture2DArray {
  const firstSource = sources.find((source): source is Texture2D => source !== undefined);
  let width = 1;
  let height = 1;
  let anisoLevel = 1;
  for (const source of sources) {
    if (!source) continue;
    width = Math.max(width, source.width);
    height = Math.max(height, source.height);
    anisoLevel = Math.max(anisoLevel, source.anisoLevel);
  }
  const isSRGBColorSpace = firstSource?.isSRGBColorSpace ?? kind === "diffuse";
  const physicalLayerCount = Math.max(1, sources.length);
  if (width > maxTextureSize || height > maxTextureSize) {
    throw unsupportedLayerTexture(
      `Terrain ${kind} layer texture ${width}x${height} exceeds device texture limit ${maxTextureSize}`
    );
  }
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index];
    if (!source) continue;
    if (source.format !== TextureFormat.R8G8B8A8_UNorm || source.isSRGBColorSpace !== isSRGBColorSpace) {
      throw unsupportedLayerTexture(
        `Terrain ${kind} texture array requires RGBA8 textures in one color space; layer ${index} is ${source.width}x${source.height} ${TextureFormat[source.format]}`
      );
    }
  }

  const layerByteLength = width * height * 4;
  const pixels = new Uint8Array(layerByteLength * physicalLayerCount);
  const readbackCache = new Map<Texture2D, Uint8Array>();
  for (let layerIndex = 0; layerIndex < physicalLayerCount; layerIndex++) {
    const target = pixels.subarray(layerIndex * layerByteLength, (layerIndex + 1) * layerByteLength);
    const source = sources[layerIndex];
    if (!source) {
      fillDefaultLayerPixels(target, kind);
      continue;
    }
    let sourcePixels = readbackCache.get(source);
    if (!sourcePixels) {
      sourcePixels = new Uint8Array(source.width * source.height * 4);
      try {
        source.getPixelBuffer(sourcePixels);
      } catch (error) {
        throw new TerrainLayerResidencyError(
          TerrainLayerResidencyErrorCode.UnsupportedLayerTexture,
          `Terrain ${kind} layer ${layerIndex} cannot be copied into renderer residency`,
          { cause: error }
        );
      }
      readbackCache.set(source, sourcePixels);
    }
    if (source.width === width && source.height === height) target.set(sourcePixels);
    else resampleRgba8(sourcePixels, source.width, source.height, target, width, height);
  }

  const texture = new Texture2DArray(
    engine,
    width,
    height,
    physicalLayerCount,
    TextureFormat.R8G8B8A8_UNorm,
    true,
    isSRGBColorSpace
  );
  try {
    texture.name = `Terrain ${kind} layer residency`;
    texture.filterMode = TextureFilterMode.Trilinear;
    texture.anisoLevel = anisoLevel;
    texture.wrapModeU = texture.wrapModeV = TextureWrapMode.Repeat;
    texture.setPixelBuffer(0, pixels, 0, 0, 0, width, height, physicalLayerCount);
    texture.generateMipmaps();
    engine.resourceManager.addContentRestorer(new TerrainLayerArrayContentRestorer(texture, pixels));
    return texture;
  } catch (error) {
    texture.destroy();
    throw error;
  }
}

function resampleRgba8(
  source: Uint8Array,
  sourceWidth: number,
  sourceHeight: number,
  target: Uint8Array,
  targetWidth: number,
  targetHeight: number
): void {
  const scaleX = sourceWidth / targetWidth;
  const scaleY = sourceHeight / targetHeight;
  for (let targetY = 0; targetY < targetHeight; targetY++) {
    const sourceY = Math.min(sourceHeight - 1, Math.floor((targetY + 0.5) * scaleY));
    for (let targetX = 0; targetX < targetWidth; targetX++) {
      const sourceX = Math.min(sourceWidth - 1, Math.floor((targetX + 0.5) * scaleX));
      const sourceOffset = (sourceY * sourceWidth + sourceX) * 4;
      const targetOffset = (targetY * targetWidth + targetX) * 4;
      target[targetOffset] = source[sourceOffset];
      target[targetOffset + 1] = source[sourceOffset + 1];
      target[targetOffset + 2] = source[sourceOffset + 2];
      target[targetOffset + 3] = source[sourceOffset + 3];
    }
  }
}

function fillDefaultLayerPixels(pixels: Uint8Array, kind: TerrainLayerTextureKind): void {
  const rgba = kind === "normal" ? [128, 128, 255, 255] : kind === "mask" ? [0, 255, 0, 0] : [255, 255, 255, 255];
  for (let offset = 0; offset < pixels.length; offset += 4) pixels.set(rgba, offset);
}

function unsupportedLayerTexture(message: string): TerrainLayerResidencyError {
  return new TerrainLayerResidencyError(TerrainLayerResidencyErrorCode.UnsupportedLayerTexture, message);
}

function inferUniformVertexSpacing(sources: readonly TerrainClipmapRegionSource[]): number {
  const first = sources[0];
  const spacing = first.worldSize[0] / (first.heightSampleSize[0] - 1);
  for (const source of sources) {
    const x = source.worldSize[0] / (source.heightSampleSize[0] - 1);
    const z = source.worldSize[2] / (source.heightSampleSize[1] - 1);
    if (!nearlyEqual(x, spacing) || !nearlyEqual(z, spacing)) {
      throw new Error(`Geometry Clipmap Region "${source.id}" does not share one isotropic height grid`);
    }
  }
  return spacing;
}

function nearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= Number.EPSILON * 16 * Math.max(1, Math.abs(left), Math.abs(right));
}

function setTerrainMaterialMacro(material: Material, name: string, enabled: boolean): void {
  if (enabled) material.shaderData.enableMacro(name);
  else material.shaderData.disableMacro(name);
}
