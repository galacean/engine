import { rockLodScreenHeights } from "@galacean/engine-terrain/rock-formation/RockLodPolicy";
import { LOD_SCREEN_HEIGHT_HYSTERESIS_RATIO } from "@galacean/engine-terrain/terrain/lod/TerrainLodGroupRuntime";
import { prepareRockLodMeshes, rockLodMeshes } from "../../integrations/terrain/rock-formation/RockLodMeshes";
import type { PreparedTerrainUpdate } from "@galacean/engine-terrain/terrain/clipmap/TerrainPreparedUpdate";
import type { SeedWorldAuthoringRuntimeBoundsV1 } from "../../world/SeedWorldAuthoringRuntimeDelta";
import { createNaturalTreeSpeciesRegions } from "../../planning-data/NaturalVegetationProfile";
import { vegetationRank } from "@galacean/engine-vegetation/world/VegetationRandom";
import { hashSeed } from "@galacean/engine-terrain/rock-formation/math";
import { sampleSeedWorldHeight } from "../../runtime/SeedWorldFields.ts";
import {
  SeedWorldArrayPickBatch,
  type SeedWorldPickVisitor
} from "@galacean/engine-project/rendering/SeedWorldPickBatch";
import {
  createFarShadowRenderersProxy,
  setFarShadowCascadeProxy
} from "@galacean/engine-project/rendering/FarShadowCascadeProxy";
import { resolvePlanningNaturalPlantPick } from "./PlanningWorldPicking";
import { VegetationColors, type VegetationColorSample } from "../VegetationColors";
import {
  landscapeGrassPaletteArea,
  LANDSCAPE_GRASS_COVERAGE
} from "../../integrations/vegetation/VegetationLandscapeGrass.ts";
import {
  getSeedWorldAssetPlacementProfile,
  DETAIL_HORIZONTAL_SCALE_VARIATION_MINIMUM,
  DETAIL_HORIZONTAL_SCALE_VARIATION_MAXIMUM,
  SEED_WORLD_SURFACE_DETAIL_TERMINAL_DISTANCE_MULTIPLIER
} from "../../world/SeedWorldAssetPlacementProfile";
import {
  BoundingBox,
  BoxColliderShape,
  Color,
  Matrix,
  MeshRenderer,
  StaticCollider,
  Vector3,
  Vector4,
  type Material,
  type ModelMesh,
  type PBRMaterial,
  type Camera,
  type Entity
} from "@galacean/engine";
import type {
  AssetAssemblySourceLibrary,
  AtomicAssemblyPlacement
} from "@galacean/engine-vegetation/asset-assembly/AssetAssemblySourceLibrary";
import { PlantSpeciesSources } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesSources";
import {
  PLANT_SPECIES,
  PLANT_SPECIES_CATALOG,
  PLANT_SPECIES_MATERIALS,
  PLANT_GROUND_COVER_VARIATIONS,
  PLANT_TREE_SPECIES
} from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesCatalog";
import { VEGETATION_AUTHORING_REFERENCE_SCALE } from "@galacean/engine-vegetation/asset-assembly/AssetAssemblyRenderProfile";
import {
  playAssetEntranceEffect,
  playAssetExitEffect,
  playAssetUpdateEffect
} from "@galacean/engine-vegetation/asset-assembly/AssetEntranceEffect";
import { plantSpeciesResourceUrl } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesResources";
import {
  createProceduralPlantLoadCache,
  ProceduralPlantLibraryRuntime
} from "@galacean/engine-vegetation/asset-assembly/ProceduralPlantLibraryRuntime";
import { loadPlantJSON } from "@galacean/engine-vegetation/asset-assembly/ProceduralPlantResources";
import {
  loadProceduralPlantMaterialBindings,
  plantMaterialRole
} from "@galacean/engine-vegetation/asset-assembly/ProceduralPlantMaterialBindings";
import type { SeedWorldTerrainRuntime } from "../../runtime/SeedWorldTerrainRuntime.ts";
import { TerrainLodGroupRendererRuntime } from "@galacean/engine-terrain/terrain/lod/TerrainLodGroupRendererRuntime";
import { SEED_WORLD_POPULATION_RUNTIME_PROFILE } from "../../runtime/SeedWorldPopulationRuntimeCell.ts";
import { resolveSeedWorldTreeTransitionHeights } from "../../world/SeedWorldRuntimeLodProfile";
import {
  NATURAL_VEGETATION_COMPANION_PATCHES,
  SEED_WORLD_NATURAL_VEGETATION_EXCLUDED_ASSET_IDS
} from "../../runtime/NaturalVegetationLayers.ts";
import { companionAnchorReach } from "@galacean/engine-vegetation/world/VegetationCompanionPatches";
import type {
  LandscapePlantInstance,
  VegetationLandscapePlan
} from "@galacean/engine-vegetation/world/VegetationLandscapePlan";
import type { IslandPlan, PlanPoint } from "../../semantic-study/IslandPlanModel";
import { envelope } from "../../semantic-study/IslandPlanAtoms";
import { overlap } from "../../semantic-study/WorldPlanningGeometry";
import {
  adoptPlanningHeightmap,
  cachedPlanningHeightmap,
  type PlanningHeightmap
} from "../../semantic-study/PlanningHeightmap";
import type { SeedWorldFields } from "../../runtime/SeedWorldFields.ts";
import type { SeedWorldPopulationPreview } from "../../runtime/SeedWorldPopulationPlan.ts";
import {
  PlanningNaturalVegetation,
  planningEditablePlants,
  type PlanningPlantAsset
} from "./PlanningNaturalVegetation";
import {
  PLANT_MATERIAL_SLOTS,
  nativeMaterialPart,
  plantMaterialColorOverrideMask,
  plantMaterialField,
  resolvePlantMaterialColor,
  validatePlantMaterialParameters,
  type PlantMaterialParameters
} from "../PlantMaterialParameters";
import { resolveGeneratedFlowerAssetWeights } from "../../planning-data/FlowerAssetWeights";
import { WORLD_TEMPLATE_ART, templateRockCollisionPolicy } from "../WorldTemplateArtDirection";
import { resolveRockCollision, type RockCollisionPolicy } from "../RockCollisionPolicy";
import type { LandscapeView, LandscapeFocus } from "@galacean/engine-vegetation/world/VegetationLandscapePlan";
import type { RockFormationSettings } from "../../integrations/terrain/rock-formation/Settings";
import {
  createRockVariantMaterial,
  prepareRockLodDither
} from "../../integrations/terrain/rock-formation/RockMaterial";
import {
  acquireRockVariantMesh,
  pickRockVariant,
  prepareRockVariant,
  rockVariantFit,
  rockVariantPools
} from "../../integrations/terrain/rock-formation/Variants";
import type { RockColorBlend } from "../../integrations/terrain/rock-formation/ColorPalette.ts";
import { setRockColorBlend } from "../../integrations/terrain/rock-formation/ColorMaterial";
import { rockFormationGround } from "../../integrations/terrain/rock-formation/Placement";
import type { RockFormationJob, RockFormationMesh, V3 } from "@galacean/engine-terrain/rock-formation/types";
import {
  createSeedWorldExactInstanceLodEntry,
  SeedWorldExactInstanceCellRuntime,
  type SeedWorldExactInstanceSpatialEntry
} from "../../world/SeedWorldExactInstanceCellRuntime";
import {
  applyUnderstoryBucketSpecToRenderer,
  buildInstancedUnderstoryRecord,
  buildUnderstoryBucketSpec,
  canInstanceUnderstoryLevels,
  NaturalUnderstoryInstancedPool,
  UNDERSTORY_DISTANCE_HYSTERESIS_METRES,
  type CollapsedUnderstoryLevel,
  type InstancedUnderstoryBucketSpec,
  type InstancedUnderstoryRecord
} from "./NaturalUnderstoryInstancedPool";
import {
  createTreeAssemblyInstancedMesh,
  createTreeAssemblyInstanceStorage,
  TREE_ASSEMBLY_GPU_VARIATION_INSTANCE_FLOATS,
  TREE_ASSEMBLY_INSTANCE_FLOATS
} from "@galacean/engine-vegetation/asset-assembly/TreeAssemblyInstancedMesh";
import type { VegetationCompanionAnchor } from "@galacean/engine-vegetation/world/VegetationCompanionPatches";
import type {
  PlantAppearanceSample,
  PlantColorSample
} from "@galacean/engine-vegetation/world/VegetationColorVariation";
import type { FlowerRegion } from "../ecology/FlowerRegions";
import type { PlanningResource } from "../PlanningResources";
import { compilePlanningAuthoredTreeInstances } from "./PlanningPopulationData";
import { createSeedWorldFrameBudget, type SeedWorldFrameBudget } from "../../world/SeedWorldPreparationTask";
import { warmupSeedWorldRendererVariants } from "../../world/SeedWorldShaderWarmup";

type PlantSource = ReturnType<ProceduralPlantLibraryRuntime["getPlacementSources"]>[number];
type Source = Pick<PlantSource, "bounds" | "rendererBindings"> & {
  entry: Pick<PlantSource["entry"], "id" | "category" | "instanceScale">;
  kind?: "stone";
  transitionHeights?: readonly number[];
  variantStone?: true;
  /** Exact uniform-XZ fitted `[width, exposedHeight, depth]` in metres at `instance.scale = 1`. */
  stoneFittedSize?: readonly [number, number, number];
};
/** One colliding tree-root companion stone OBB evaluated by the unified `RockCollisionPolicy`. */
export interface CompanionStoneObstacle {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  /** Math-plane yaw in radians matching `PlanningAnimalHabitat` OBB convention (`-entityRotationYRad`). */
  readonly yaw: number;
  readonly width: number;
  readonly depth: number;
  readonly bottom: number;
  readonly top: number;
}
type CompanionStoneColliderEntry = {
  record: CellPlantRecord;
  obstacle: {
    readonly id: string;
    readonly x: number;
    readonly z: number;
    readonly yaw: number;
    readonly width: number;
    readonly depth: number;
    bottom: number;
    top: number;
  };
  colliderEntity?: Entity;
};
type Plant = {
  root: Entity;
  lod: TerrainLodGroupRendererRuntime;
  instance: LandscapePlantInstance;
  pickBatches: readonly SeedWorldArrayPickBatch[];
  groundHeight: number;
  grassRootPositions: readonly Vector4[];
  foliageRenderers: readonly MeshRenderer[];
  barkRenderers: readonly MeshRenderer[];
  appearanceBindings: readonly { renderer: MeshRenderer; source: Source["rendererBindings"][number] }[];
};
type CellPlantRecord = {
  instance: LandscapePlantInstance;
  groundHeight: number;
  stagedGroundHeight?: number;
  refYOffset: number;
  worldSize: number;
  terminalCutoff: number;
  plant?: Plant;
  instanced?: InstancedUnderstoryRecord;
};
type Cell = {
  root: Entity;
  plants: Plant[];
  records?: CellPlantRecord[];
  instancedRecords?: InstancedUnderstoryRecord[];
  stoneColliders?: CompanionStoneColliderEntry[];
  counts: Readonly<Record<string, number>>;
  populations: VegetationLandscapePlan["diagnostics"]["populations"];
  decorations?: VegetationLandscapePlan["diagnostics"]["decorations"];
  visibilityRejected: number;
};
type FoliageColors = Record<
  string,
  {
    plants: number;
    brightness: [number, number];
    rendererLuminance: [number, number];
    chromaticity: [[number, number], [number, number], [number, number]];
  }
>;
const plantingHeights = new Map(PLANT_SPECIES.map((entry) => [entry.id, entry.vegetation.plantingHeightM]));
/** Display preview owned by a published World; accepted edits persist through project transactions. */
export interface PlanningPlantAppearancePreview {
  baseColor?: readonly [number, number, number];
  shaderData?: Readonly<Record<string, number | readonly [number, number, number, number]>>;
  macros?: Readonly<Record<string, boolean>>;
}
/** Shared procedural resources plus ordinary MeshRenderers: Engine native instancing remains authoritative. */
export class PlanningNaturalVegetationRuntime {
  private readonly libraries: ProceduralPlantLibraryRuntime[] = [];
  private catalogSources?: PlantSpeciesSources;
  private materials?: Awaited<ReturnType<typeof loadProceduralPlantMaterialBindings>>;
  private sources: Map<string, Source>[] = [];
  private readonly metadataSources = new Map<
    string,
    Pick<Source, "entry" | "bounds" | "kind" | "variantStone"> & { lodCount?: number }
  >();
  private readonly loadedProceduralIds = new Set<string>();
  private terrainGrassHost?: Pick<SeedWorldTerrainRuntime, "registerGrassAppearanceMaterial">;
  private rockSettings?: RockFormationSettings;
  private rockSignal?: AbortSignal;
  private blockingPresentationDrain = false;
  private initialDrainPosition?: { x: number; z: number };
  private materializeCamX = NaN;
  private materializeCamY = NaN;
  private materializeCamZ = NaN;
  private materializeCamFov = NaN;
  private materializePendingMore = false;
  private planner!: PlanningNaturalVegetation;
  private population!: SeedWorldPopulationPreview;
  plantAssets: readonly PlanningPlantAsset[] = [];
  private readonly trees: Plant[] = [];
  private readonly treePool = new Map<string, Plant>();
  private readonly plantEffects = new Map<Plant, AbortController>();
  private readonly instancedTreeEffects = new Map<string, { plant: Plant; record?: InstancedUnderstoryRecord }>();
  private readonly exitingPlants = new WeakSet<Plant>();
  private readonly treeRecords: InstancedUnderstoryRecord[] = [];
  private readonly treeRecordPool = new Map<string, InstancedUnderstoryRecord>();
  private readonly stagedTreeRecordHeights = new WeakMap<InstancedUnderstoryRecord, number>();
  private readonly previewColors = new Map<string, readonly [number, number, number]>();
  private localColors?: VegetationColors;
  private readonly previewSurfaces = new WeakMap<Material, PlanningPlantAppearancePreview>();
  private height!: PlanningHeightmap;
  private readonly cells = new Map<string, Cell>();
  private readonly groundingTargetTrees: Plant[] = [];
  private readonly groundingTargetTreeRecords: InstancedUnderstoryRecord[] = [];
  private readonly groundingTargetCells: Array<{ key: string; cell: Cell }> = [];
  private detailTask?: Promise<void>;
  private readonly plantLodEntries = new WeakMap<Plant, SeedWorldExactInstanceSpatialEntry>();
  private readonly lodCells: SeedWorldExactInstanceCellRuntime;
  private lodMembershipDirty = true;
  private lastLodMembershipRebuildTime = -Infinity;
  private readonly pendingAddedLodEntries = new Set<SeedWorldExactInstanceSpatialEntry>();
  private readonly pendingRemovedLodEntries = new Set<SeedWorldExactInstanceSpatialEntry>();
  private streamX = NaN;
  private streamZ = NaN;
  private lodEnabled = true;
  private pendingCells: { key: string; x: number; z: number; distance: number }[] = [];
  private readonly groundExclusions = new Map<string, readonly PlanPoint[][]>();
  private readonly stoneObstacleListeners = new Set<
    (cellKey: string, obstacles: readonly CompanionStoneObstacle[] | undefined) => void
  >();
  private readonly publishedStoneObstacleKeys = new Set<string>();
  private foliageColors?: FoliageColors;
  private barkColors?: FoliageColors;
  private readonly treeRoot: Entity;
  private readonly detailRoot: Entity;
  private readonly resourceRoot: Entity;
  private rockSources?: Awaited<ReturnType<typeof createCompanionRockSources>>;
  private treeRegions?: Record<
    string,
    {
      dominantGroup: string;
      species: Record<string, number>;
      interior: number;
      interiorOtherSpecies: number;
      boundary: number;
    }
  >;
  private time = 0;
  private disposed = false;
  private error?: string;
  private preparedGroundingFields?: SeedWorldFields;
  private rockGround?: ReturnType<typeof rockFormationGround>;
  private preparedRockGround?: ReturnType<typeof rockFormationGround>;
  private readonly grassMaterials = new Set<Material>();
  private readonly groundCoverMaterials = new Map<Material, Map<string, Material>>();
  private readonly groundCoverBrightness: Record<string, number> = {};
  private readonly releaseGrassAppearance: Array<() => void> = [];
  private excludedAssetIds: ReadonlySet<string> = SEED_WORLD_NATURAL_VEGETATION_EXCLUDED_ASSET_IDS;
  private readonly instancedTrees: NaturalUnderstoryInstancedPool;
  private readonly instancedUnderstory: NaturalUnderstoryInstancedPool;
  private warmedSpecsSeeded = false;
  private readonly warmedBucketSpecKeys = new Set<string>();
  private readonly warmedPlantEffectKeys = new Set<string>();
  private gpuAssetEnsureQueue: Promise<void> = Promise.resolve();
  private constructor(
    private readonly owner: Entity,
    treeParent: Entity,
    detailParent: Entity,
    private readonly camera: Camera,
    private readonly library: AssetAssemblySourceLibrary,
    private plan: IslandPlan,
    private groundingFields: SeedWorldFields,
    private materialParameters: PlantMaterialParameters,
    private readonly presentation?: { view: LandscapeView; focus: LandscapeFocus }
  ) {
    // Renderer visibility and shadow culling still belong to the engine for these plants.
    this.lodCells = new SeedWorldExactInstanceCellRuntime(camera, [], undefined, false);
    this.treeRoot = treeParent.createChild("Natural meadow trees");
    this.instancedTrees = new NaturalUnderstoryInstancedPool(this.treeRoot, camera, "Natural trees instanced pool", {
      maxShadowCascadeIndex: 3,
      shadowLodPolicy: "lowest"
    });
    this.detailRoot = detailParent.createChild("Natural meadow understory");
    this.instancedUnderstory = new NaturalUnderstoryInstancedPool(
      this.detailRoot,
      camera,
      "Natural understory instanced pool",
      {
        maxShadowCascadeIndex: 0,
        shadowLodPolicy: "lowest"
      }
    );
    this.resourceRoot = owner.createChild("Natural meadow sources");
    this.resourceRoot.isActive = false;
  }
  /** Presentation-only understory visibility; trees and generated placement data stay intact. */
  get understoryVisible(): boolean {
    return this.detailRoot.isActive;
  }

  /** Cached generated natural trees for the currently published plan, if initialized. */
  get generatedNaturalTrees(): readonly LandscapePlantInstance[] | undefined {
    return this.planner?.trees;
  }

  /** Active excluded plant asset IDs for this vegetation runtime. */
  get activeExcludedAssetIds(): ReadonlySet<string> {
    return this.excludedAssetIds;
  }

  /** Canonical terrain heightmap currently bound to this vegetation runtime. */
  get terrainHeightmap(): PlanningHeightmap | undefined {
    return this.height;
  }

  /** Resident native planning vegetation counts grouped by Seed World category. */
  get residentAcceptedCounts(): Readonly<{ tree: number; shrub: number; flower: number; grass: number }> {
    let tree = 0;
    let shrub = 0;
    let flower = 0;
    for (const plant of this.trees) {
      if (plant.instance.layerId === "灌木" || plant.instance.layerId === "小灌木") shrub++;
      else tree++;
    }
    for (const record of this.treeRecords) {
      if (record.excluded) continue;
      if (record.instance.layerId === "灌木" || record.instance.layerId === "小灌木") shrub++;
      else tree++;
    }
    for (const cell of this.cells.values()) {
      tree += cell.counts["乔木"] ?? 0;
      shrub += (cell.counts["小灌木"] ?? 0) + (cell.counts["灌木"] ?? 0);
      flower += cell.counts["零星野花"] ?? 0;
    }
    return { tree, shrub, flower, grass: 0 };
  }

  setUnderstoryVisible(visible: boolean): void {
    this.detailRoot.isActive = visible;
    if (visible) {
      this.instancedUnderstory?.update(
        SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres,
        true
      );
    }
  }

  private appearanceMaterials(assetId: string, materialId: string): Set<Material> {
    return new Set(
      this.sources
        .flatMap(
          (level) =>
            level
              .get(assetId)
              ?.rendererBindings.filter((binding) => binding.materialId === materialId)
              .flatMap((binding) => binding.renderer.getMaterials()) ?? []
        )
        .filter((material): material is Material => !!material)
    );
  }

  appearancePreview(assetId: string, materialId: string): PlanningPlantAppearancePreview {
    const surface = [...this.appearanceMaterials(assetId, materialId)]
      .map((material) => this.previewSurfaces.get(material))
      .find(Boolean);
    const baseColor = this.previewColors.get(JSON.stringify([assetId, materialId]));
    return structuredClone({ ...surface, ...(baseColor ? { baseColor } : {}) });
  }

  /** Synchronous uniform/instance-data updates: keep the World, meshes and placement intact. */
  previewAppearance(assetId: string, materialId: string, patch: PlanningPlantAppearancePreview): void {
    if (this.disposed) throw new Error("Vegetation is disposed");
    if (
      patch.baseColor &&
      (patch.baseColor.length !== 3 || !patch.baseColor.every((value) => Number.isFinite(value) && value >= 0))
    )
      throw new Error("Invalid vegetation preview color");
    for (const value of Object.values(patch.shaderData ?? {}))
      if (
        typeof value === "number"
          ? !Number.isFinite(value)
          : !Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)
      )
        throw new Error("Invalid vegetation preview uniform");
    if (Object.values(patch.macros ?? {}).some((value) => typeof value !== "boolean"))
      throw new Error("Invalid vegetation preview switch");
    const materials = this.appearanceMaterials(assetId, materialId);
    if (!materials.size) throw new Error(`Vegetation material slot is unavailable: ${assetId}/${materialId}`);
    if (patch.baseColor) {
      this.previewColors.set(JSON.stringify([assetId, materialId]), [...patch.baseColor]);
      const refresh = (plant: Plant) => {
        if (plant.instance.assetId !== assetId) return;
        for (const { renderer, source } of plant.appearanceBindings)
          if (source.materialId === materialId) {
            applyPlantRendererColor(
              renderer,
              this.plantColor(plant.instance, source),
              !!source.renderer.shaderData.getVector4("renderer_ProceduralTreeLeafColor")
            );
            for (const channel of ["R", "G", "B"])
              renderer.shaderData.enableMacro(`RENDERER_PLANT_COLOR_OVERRIDE_${channel}`);
          }
      };
      for (const plant of this.treePool.values()) refresh(plant);
      for (const cell of this.cells.values()) for (const plant of cell.plants) refresh(plant);
      const refreshInstancedColor = (pool?: NaturalUnderstoryInstancedPool) =>
        pool?.refreshAppearanceColors(
          assetId,
          materialId,
          (instance, matId) => {
            const source = this.sourceForPlant(instance, 0);
            const binding = source?.rendererBindings.find((item) => item.materialId === matId);
            return binding ? this.plantColor(instance, binding) : undefined;
          },
          (id, matId) => plantMaterialColorOverrideMask(this.materialParameters, id, matId),
          true
        );
      refreshInstancedColor(this.instancedTrees);
      refreshInstancedColor(this.instancedUnderstory);
      this.instancedTrees?.update(Infinity, false, (this.owner?.scene?.shadowDistance ?? 150) + 30);
      this.instancedUnderstory?.update(SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres);
    }
    for (const material of materials) {
      const previous = this.previewSurfaces.get(material);
      this.previewSurfaces.set(material, {
        shaderData: { ...previous?.shaderData, ...patch.shaderData },
        macros: { ...previous?.macros, ...patch.macros }
      });
      for (const [property, value] of Object.entries(patch.shaderData ?? {})) {
        if (typeof value === "number") material.shaderData.setFloat(property, value);
        else material.shaderData.setColor(property, new Color(...value));
      }
      for (const [macro, enabled] of Object.entries(patch.macros ?? {})) {
        if (enabled) material.shaderData.enableMacro(macro);
        else material.shaderData.disableMacro(macro);
      }
    }
    this.foliageColors = undefined;
    this.barkColors = undefined;
  }

  /** Stage an in-place plant material parameter update without rebuilding the vegetation runtime. */
  prepareMaterialParameters(nextRaw: PlantMaterialParameters): {
    readonly changedAssetIds: readonly string[];
    commit(): void;
    discard(): void;
  } {
    const next = validatePlantMaterialParameters(nextRaw);
    const changedAssetIds = new Set<string>();
    const changedSlots = new Set<string>();
    for (const slot of PLANT_MATERIAL_SLOTS) {
      const changed = (["r", "g", "b"] as const).some((channel) => {
        const key = plantMaterialField(slot.assetId, slot.materialId, channel);
        return this.materialParameters[key] !== next[key];
      });
      if (changed) {
        changedAssetIds.add(slot.assetId);
        changedSlots.add(`${slot.assetId}\0${slot.materialId}`);
      }
    }
    let consumed = false;
    return {
      changedAssetIds: [...changedAssetIds],
      commit: () => {
        if (consumed || this.disposed) return;
        consumed = true;
        this.materialParameters = next;
        if (!changedSlots.size) return;
        const camPos = this.camera.entity.transform.worldPosition;
        const maxEffectDistSq = 140 * 140;
        const effectCandidates: Array<
          | { kind: "plant"; plant: Plant; distSq: number }
          | { kind: "instanced"; record: InstancedUnderstoryRecord; distSq: number }
        > = [];
        // Precompute immutable per-slot override descriptors outside the plant loop
        // (ShaderData.setVector3 stores Vector3 by reference, so each slot owns an immutable Vector3).
        const slotOverrides = new Map<
          string,
          {
            readonly authoredChannels: readonly [number, number, number];
            readonly previewColor: boolean;
            readonly mask: Vector3;
          }
        >();
        for (const slot of PLANT_MATERIAL_SLOTS) {
          const slotKey = `${slot.assetId}\0${slot.materialId}`;
          if (!changedSlots.has(slotKey)) continue;
          const authoredChannels = plantMaterialColorOverrideMask(
            this.materialParameters,
            slot.assetId,
            slot.materialId
          );
          slotOverrides.set(slotKey, {
            authoredChannels,
            previewColor: this.previewColors.has(JSON.stringify([slot.assetId, slot.materialId])),
            mask: new Vector3(...authoredChannels)
          });
        }
        const refresh = (plant: Plant) => {
          if (!changedAssetIds.has(plant.instance.assetId)) return;
          let updated = false;
          for (const { renderer, source } of plant.appearanceBindings) {
            const override = slotOverrides.get(`${plant.instance.assetId}\0${source.materialId}`);
            if (!override) continue;
            updated = true;
            const { authoredChannels, previewColor, mask } = override;
            for (const [index, channel] of (["R", "G", "B"] as const).entries()) {
              const macro = `RENDERER_PLANT_COLOR_OVERRIDE_${channel}`;
              if (previewColor || authoredChannels[index]) renderer.shaderData.enableMacro(macro);
              else renderer.shaderData.disableMacro(macro);
            }
            if (source.renderer.getMaterials().some((material) => material && this.grassMaterials.has(material))) {
              renderer.shaderData.setVector3("renderer_GrassColorOverrideMask", mask);
            }
            applyPlantRendererColor(
              renderer,
              this.plantColor(plant.instance, source),
              !!source.renderer.shaderData.getVector4("renderer_ProceduralTreeLeafColor")
            );
          }
          if (updated && !this.exitingPlants.has(plant) && !plant.root.destroyed && !plant.root.pendingDestroy) {
            const dx = plant.instance.position[0] - camPos.x;
            const dz = plant.instance.position[2] - camPos.z;
            const distSq = dx * dx + dz * dz;
            if (distSq <= maxEffectDistSq) effectCandidates.push({ kind: "plant", plant, distSq });
          }
        };
        for (const plant of this.treePool.values()) refresh(plant);
        for (const cell of this.cells.values()) for (const plant of cell.plants) refresh(plant);
        for (const slot of PLANT_MATERIAL_SLOTS) {
          const override = slotOverrides.get(`${slot.assetId}\0${slot.materialId}`);
          if (!override) continue;
          const resolveColor = (instance: LandscapePlantInstance, matId: string) => {
            const binding = this.sourceForPlant(instance, 0)?.rendererBindings.find((b) => b.materialId === matId);
            return binding ? this.plantColor(instance, binding) : undefined;
          };
          const resolveOverrideMask = (aId: string, matId: string) =>
            plantMaterialColorOverrideMask(this.materialParameters, aId, matId);
          this.instancedTrees?.refreshAppearanceColors(
            slot.assetId,
            slot.materialId,
            resolveColor,
            resolveOverrideMask,
            override.previewColor
          );
          this.instancedUnderstory?.refreshAppearanceColors(
            slot.assetId,
            slot.materialId,
            resolveColor,
            resolveOverrideMask,
            override.previewColor
          );
        }
        for (const record of this.treeRecords) {
          if (!changedAssetIds.has(record.instance.assetId) || this.groundExcluded(record.instance)) continue;
          const dx = record.instance.position[0] - camPos.x;
          const dz = record.instance.position[2] - camPos.z;
          const distSq = dx * dx + dz * dz;
          if (distSq <= maxEffectDistSq) effectCandidates.push({ kind: "instanced", record, distSq });
        }
        effectCandidates.sort((a, b) => a.distSq - b.distSq);
        const maxEffects = Math.min(48, effectCandidates.length);
        for (let i = 0; i < maxEffects; i++) {
          const candidate = effectCandidates[i]!;
          if (candidate.kind === "plant") {
            this.playPlantEffect(candidate.plant, "update");
          } else {
            this.playInstancedTreeEffect(
              candidate.record.instance,
              candidate.record.groundHeight,
              "update",
              candidate.record
            );
          }
        }
        this.foliageColors = undefined;
        this.barkColors = undefined;
      },
      discard: () => {
        consumed = true;
      }
    };
  }

  private assetBounds(assetId: string): Source["bounds"] {
    const bounds = this.sources[0]?.get(assetId)?.bounds ?? this.metadataSources?.get(assetId)?.bounds;
    if (!bounds) throw new Error(`Missing natural vegetation bounds: ${assetId}`);
    return bounds;
  }

  private buildPlantAssetsFromMetadata(): PlanningPlantAsset[] {
    return [...this.metadataSources.values()].map((source) => {
      const { entry, bounds, kind } = source;
      const plantingHeightM = plantingHeights.get(entry.id);
      return {
        id: entry.id,
        bounds,
        ...(kind ? { kind } : {}),
        height: bounds.max[1] - bounds.min[1],
        ...(kind !== "stone" && plantingHeightM !== undefined
          ? { groundingOffset: planningNaturalPlantGroundingOffset(source, plantingHeightM) }
          : {}),
        radius: Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]) / 2,
        footprintArea: (bounds.max[0] - bounds.min[0]) * (bounds.max[2] - bounds.min[2])
      };
    });
  }

  private collectRequiredGpuAssetIds(
    plan: IslandPlan,
    planner: PlanningNaturalVegetation,
    editablePlants: readonly LandscapePlantInstance[]
  ): { assetIds: Set<string>; needsCompanionRocks: boolean } {
    const assetIds = new Set<string>();
    for (const instance of editablePlants) assetIds.add(instance.assetId);

    const activeFlowerWeights = (plan.flowerRegions ?? [])
      .filter((region) => region.config.densityPerM2 > 0)
      .map((region) =>
        resolveGeneratedFlowerAssetWeights(
          plan.parameters.seed,
          region.ownerId ?? region.id,
          region.config.assetWeights
        )
      );

    let needsCompanionRocks = false;
    const hasTreeAnchors = planner.anchors.some((anchor) => anchor.layerId === "乔木");
    for (const layer of planner.layers) {
      if (layer.density <= 0) continue;
      if (layer.id === "树脚石块") {
        if (hasTreeAnchors) needsCompanionRocks = true;
        continue;
      }
      if (layer.id === "零星野花") {
        if (!activeFlowerWeights.length) continue;
        for (const member of layer.palette) {
          if (activeFlowerWeights.some((weights) => (weights[member.assetId] ?? member.weight) > 0))
            assetIds.add(member.assetId);
        }
        continue;
      }
      for (const member of layer.palette) {
        if (member.weight > 0) assetIds.add(member.assetId);
      }
    }
    return { assetIds, needsCompanionRocks };
  }

  private configureLibraryMaterial(slot: string, asset: { id: string; category: string }, id: string): Material {
    let material = this.materials!.materialForSlot(slot, asset as never, id);
    if (asset.category !== "Trees") {
      material.screenSpaceReflectionOccluder = false;
    }
    const role = plantMaterialRole(slot),
      range = PLANT_GROUND_COVER_VARIATIONS.get(asset.id);
    const groundCover = !!range && (role === "leaf" || role === "shrub");
    let brightness = 1;
    const terrain = this.terrainGrassHost;
    if (terrain && groundCover) {
      let variants = this.groundCoverMaterials.get(material);
      if (!variants) this.groundCoverMaterials.set(material, (variants = new Map()));
      let variant = variants.get(asset.id);
      if (!variant) {
        variant = material.clone();
        variants.set(asset.id, variant);
      }
      material = variant;
      brightness =
        range[0] + (range[1] - range[0]) * vegetationRank(this.plan.parameters.seed, `ground-cover-color:${asset.id}`);
      this.groundCoverBrightness[asset.id] = brightness;
    }
    if (terrain && (role === "grass" || groundCover) && !this.grassMaterials.has(material)) {
      this.grassMaterials.add(material);
      material.shaderData.enableMacro(
        groundCover ? "MATERIAL_VEGETATION_SHARED_GRASS_COLOR" : "MATERIAL_VEGETATION_SHARED_GRASS_APPEARANCE"
      );
      material.shaderData.enableMacro("MATERIAL_GRASS_SHARED_COLOR_FIELD");
      // Cover inherits only colour. Full grass appearance also owns root fusion and blade lighting.
      if (!groundCover)
        for (const macro of [
          "MATERIAL_ENABLE_SECOND_COLOR",
          "MATERIAL_HAS_NORMALTEXTURE",
          "MATERIAL_HAS_SMOOTHNESS_TEXTURE",
          "MATERIAL_ENABLE_TRANSLUCENCY"
        ])
          material.shaderData.disableMacro(macro);
      this.releaseGrassAppearance.push(terrain.registerGrassAppearanceMaterial(material, brightness));
    }
    return material;
  }

  private populateMetadataFromCatalog(liveCatalog: typeof PLANT_SPECIES_CATALOG): boolean {
    const scale = VEGETATION_AUTHORING_REFERENCE_SCALE;
    const baseById = new Map(PLANT_SPECIES.map((item) => [item.id, item]));
    let changed = false;
    const allLiveEntries = [
      ...liveCatalog.assets,
      ...liveCatalog.treeRecipes,
      ...(liveCatalog.shrubRecipes ?? [])
    ] as unknown as readonly (typeof PLANT_SPECIES)[number][];
    const templateExcluded = WORLD_TEMPLATE_ART[this.plan.parameters.worldTemplate?.id ?? ""]?.excludedVegetationIds;
    this.excludedAssetIds = new Set([
      ...allLiveEntries.filter((entry) => entry.vegetation?.seedWorld === false).map((entry) => entry.id),
      ...(templateExcluded ?? [])
    ]);

    for (const entry of allLiveEntries) {
      const baseEntry = baseById.get(entry.id);
      const rawBounds = entry.vegetation?.sourceBoundsM ?? baseEntry?.vegetation?.sourceBoundsM;
      if (!rawBounds) continue;
      const baseScale = baseEntry?.instanceScale ?? [1, 1, 1];
      const liveScale = entry.instanceScale ?? [1, 1, 1];
      const ratio = [
        liveScale[0] / (baseScale[0] || 1),
        liveScale[1] / (baseScale[1] || 1),
        liveScale[2] / (baseScale[2] || 1)
      ] as const;
      const bounds = {
        min: [
          rawBounds.min[0] * scale * ratio[0],
          rawBounds.min[1] * scale * ratio[1],
          rawBounds.min[2] * scale * ratio[2]
        ] as [number, number, number],
        max: [
          rawBounds.max[0] * scale * ratio[0],
          rawBounds.max[1] * scale * ratio[1],
          rawBounds.max[2] * scale * ratio[2]
        ] as [number, number, number]
      };
      const lodCount =
        "lodCount" in entry && typeof entry.lodCount === "number"
          ? entry.lodCount
          : "lodCount" in (baseEntry ?? {}) && typeof (baseEntry as { lodCount?: number }).lodCount === "number"
            ? (baseEntry as { lodCount: number }).lodCount
            : 1;
      const prev = this.metadataSources.get(entry.id);
      const prevEntry = prev?.entry as { geometryLodOffset?: number; geometryLeafRetention?: number } | undefined;
      const liveEntry = entry as { geometryLodOffset?: number; geometryLeafRetention?: number };
      const geometryOverrideChanged =
        (prevEntry?.geometryLodOffset ?? 0) !== (liveEntry.geometryLodOffset ?? 0) ||
        (prevEntry?.geometryLeafRetention ?? 1) !== (liveEntry.geometryLeafRetention ?? 1);
      if (geometryOverrideChanged && this.loadedProceduralIds.has(entry.id)) {
        this.loadedProceduralIds.delete(entry.id);
      }
      if (!prev || boundsDiffer(prev.bounds, bounds) || prev.lodCount !== lodCount || geometryOverrideChanged) {
        this.metadataSources.set(entry.id, { entry, bounds, lodCount });
        changed = true;
      }
    }
    return changed;
  }

  private async ensureGpuAssetsForWorld(
    plan: IslandPlan,
    planner: PlanningNaturalVegetation,
    editablePlants: readonly LandscapePlantInstance[],
    signal?: AbortSignal
  ): Promise<void> {
    signal?.throwIfAborted();
    if (this.disposed) return;

    const waitQueueWithAbort = (promise: Promise<void>): Promise<void> => {
      if (!signal) return promise;
      signal.throwIfAborted();
      return new Promise<void>((resolve, reject) => {
        const reason = () =>
          signal.reason !== undefined
            ? signal.reason
            : typeof DOMException !== "undefined"
              ? new DOMException("Aborted", "AbortError")
              : new Error("Aborted");
        const onAbort = () => reject(reason());
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
          () => {
            signal.removeEventListener("abort", onAbort);
            if (signal.aborted) {
              reject(reason());
              return;
            }
            resolve();
          },
          (err) => {
            signal.removeEventListener("abort", onAbort);
            reject(err);
          }
        );
      });
    };

    const prev = this.gpuAssetEnsureQueue;
    let releaseQueue!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    this.gpuAssetEnsureQueue = prev.then(
      () => gate,
      () => gate
    );
    try {
      await waitQueueWithAbort(prev);
    } catch (error) {
      releaseQueue();
      throw error;
    }
    try {
      signal?.throwIfAborted();
      if (this.disposed) return;
      await this._ensureGpuAssetsForWorldLocked(plan, planner, editablePlants, signal);
    } finally {
      releaseQueue();
    }
  }

  private async _ensureGpuAssetsForWorldLocked(
    plan: IslandPlan,
    planner: PlanningNaturalVegetation,
    editablePlants: readonly LandscapePlantInstance[],
    signal?: AbortSignal
  ): Promise<void> {
    signal?.throwIfAborted();
    if (this.disposed) return;
    const { assetIds, needsCompanionRocks } = this.collectRequiredGpuAssetIds(plan, planner, editablePlants);
    const indexUrl = plantSpeciesResourceUrl("plant-species.json", this.owner.engine);
    let metadataChanged = false;

    const pendingProcedural = new Set(
      [...assetIds].filter(
        (id) =>
          !this.loadedProceduralIds.has(id) &&
          !PLANT_SPECIES_CATALOG.treeRecipes.some((entry) => entry.id === id) &&
          !PLANT_SPECIES_CATALOG.shrubRecipes.some((entry) => entry.id === id)
      )
    );
    const sharedFrameBudget = createSeedWorldFrameBudget(4.5);
    const proceduralTask = (async () => {
      if (pendingProcedural.size === 0) return;
      if (!this.materials) {
        const createdMaterials = await loadProceduralPlantMaterialBindings(
          this.owner.engine,
          this.library,
          plantSpeciesResourceUrl(PLANT_SPECIES_CATALOG.materialFile, this.owner.engine),
          pendingProcedural
        );
        if (this.disposed || signal?.aborted) {
          createdMaterials.destroy?.();
          signal?.throwIfAborted();
          return;
        }
        this.materials = createdMaterials;
      } else {
        await this.materials.ensureAssets(pendingProcedural);
        if (this.disposed || signal?.aborted) {
          signal?.throwIfAborted();
          return;
        }
      }

      const templateGeomOverrides = WORLD_TEMPLATE_ART[plan.parameters.worldTemplate?.id ?? ""]?.plantGeometryOverrides;
      const entryOverrides = new Map<string, { geometryLodOffset?: number; geometryLeafRetention?: number }>();
      for (const id of pendingProcedural) {
        const metaEntry = this.metadataSources.get(id)?.entry as
          | { geometryLodOffset?: number; geometryLeafRetention?: number }
          | undefined;
        const tmplOverride = templateGeomOverrides?.[id];
        const lodOffset = tmplOverride?.geometryLodOffset ?? metaEntry?.geometryLodOffset;
        const leafRetention = tmplOverride?.geometryLeafRetention ?? metaEntry?.geometryLeafRetention;
        if (lodOffset || (leafRetention !== undefined && leafRetention < 1)) {
          entryOverrides.set(id, {
            ...(lodOffset !== undefined ? { geometryLodOffset: lodOffset } : {}),
            ...(leafRetention !== undefined ? { geometryLeafRetention: leafRetention } : {})
          });
        }
      }

      const sourceLods = [0, 2, 3] as const;
      const sharedLoadCache = createProceduralPlantLoadCache();
      const settledLevels = await Promise.allSettled(
        sourceLods.map(async (lod, level) => {
          const prevLod = level > 0 ? sourceLods[level - 1] : -1;
          const distinctIds = new Set(
            [...pendingProcedural].filter((id) => {
              const lodCount = this.metadataSources.get(id)?.lodCount ?? 1;
              const offset = entryOverrides.get(id)?.geometryLodOffset ?? 0;
              return level === 0 || Math.min(lod + offset, lodCount - 1) !== Math.min(prevLod + offset, lodCount - 1);
            })
          );
          if (distinctIds.size === 0) return undefined;
          const plants = await ProceduralPlantLibraryRuntime.load({
            owner: this.resourceRoot,
            camera: this.camera,
            indexUrl,
            materialForSlot: (slot, asset, id) => this.configureLibraryMaterial(slot, asset, id),
            colorForSlot: this.materials!.colorForSlot,
            normalMapped: true,
            populationOnly: true,
            assetIds: distinctIds,
            lod,
            ...(entryOverrides.size > 0 ? { entryOverrides } : {}),
            sharedCache: sharedLoadCache,
            signal,
            frameBudget: sharedFrameBudget
          });
          plants.setShadows(SEED_WORLD_POPULATION_RUNTIME_PROFILE.shadows.castShadows);
          return plants;
        })
      );
      const firstRejectedLevel = settledLevels.find((res): res is PromiseRejectedResult => res.status === "rejected");
      if (firstRejectedLevel || signal?.aborted || this.disposed) {
        for (const res of settledLevels) {
          if (res.status === "fulfilled") {
            res.value?.destroy();
          }
        }
        if (firstRejectedLevel) throw firstRejectedLevel.reason;
        signal?.throwIfAborted();
        return;
      }

      let proceduralMetaChanged = false;
      for (let level = 0; level < sourceLods.length; level++) {
        const res = settledLevels[level]!;
        const plants = res.status === "fulfilled" ? res.value : undefined;
        if (plants) {
          this.libraries.push(plants);
          for (const source of plants.getPlacementSources(true)) {
            this.sources[level].set(source.entry.id, source);
            if (level === 0) {
              const prevMeta = this.metadataSources.get(source.entry.id);
              if (!prevMeta || boundsDiffer(prevMeta.bounds, source.bounds)) {
                this.metadataSources.set(source.entry.id, {
                  entry: source.entry,
                  bounds: source.bounds,
                  lodCount: prevMeta?.lodCount ?? 1
                });
                proceduralMetaChanged = true;
              }
            }
          }
        }
        if (level > 0) {
          for (const id of pendingProcedural) {
            if (!this.sources[level].has(id)) {
              const fallback = this.sources[level - 1].get(id);
              if (fallback) this.sources[level].set(id, fallback);
            }
          }
        }
      }
      for (const id of pendingProcedural) this.loadedProceduralIds.add(id);
      if (proceduralMetaChanged) {
        this.plantAssets = this.buildPlantAssetsFromMetadata();
      }
    })();

    const catalogTask = (async () => {
      if (!this.catalogSources) {
        const createdCatalog = await PlantSpeciesSources.load(this.resourceRoot, [0, 2, 3], assetIds, {
          signal,
          frameBudget: sharedFrameBudget
        });
        if (this.disposed || signal?.aborted) {
          createdCatalog.destroy();
          signal?.throwIfAborted();
          return;
        }
        this.catalogSources = createdCatalog;
      } else {
        await this.catalogSources.ensureAssets(assetIds, {
          signal,
          frameBudget: sharedFrameBudget
        });
      }
    })();

    const effectiveSignal = signal ?? this.rockSignal ?? new AbortController().signal;
    const companionRockTask = (async () => {
      if (needsCompanionRocks && !this.rockSources && this.rockSettings) {
        const createdRocks = await createCompanionRockSources(
          this.resourceRoot,
          this.library.stonePlacements,
          plan,
          this.rockSettings,
          effectiveSignal
        );
        if (this.disposed || signal?.aborted) {
          createdRocks?.dispose();
          signal?.throwIfAborted();
          return;
        }
        this.rockSources = createdRocks;
      }
    })();

    const taskResults = await Promise.allSettled([proceduralTask, catalogTask, companionRockTask]);
    const firstTaskFailure = taskResults.find((res): res is PromiseRejectedResult => res.status === "rejected");
    if (firstTaskFailure) throw firstTaskFailure.reason;
    signal?.throwIfAborted();
    if (this.disposed || !this.catalogSources) return;

    for (let level = 0; level < 3; level++) {
      for (const [id, source] of this.catalogSources.levels[level]) {
        this.sources[level].set(id, source);
        if (level === 0) {
          const prevMeta = this.metadataSources.get(id);
          if (!prevMeta || boundsDiffer(prevMeta.bounds, source.bounds)) {
            this.metadataSources.set(id, { entry: source.entry, bounds: source.bounds });
            metadataChanged = true;
          }
        }
      }
    }
    if (metadataChanged) {
      this.plantAssets = this.buildPlantAssetsFromMetadata();
    }

    const stoneSources = this.rockSources?.sources;
    if (stoneSources) {
      for (let level = 0; level < 3; level++) {
        for (const [id, source] of stoneSources) this.sources[level].set(id, source);
      }
    }
  }

  static async create(
    owner: Entity,
    treeParent: Entity,
    detailParent: Entity,
    camera: Camera,
    library: AssetAssemblySourceLibrary,
    plan: IslandPlan,
    height: PlanningHeightmap,
    fields: SeedWorldFields,
    population: SeedWorldPopulationPreview,
    rocks: {
      settings: RockFormationSettings;
      signal: AbortSignal;
      formations?: readonly RockFormationMesh[];
      supportPlan?: IslandPlan;
    },
    materialParameters: PlantMaterialParameters = {},
    terrain?: Pick<SeedWorldTerrainRuntime, "registerGrassAppearanceMaterial">,
    presentation?: { view: LandscapeView; focus: LandscapeFocus },
    groundingFields: SeedWorldFields = fields,
    createOptions?: { deferInitialDrain?: boolean; initialDrainPosition?: { x: number; z: number } }
  ) {
    const runtime = new PlanningNaturalVegetationRuntime(
      owner,
      treeParent,
      detailParent,
      camera,
      library,
      plan,
      groundingFields,
      validatePlantMaterialParameters(materialParameters),
      presentation
    );
    runtime.terrainGrassHost = terrain;
    runtime.rockSettings = rocks.settings;
    runtime.rockSignal = rocks.signal;
    runtime.rockGround = rockFormationGround(rocks.supportPlan ?? plan, rocks.formations ?? []);
    runtime.sources = [new Map(), new Map(), new Map()];
    try {
      const indexUrl = plantSpeciesResourceUrl("plant-species.json", owner.engine);
      const liveCatalog = await loadPlantJSON<typeof PLANT_SPECIES_CATALOG>(owner.engine, indexUrl);
      runtime.populateMetadataFromCatalog(liveCatalog);

      if (rockVariantPools(plan) && library.stonePlacements.length > 0) {
        for (const placement of library.stonePlacements) {
          runtime.metadataSources.set(placement.id, {
            entry: { id: placement.id, category: "Rocks" },
            bounds: placement.bounds,
            kind: "stone",
            variantStone: true
          });
        }
      }

      const initialAssets = runtime.buildPlantAssetsFromMetadata();
      runtime.plantAssets = initialAssets;
      runtime.population = population;
      runtime.height = height;
      runtime.planner = new PlanningNaturalVegetation(
        plan,
        height,
        fields,
        population,
        initialAssets,
        presentation,
        runtime.excludedAssetIds
      );
      let editablePlants = planningEditablePlants(
        plan,
        height,
        initialAssets,
        population,
        runtime.excludedAssetIds,
        runtime.planner.trees
      );
      await runtime.ensureGpuAssetsForWorld(plan, runtime.planner, editablePlants, rocks.signal);
      if (runtime.plantAssets !== initialAssets) {
        runtime.planner = new PlanningNaturalVegetation(
          plan,
          height,
          fields,
          population,
          runtime.plantAssets,
          presentation,
          runtime.excludedAssetIds,
          runtime.planner
        );
        editablePlants = planningEditablePlants(
          plan,
          height,
          runtime.plantAssets,
          population,
          runtime.excludedAssetIds,
          runtime.planner.trees
        );
      }

      // Pending placement candidates are not validated trees and need no entities.
      // Existing transaction staging creates newly revealed instances on demand.
      for (const instance of editablePlants) {
        const isTree = instance.layerId === "乔木";
        const instanced = runtime.createInstancedPlantRecord(instance, isTree);
        if (instanced) {
          runtime.treeRecords.push(instanced);
          runtime.treeRecordPool.set(instance.id, instanced);
        } else {
          const plant = runtime.plant(runtime.treeRoot, instance, isTree);
          runtime.trees.push(plant);
          runtime.treePool.set(instance.id, plant);
        }
      }
      if (runtime.treeRecords.length > 0) {
        runtime.instancedTrees.setCell("trees", runtime.treeRecords);
      }
      // Initial nearby cells are ready before publication; later cells retain the same deterministic identities.
      // During initial startup before the spawn camera pose is applied, callers can supply the spawn position
      // directly (overlapping with parallel worker loads) or defer draining to preparePresentation().
      if (!createOptions?.deferInitialDrain) {
        runtime.initialDrainPosition = createOptions?.initialDrainPosition;
        runtime.blockingPresentationDrain = true;
        try {
          runtime.update(0);
          while (runtime.detailTask && !runtime.error) {
            await runtime.detailTask;
            runtime.update(0);
          }
        } finally {
          runtime.blockingPresentationDrain = false;
          runtime.initialDrainPosition = undefined;
        }
      }
      if (runtime.error) throw new Error(runtime.error);
      return runtime;
    } catch (error) {
      runtime.dispose();
      throw error;
    }
  }
  setRockColorBlend(color: RockColorBlend): void {
    this.rockSources?.setColorBlend(color);
  }

  /** Project a reveal or explicit instance edit onto resident trees.
   * Retained objects keep their renderers; hidden objects can be revealed again without allocation.
   * Associated understory is regenerated only in cells touched by changed anchors.
   */
  async prepareTrees(
    plan: IslandPlan,
    signal?: AbortSignal
  ): Promise<{
    commit(): void;
    discard(): void;
    metrics: { created: number; retained: number; hidden: number; transformed: number };
  }> {
    if (this.disposed) throw new Error("Native vegetation is disposed");
    signal?.throwIfAborted();
    const liveCatalog = await loadPlantJSON<typeof PLANT_SPECIES_CATALOG>(
      this.owner.engine,
      plantSpeciesResourceUrl("plant-species.json", this.owner.engine)
    );
    signal?.throwIfAborted();
    if (this.populateMetadataFromCatalog(liveCatalog)) {
      this.plantAssets = this.buildPlantAssetsFromMetadata();
    }
    const frameBudget = createSeedWorldFrameBudget(4.5);
    let effectivePopulation = this.population;
    if (!sameWoodyAreaAuthoring(this.plan.authoredResources, plan.authoredResources)) {
      if (!cachedPlanningHeightmap(plan)) {
        adoptPlanningHeightmap(plan, this.height);
      }
      effectivePopulation = {
        ...this.population,
        treeInstances: compilePlanningAuthoredTreeInstances(plan)
      };
      await frameBudget.yieldIfNeeded(signal);
    }
    let nextPlanner = new PlanningNaturalVegetation(
      plan,
      this.height,
      this.groundingFields,
      effectivePopulation,
      this.plantAssets,
      this.presentation,
      this.excludedAssetIds,
      this.planner
    );
    let instances = planningEditablePlants(
      plan,
      this.height,
      this.plantAssets,
      effectivePopulation,
      this.excludedAssetIds,
      nextPlanner.trees
    );
    await frameBudget.yieldIfNeeded(signal);
    const prevAssets = this.plantAssets;
    await this.ensureGpuAssetsForWorld(plan, nextPlanner, instances, signal);
    signal?.throwIfAborted();
    if (this.plantAssets !== prevAssets) {
      nextPlanner = new PlanningNaturalVegetation(
        plan,
        this.height,
        this.groundingFields,
        effectivePopulation,
        this.plantAssets,
        this.presentation,
        this.excludedAssetIds,
        nextPlanner
      );
      instances = planningEditablePlants(
        plan,
        this.height,
        this.plantAssets,
        effectivePopulation,
        this.excludedAssetIds,
        nextPlanner.trees
      );
      await frameBudget.yieldIfNeeded(signal);
    }
    let stagedRoot: Entity | undefined;
    const stage = () => {
      if (!stagedRoot) {
        stagedRoot = this.treeRoot.createChild("Prepared tree edit");
        stagedRoot.isActive = false;
      }
      return stagedRoot;
    };
    const created: Plant[] = [];
    nextPlanner.setGroundExclusions([...this.groundExclusions.values()].flat());
    // Coverage belongs to the edit. The resident set can change between preparation and commit.
    const affectedCells = new Set<string>();
    const cellSize = SEED_WORLD_POPULATION_RUNTIME_PROFILE.cellMetres;
    const markCells = (minX: number, minZ: number, maxX: number, maxZ: number) => {
      // Include both cells when a bound touches a cell edge.
      const firstX = Math.max(0, Math.ceil(minX / cellSize) - 1);
      const firstZ = Math.max(0, Math.ceil(minZ / cellSize) - 1);
      const lastX = Math.min(Math.ceil(plan.parameters.width / cellSize) - 1, Math.floor(maxX / cellSize));
      const lastZ = Math.min(Math.ceil(plan.parameters.depth / cellSize) - 1, Math.floor(maxZ / cellSize));
      for (let z = firstZ; z <= lastZ; z++) {
        for (let x = firstX; x <= lastX; x++) affectedCells.add(`${x}/${z}`);
      }
    };
    const oldAnchors = new Map(this.planner.anchors.map((anchor) => [anchor.id, anchor]));
    const newAnchors = new Map(nextPlanner.anchors.map((anchor) => [anchor.id, anchor]));
    for (const id of new Set([...oldAnchors.keys(), ...newAnchors.keys()])) {
      const before = oldAnchors.get(id),
        after = newAnchors.get(id);
      if (sameCompanionAnchor(before, after)) continue;
      for (const anchor of [before, after]) {
        if (!anchor) continue;
        const reach = companionAnchorReach(anchor.radius, NATURAL_VEGETATION_COMPANION_PATCHES);
        const [x, , z] = anchor.position;
        markCells(x - reach, z - reach, x + reach, z + reach);
      }
    }
    const oldFlowers = new Map((this.plan.flowerRegions ?? []).map((region) => [region.id, region]));
    const newFlowers = new Map((plan.flowerRegions ?? []).map((region) => [region.id, region]));
    for (const id of new Set([...oldFlowers.keys(), ...newFlowers.keys()])) {
      const beforeFlower = oldFlowers.get(id);
      const afterFlower = newFlowers.get(id);
      if (sameFlowerRegion(beforeFlower, afterFlower)) continue;
      for (const region of [beforeFlower, afterFlower]) {
        if (!region || region.outline.length === 0) continue;
        let minX = Infinity,
          maxX = -Infinity,
          minZ = Infinity,
          maxZ = -Infinity;
        for (const pt of region.outline) {
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.z < minZ) minZ = pt.z;
          if (pt.z > maxZ) maxZ = pt.z;
        }
        const margin = 2;
        markCells(minX - margin, minZ - margin, maxX + margin, maxZ + margin);
      }
    }
    const replacements = new Map<string, Cell>();
    const activeInstancedIds = new Set(this.treeRecords.map((rec) => rec.instance.id));
    const updates: {
      plant?: Plant;
      instancedRecord?: InstancedUnderstoryRecord;
      instancedEffect?: "enter" | "update";
      instance: LandscapePlantInstance;
      ground: number;
      transformed: boolean;
      appearance?: { renderer: MeshRenderer; color: Vector4; proceduralLeaf: boolean }[];
    }[] = [];
    let createdInstancedCount = 0;
    try {
      for (let instanceIdx = 0; instanceIdx < instances.length; instanceIdx++) {
        const instance = instances[instanceIdx]!;
        if ((instanceIdx & 31) === 31) {
          await frameBudget.yieldIfNeeded(signal);
        }
        const isTree = instance.layerId === "乔木";
        const retainedInstanced = this.treeRecordPool.get(instance.id);
        const retainedPlant = this.treePool.get(instance.id);
        const canTryInstanced = !retainedPlant && !!this.instancedTrees;
        if (canTryInstanced) {
          const wasShownInstanced = activeInstancedIds.has(instance.id);
          const sameIdentity = retainedInstanced?.instance.assetId === instance.assetId;
          const before = retainedInstanced?.instance;
          const unchangedTransform =
            sameIdentity &&
            before!.yaw === instance.yaw &&
            before!.scale === instance.scale &&
            before!.position[0] === instance.position[0] &&
            before!.position[1] === instance.position[1] &&
            before!.position[2] === instance.position[2] &&
            sameVec3Tuple(before!.scaleAxes, instance.scaleAxes);
          const unchangedAppearance =
            sameIdentity &&
            before!.scopeId === instance.scopeId &&
            samePlantAppearance(before!.appearance, instance.appearance);
          const ground = unchangedTransform
            ? retainedInstanced!.groundHeight
            : this.plantGroundHeight(this.groundingFields, instance, this.sources[0].get(instance.assetId));
          const sameGround = unchangedTransform && Math.abs(retainedInstanced!.groundHeight - ground) <= 1e-6;
          if (sameIdentity && sameGround && unchangedAppearance) {
            updates.push({
              instancedRecord: retainedInstanced!,
              instancedEffect: wasShownInstanced ? undefined : "enter",
              instance,
              transformed: false,
              ground
            });
            continue;
          }
          const built = this.createInstancedPlantRecord(
            instance,
            isTree,
            this.groundingFields,
            this.preparedRockGround ?? this.rockGround,
            ground
          );
          if (built) {
            if (!sameIdentity) createdInstancedCount++;
            updates.push({
              instancedRecord: built,
              instancedEffect: wasShownInstanced ? "update" : "enter",
              instance,
              transformed: !sameGround,
              ground
            });
            continue;
          }
        }
        const plant =
          retainedPlant?.instance.assetId === instance.assetId ? retainedPlant : this.plant(stage(), instance, isTree);
        if (plant !== retainedPlant) created.push(plant);
        const before = plant.instance;
        let transformed =
          plant !== retainedPlant ||
          before.yaw !== instance.yaw ||
          before.scale !== instance.scale ||
          before.position[0] !== instance.position[0] ||
          before.position[1] !== instance.position[1] ||
          before.position[2] !== instance.position[2] ||
          !sameVec3Tuple(before.scaleAxes, instance.scaleAxes);
        const ground =
          transformed || !plant.root.isActive
            ? this.plantGroundHeight(this.groundingFields, instance, this.sources[0].get(instance.assetId))
            : plant.groundHeight;
        transformed ||= plant.root.transform.position.y !== ground;
        // Regional colour follows the edited location through the same native
        // bindings as initial publication. Stage uniforms; retain every renderer.
        const appearance =
          !samePlantAppearance(before.appearance, instance.appearance) ||
          (this.localColors?.records.length &&
            (before.scopeId !== instance.scopeId ||
              before.position[0] !== instance.position[0] ||
              before.position[2] !== instance.position[2]))
            ? plant.appearanceBindings.map(({ renderer, source: binding }) => ({
                renderer,
                color: this.plantColor(instance, binding),
                proceduralLeaf: !!binding.renderer.shaderData.getVector4("renderer_ProceduralTreeLeafColor")
              }))
            : undefined;
        updates.push({ plant, instance, transformed, ground, appearance });
        if (plant !== retainedPlant) {
          await frameBudget.yieldIfNeeded(signal);
        }
      }
      for (const key of affectedCells) {
        if (!this.cells.has(key)) continue;
        const [x, z] = key.split("/").map(Number);
        signal?.throwIfAborted();
        const cell = await this.compileAndBuildCellStaged(
          nextPlanner,
          x,
          z,
          stage(),
          key,
          frameBudget,
          signal,
          this.groundingFields,
          this.preparedRockGround ?? this.rockGround,
          plan
        );
        replacements.set(key, cell);
      }
      signal?.throwIfAborted();
      const stagedInstancedRecords: InstancedUnderstoryRecord[] = [];
      const effectPreviewInstances: Array<{ instance: LandscapePlantInstance; isTree: boolean }> = [];
      for (const u of updates) {
        if (u.instancedRecord && u.instancedEffect) {
          stagedInstancedRecords.push(u.instancedRecord);
          effectPreviewInstances.push({ instance: u.instance, isTree: u.instance.layerId === "乔木" });
        }
      }
      for (const cell of replacements.values()) {
        if (cell.instancedRecords) {
          for (const rec of cell.instancedRecords) stagedInstancedRecords.push(rec);
        }
      }
      const createdRoots = [
        ...created.map((p) => p.root),
        ...[...replacements.values()].flatMap((cell) => cell.plants.map((p) => p.root))
      ];
      await this.prewarmPendingVegetationVariants(createdRoots, stagedInstancedRecords, effectPreviewInstances, signal);
      signal?.throwIfAborted();
    } catch (error) {
      if (stagedRoot) destroyTree(stagedRoot);
      throw error;
    }
    const activeIds = new Set(instances.map((instance) => instance.id));
    const hidden = this.trees.filter((plant) => !activeIds.has(plant.instance.id));
    const hiddenInstanced = this.treeRecords.filter((rec) => !activeIds.has(rec.instance.id));
    const totalCreated = created.length + createdInstancedCount;
    let consumed = false;
    return {
      metrics: {
        created: totalCreated,
        retained: instances.length - totalCreated,
        hidden: hidden.length + hiddenInstanced.length,
        transformed: updates.filter((update) => update.transformed).length
      },
      commit: () => {
        if (consumed || this.disposed) throw new Error("Stale native tree edit");
        signal?.throwIfAborted();
        for (const plant of hidden) {
          if (plant.root.isActive && !plant.root.destroyed && !plant.root.pendingDestroy) {
            this.exitingPlants.add(plant);
            this.playPlantEffect(plant, "exit", () => {
              this.exitingPlants.delete(plant);
              if (!plant.root.destroyed && !plant.root.pendingDestroy) plant.root.isActive = false;
            });
          } else {
            this.abortPlantEffect(plant);
            this.exitingPlants.delete(plant);
            plant.root.isActive = false;
          }
        }
        const camPos = this.camera?.entity?.transform?.worldPosition;
        const camX = camPos?.x ?? 0;
        const camZ = camPos?.z ?? 0;
        const instancedEffectCandidates: Array<{
          instance: LandscapePlantInstance;
          ground: number;
          kind: "enter" | "exit" | "update";
          record?: InstancedUnderstoryRecord;
          distSq: number;
        }> = [];
        for (const rec of hiddenInstanced) {
          this.abortInstancedTreeEffect(rec.instance.id, false);
          if (!this.groundExcluded(rec.instance)) {
            const dx = rec.instance.position[0] - camX;
            const dz = rec.instance.position[2] - camZ;
            instancedEffectCandidates.push({
              instance: rec.instance,
              ground: rec.groundHeight,
              kind: "exit",
              distSq: dx * dx + dz * dz
            });
          }
        }
        this.trees.length = 0;
        this.treeRecords.length = 0;
        for (const { plant, instancedRecord, instancedEffect, instance, ground, transformed, appearance } of updates) {
          if (instancedRecord) {
            const oldPlant = this.treePool.get(instance.id);
            if (oldPlant) {
              this.abortPlantEffect(oldPlant);
              this.exitingPlants.delete(oldPlant);
              this.destroyPlant(oldPlant);
              this.treePool.delete(instance.id);
            }
            if (instancedEffect) {
              this.abortInstancedTreeEffect(instance.id, false);
            }
            instancedRecord.excluded = this.groundExcluded(instance) || !!this.instancedTreeEffects?.has(instance.id);
            this.treeRecordPool.set(instance.id, instancedRecord);
            this.treeRecords.push(instancedRecord);
            if (instancedEffect) {
              const dx = instance.position[0] - camX;
              const dz = instance.position[2] - camZ;
              instancedEffectCandidates.push({
                instance,
                ground,
                kind: instancedEffect,
                record: instancedRecord,
                distSq: dx * dx + dz * dz
              });
            }
            continue;
          }
          if (!plant) continue;
          this.abortInstancedTreeEffect(instance.id, false);
          this.treeRecordPool.delete(instance.id);
          const old = this.treePool.get(instance.id);
          if (old && old !== plant) {
            this.abortPlantEffect(old);
            this.exitingPlants.delete(old);
            this.destroyPlant(old);
          }
          const wasShown = plant === old && plant.root.isActive && !this.exitingPlants.has(plant);
          const isNewOrRevealed = !wasShown;
          const isUpdated = wasShown && (transformed || appearance !== undefined);
          if (stagedRoot && plant.root.parent === stagedRoot) this.treeRoot.addChild(plant.root);
          for (const update of appearance ?? [])
            applyPlantRendererColor(update.renderer, update.color, update.proceduralLeaf);
          plant.instance = instance;
          plant.groundHeight = ground;
          if (transformed) {
            plant.root.transform.setPosition(instance.position[0], ground, instance.position[2]);
            plant.root.transform.setRotation(0, instance.yaw, 0);
            plant.root.transform.setScale(
              ...(instance.scaleAxes ?? ([instance.scale, instance.scale, instance.scale] as const))
            );
            if (plant.grassRootPositions.length) {
              const bounds = this.assetBounds(instance.assetId);
              const height = (bounds.max[1] - bounds.min[1]) * (instance.scaleAxes?.[1] ?? instance.scale);
              for (const root of plant.grassRootPositions)
                root.set(instance.position[0], ground, instance.position[2], height);
            }
          }
          if (transformed || !plant.root.isActive) plant.lod.setAuthoringVisible(!this.groundExcluded(instance));
          this.exitingPlants.delete(plant);
          plant.root.isActive = true;
          this.treePool.set(instance.id, plant);
          if (isNewOrRevealed) this.playPlantEffect(plant, "enter");
          else if (isUpdated) this.playPlantEffect(plant, "update");
          this.trees.push(plant);
        }
        this.instancedTrees?.setCell("trees", this.treeRecords);
        if (instancedEffectCandidates.length > 0) {
          if (instancedEffectCandidates.length > 1) {
            instancedEffectCandidates.sort((a, b) => a.distSq - b.distSq);
          }
          const maxInstancedEffects = Math.min(48, instancedEffectCandidates.length);
          for (let i = 0; i < maxInstancedEffects; i++) {
            const candidate = instancedEffectCandidates[i]!;
            this.playInstancedTreeEffect(candidate.instance, candidate.ground, candidate.kind, candidate.record);
          }
        }
        this.plan = plan;
        this.population = effectivePopulation;
        this.planner = nextPlanner;
        this.lodMembershipDirty = true;
        this.streamX = NaN;
        // A late cell was built by the previous planner. Let normal streaming refill it.
        for (const key of affectedCells) {
          if (replacements.has(key)) continue;
          const late = this.cells.get(key);
          if (late) this.evictDetailCell(key, late);
        }
        for (const [key, cell] of replacements) {
          const previous = this.cells.get(key);
          this.detailRoot.addChild(cell.root);
          this.publishDetailCell(key, cell);
          if (previous) this.destroyDetailCell(previous);
        }
        this.treeRegions = undefined;
        this.foliageColors = undefined;
        this.barkColors = undefined;
        consumed = true;
        if (stagedRoot) destroyTree(stagedRoot);
      },
      discard: () => {
        if (!consumed) {
          consumed = true;
          if (stagedRoot) destroyTree(stagedRoot);
        }
      }
    };
  }
  setLocalColors(colors: VegetationColors): void {
    const previousColors = this.localColors;
    if (previousColors === colors || (!previousColors?.records.length && !colors.records.length)) return;
    const changed = colors.changedSamples(previousColors);
    const affected = (instance: LandscapePlantInstance) => {
      const sample = this.colorSample(instance);
      return !!sample && changed(sample);
    };
    const touchesUnderstory = (record: (typeof colors.records)[number]) => {
      const t = record.properties.target;
      if (t.kind === "area") return t.targetKinds.some((k) => k === "shrub" || k === "flower");
      return t.assetKind !== "tree" && t.assetKind !== "forest";
    };
    const understoryMayChange =
      colors.records.some(touchesUnderstory) || (previousColors?.records.some(touchesUnderstory) ?? false);
    this.localColors = colors;
    const refresh = (plant: Plant) => {
      if (!affected(plant.instance)) return;
      for (const { renderer, source } of plant.appearanceBindings) {
        const color = this.plantColor(plant.instance, source);
        const old = renderer.shaderData.getVector4("renderer_AssetAssemblyColor");
        if (old?.w !== color.w)
          applyPlantRendererColor(
            renderer,
            color,
            !!source.renderer.shaderData.getVector4("renderer_ProceduralTreeLeafColor")
          );
      }
    };
    for (const plant of this.treePool.values()) refresh(plant);
    if (understoryMayChange) {
      for (const cell of this.cells.values()) for (const plant of cell.plants) refresh(plant);
    }
    for (const { plant } of this.instancedTreeEffects.values()) refresh(plant);
    // Retired woody records may be restored by undo after an edit to their pigment.
    const activeRecords = new Set(this.treeRecords);
    for (const [id, record] of this.treeRecordPool) {
      if (!activeRecords.has(record) && affected(record.instance)) this.treeRecordPool.delete(id);
    }
    const resolve = (instance: LandscapePlantInstance, materialId: string) => this.pigmentCode(instance, materialId);
    this.instancedTrees.refreshLocalColors(affected, resolve);
    if (understoryMayChange) {
      this.instancedUnderstory.refreshLocalColors(affected, resolve);
    }
  }

  private colorSample(instance: LandscapePlantInstance): VegetationColorSample | undefined {
    const kind =
      instance.layerId === "乔木"
        ? "tree"
        : instance.layerId === "小灌木"
          ? "shrub"
          : instance.layerId === "零星野花"
            ? "flower"
            : undefined;
    if (!kind) return;
    const regionId = instance.scopeId;
    const ownerId =
      kind === "flower" ? this.plan.flowerRegions?.find((region) => region.id === regionId)?.ownerId : regionId;
    return { id: instance.id, assetId: instance.assetId, position: instance.position, kind, regionId, ownerId };
  }

  private pigmentCode(instance: LandscapePlantInstance, materialId: string): number | undefined {
    if (!this.localColors?.records.length) return;
    const sample = this.colorSample(instance);
    const slot = PLANT_SPECIES_MATERIALS[instance.assetId]?.[materialId];
    if (!sample || !slot) return;
    const part = nativeMaterialPart(slot);
    if (part === "petals" || (sample.kind !== "flower" && (part === "leaves" || part === "foliage"))) {
      return this.localColors.shaderCode(sample, "foliageColorRgb");
    }
    if (part === "bark" && sample.kind !== "flower") return this.localColors.shaderCode(sample, "barkColorRgb");
  }

  private plantColor(instance: LandscapePlantInstance, binding: Source["rendererBindings"][number]): Vector4 {
    const source = binding.renderer.shaderData.getVector4("renderer_AssetAssemblyColor");
    const code = this.pigmentCode(instance, binding.materialId) ?? source.w;
    const preview = this.previewColors.get(JSON.stringify([instance.assetId, binding.materialId]));
    if (preview)
      return new Vector4(
        ...(preview.map((value, axis) => value * (binding.authoredColorScale?.[axis] ?? 1)) as [
          number,
          number,
          number
        ]),
        code
      );
    const art = WORLD_TEMPLATE_ART[this.plan.parameters.worldTemplate?.id ?? ""];
    const isTree = instance.layerId === "乔木";
    const palette = isTree ? art?.treeColorPalette : art?.understoryColorPalette;
    const role = PLANT_SPECIES_MATERIALS[instance.assetId]?.[binding.materialId]?.role;
    let baseColor: [number, number, number] = [source.x, source.y, source.z];
    let appearance = instance.appearance;
    if (palette?.length && (role === "leaf" || role === "shrub")) {
      let h = 2166136261 ^ (this.plan.parameters.seed | 0);
      for (let i = 0; i < instance.id.length; i++) {
        h ^= instance.id.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      const u = h >>> 0;
      const swatch = palette[u % palette.length]!;
      const brightness = 0.88 + (((u >>> 8) % 97) / 96) * 0.26;
      const scale = binding.authoredColorScale;
      baseColor = [
        swatch[0] * brightness * (scale?.[0] ?? 1),
        swatch[1] * brightness * (scale?.[1] ?? 1),
        swatch[2] * brightness * (scale?.[2] ?? 1)
      ];
      // The template swatch supplies its own per-instance variation.
      appearance = undefined;
    }
    return new Vector4(
      ...resolvePlantMaterialColor(
        this.materialParameters,
        instance.assetId,
        binding.materialId,
        baseColor,
        appearance,
        binding.authoredColorScale
      ),
      code
    );
  }
  private sourceForPlant(instance: LandscapePlantInstance, level: number): Source {
    return this.rockSources?.forInstance(instance, level) ?? this.sources[level].get(instance.assetId)!;
  }
  private plant(
    owner: Entity,
    instance: LandscapePlantInstance,
    tree: boolean,
    fields = this.groundingFields,
    rockSupport = this.preparedRockGround ?? this.rockGround,
    precomputedGround?: number
  ): Plant {
    const root = owner.createChild(instance.id),
      source = this.sourceForPlant(instance, 0);
    const profile = SEED_WORLD_POPULATION_RUNTIME_PROFILE;
    const shadows = tree
      ? profile.tree.shadows
      : source.entry.category === "Trees"
        ? profile.shrub.shadows
        : profile.shadows;
    const ground = precomputedGround ?? this.plantGroundHeight(fields, instance, source, rockSupport);
    const groundHeight = this.preparedGroundingFields
      ? this.plantGroundHeight(this.preparedGroundingFields, instance, source)
      : ground;
    const grassRootPositions: Vector4[] = [];
    const foliageRenderers: MeshRenderer[] = [];
    const barkRenderers: MeshRenderer[] = [];
    const appearanceBindings: Plant["appearanceBindings"][number][] = [];
    root.transform.setPosition(instance.position[0], ground, instance.position[2]);
    root.transform.setRotation(0, instance.yaw, 0);
    const uniformScale = [instance.scale, instance.scale, instance.scale] as const;
    root.transform.setScale(...(source.variantStone ? uniformScale : (instance.scaleAxes ?? uniformScale)));
    const b = source.bounds,
      groundingOffset = planningNaturalPlantGroundingOffset(source, plantingHeights.get(instance.assetId));
    const origin = planningNaturalPlantOrigin(source, groundingOffset);
    const thresholds = this.resolvePlantTransitionHeights(instance, source, tree);
    const size = Math.max(...b.max.map((v, axis) => v - b.min[axis]));
    const appliedScale = source.variantStone ? uniformScale : (instance.scaleAxes ?? uniformScale);
    const worldSize = size * Math.max(Math.abs(appliedScale[0]), Math.abs(appliedScale[1]), Math.abs(appliedScale[2]));
    const tanHalfFov = Math.tan(((this.camera?.fieldOfView ?? 45) * Math.PI) / 360);
    const shadowMaxDist = (this.owner?.scene?.shadowDistance ?? 150) + 30;
    const treeLevelWithinShadowDistance = (level: number) => {
      if (level === 0 || this.camera?.isOrthographic) return true;
      const enterThreshold = thresholds[level - 1] ?? 0;
      if (enterThreshold <= 0) return true;
      const enterDistance = worldSize / Math.max(1e-6, 2 * enterThreshold * tanHalfFov);
      return enterDistance <= shadowMaxDist;
    };
    const worldHeight =
      source.variantStone && source.stoneFittedSize
        ? source.stoneFittedSize[1] * Math.abs(instance.scale)
        : (b.max[1] - b.min[1]) * (instance.scaleAxes?.[1] ?? instance.scale);
    const resolveSpecimenCastShadows = (specimen: Source, level: number) =>
      source.kind === "stone"
        ? specimen.rendererBindings.every((binding) => binding.renderer.castShadows) &&
          treeLevelWithinShadowDistance(level) &&
          (worldHeight >= 0.65 || worldSize >= 1.2)
        : tree
          ? shadows.castShadows && treeLevelWithinShadowDistance(level)
          : shadows.castShadows && level === 0;
    const collapsedLevels: { screenRelativeTransitionHeight: number; level: number; specimen: Source }[] = [];
    for (let level = 0; level < thresholds.length; level++) {
      const specimen = this.sourceForPlant(instance, level);
      const prev = collapsedLevels[collapsedLevels.length - 1];
      if (
        prev &&
        prev.specimen === specimen &&
        resolveSpecimenCastShadows(prev.specimen, prev.level) === resolveSpecimenCastShadows(specimen, level)
      ) {
        prev.screenRelativeTransitionHeight = thresholds[level];
      } else {
        collapsedLevels.push({ screenRelativeTransitionHeight: thresholds[level], level, specimen });
      }
    }
    const pickBatches: SeedWorldArrayPickBatch[] = [];
    const pickId = resolvePlanningNaturalPlantPick(instance, tree, source.kind);
    const levelRenderers: MeshRenderer[][] = [];
    const lods = collapsedLevels.map(({ screenRelativeTransitionHeight, level, specimen }) => {
      const currentLevelRenderers: MeshRenderer[] = [];
      levelRenderers.push(currentLevelRenderers);
      const renderers = specimen.rendererBindings.map((binding, index) => {
        const { renderer: original, materialId } = binding;
        const name = `LOD${level}-${index}`,
          child = root.createChild(name),
          renderer = child.addComponent(MeshRenderer);
        currentLevelRenderers.push(renderer);
        const local = new Matrix();
        Matrix.multiply(origin, original.entity.transform.worldMatrix, local);
        child.transform.localMatrix = local;
        renderer.mesh = original.mesh;
        renderer.setMaterials([...original.getMaterials()]);
        original.shaderData.cloneTo(renderer.shaderData);
        const authoredChannels = plantMaterialColorOverrideMask(this.materialParameters, instance.assetId, materialId);
        const previewColor = this.previewColors.has(JSON.stringify([instance.assetId, materialId]));
        for (const [index, channel] of ["R", "G", "B"].entries()) {
          const macro = `RENDERER_PLANT_COLOR_OVERRIDE_${channel}`;
          if (previewColor || authoredChannels[index]) renderer.shaderData.enableMacro(macro);
          else renderer.shaderData.disableMacro(macro);
        }
        if (original.getMaterials().some((material) => material && this.grassMaterials.has(material))) {
          if (
            original
              .getMaterials()
              .some((material) =>
                material?.shaderData
                  .getMacros()
                  .some((macro) => macro.name === "MATERIAL_VEGETATION_SHARED_GRASS_APPEARANCE")
              )
          ) {
            const height = (b.max[1] - b.min[1]) * (instance.scaleAxes?.[1] ?? instance.scale);
            const grassRoot = new Vector4(instance.position[0], ground, instance.position[2], height);
            grassRootPositions.push(grassRoot);
            renderer.shaderData.setVector4("renderer_GrassRootPositionHeight", grassRoot);
          }
          renderer.shaderData.setVector3(
            "renderer_GrassColorOverrideMask",
            new Vector3(...plantMaterialColorOverrideMask(this.materialParameters, instance.assetId, materialId))
          );
        }
        applyPlantRendererColor(
          renderer,
          this.plantColor(instance, binding),
          !!original.shaderData.getVector4("renderer_ProceduralTreeLeafColor")
        );
        appearanceBindings.push({ renderer, source: binding });
        const role = PLANT_SPECIES_MATERIALS[instance.assetId]?.[materialId]?.role;
        if (
          level === 0 &&
          !PLANT_GROUND_COVER_VARIATIONS.has(instance.assetId) &&
          (role === "leaf" || role === "shrub")
        )
          foliageRenderers.push(renderer);
        if (level === 0 && role === "bark") barkRenderers.push(renderer);
        renderer.enableVertexColor = original.enableVertexColor;
        renderer.castShadows =
          source.kind === "stone"
            ? original.castShadows && level === 0 && worldHeight >= 1.5
            : tree
              ? shadows.castShadows && treeLevelWithinShadowDistance(level)
              : shadows.castShadows && level === 0;
        renderer.receiveShadows = source.kind === "stone" ? original.receiveShadows : shadows.receiveShadows;
        const pick = new SeedWorldArrayPickBatch(renderer);
        pick.count = 1;
        pick.id = pickId;
        pick.interactionOccluder = !PLANT_GROUND_COVER_VARIATIONS.has(instance.assetId);
        pickBatches.push(pick);
        const normal = new Matrix();
        Matrix.invert(local, normal);
        Matrix.transpose(normal, normal);
        return {
          entityPath: [root.children.length - 1],
          componentIndex: 0,
          mesh: renderer.mesh as ModelMesh,
          material: renderer.getMaterial()!,
          localMatrix: local,
          localNormalMatrix: normal,
          castShadows: renderer.castShadows,
          receiveShadows: renderer.receiveShadows,
          enableVertexColor: renderer.enableVertexColor,
          detailInstancing: false,
          billboardInstancing: false
        };
      });
      return { screenRelativeTransitionHeight, fadeTransitionWidth: 0, renderers };
    });
    if ((tree || source.kind === "stone") && levelRenderers.length > 1) {
      const lowestRenderers = levelRenderers[levelRenderers.length - 1]!;
      if (lowestRenderers.length > 0) {
        const farShadowProxy = createFarShadowRenderersProxy(lowestRenderers);
        for (const groupRenderers of levelRenderers) {
          for (const renderer of groupRenderers) setFarShadowCascadeProxy(renderer, farShadowProxy);
        }
      }
    }
    const lod = new TerrainLodGroupRendererRuntime(
      root,
      this.camera,
      {
        fadeMode: "CrossFade",
        animateCrossFading: true,
        localReferencePoint: [0, (b.max[1] - b.min[1]) / 2 + groundingOffset, 0],
        size,
        lods
      },
      SEED_WORLD_POPULATION_RUNTIME_PROFILE.tree.crossFadeSeconds,
      source.kind === "stone" ? LOD_SCREEN_HEIGHT_HYSTERESIS_RATIO : 0
    );
    lod.setAuthoringVisible(!this.groundExcluded(instance));
    return {
      root,
      lod,
      instance,
      pickBatches,
      groundHeight,
      grassRootPositions,
      foliageRenderers,
      barkRenderers,
      appearanceBindings
    };
  }

  private resolvePlantTransitionHeights(
    instance: LandscapePlantInstance,
    source: Source,
    tree: boolean
  ): readonly number[] {
    const group = tree ? this.library.treeRecipes[0].lodGroup : this.library.shrub.lodGroup!;
    const base =
      source.transitionHeights ??
      this.catalogSources?.transitionHeights.get(instance.assetId) ??
      (tree
        ? resolveSeedWorldTreeTransitionHeights(group.screenRelativeTransitionHeights)
        : group.screenRelativeTransitionHeights);
    const lodPolicy = WORLD_TEMPLATE_ART[this.plan.parameters.worldTemplate?.id ?? ""]?.vegetationLod;
    const scale = tree
      ? lodPolicy?.treeThresholdScale
      : source.kind === "stone"
        ? undefined
        : lodPolicy?.understoryThresholdScale;
    if (scale === undefined || !Number.isFinite(scale) || scale <= 0 || scale === 1) return base;
    return base.map((threshold) => (threshold > 0 ? threshold * scale : 0));
  }

  private resolvePlantCollapsedLevels(
    instance: LandscapePlantInstance,
    source: Source,
    tree: boolean,
    worldSize: number,
    worldHeight: number
  ): {
    readonly collapsedLevels: CollapsedUnderstoryLevel[];
    readonly thresholds: readonly number[];
    readonly shadows: { readonly castShadows: boolean; readonly receiveShadows: boolean };
  } {
    const profile = SEED_WORLD_POPULATION_RUNTIME_PROFILE;
    const shadows = tree
      ? profile.tree.shadows
      : source.entry.category === "Trees"
        ? profile.shrub.shadows
        : profile.shadows;
    const thresholds = this.resolvePlantTransitionHeights(instance, source, tree);
    const tanHalfFov = Math.tan(((this.camera?.fieldOfView ?? 45) * Math.PI) / 360);
    const shadowMaxDist = (this.owner?.scene?.shadowDistance ?? 150) + 30;
    const treeLevelWithinShadowDistance = (level: number) => {
      if (level === 0 || this.camera?.isOrthographic) return true;
      const enterThreshold = thresholds[level - 1] ?? 0;
      if (enterThreshold <= 0) return true;
      const enterDistance = worldSize / Math.max(1e-6, 2 * enterThreshold * tanHalfFov);
      return enterDistance <= shadowMaxDist;
    };
    const collapsedLevels: CollapsedUnderstoryLevel[] = [];
    for (let level = 0; level < thresholds.length; level++) {
      const specimen = this.sourceForPlant(instance, level);
      const castShadows =
        source.kind === "stone"
          ? specimen.rendererBindings.every((binding) => binding.renderer.castShadows) &&
            treeLevelWithinShadowDistance(level) &&
            (worldHeight >= 0.65 || worldSize >= 1.2)
          : tree
            ? shadows.castShadows && treeLevelWithinShadowDistance(level)
            : shadows.castShadows && level === 0;
      const prev = collapsedLevels[collapsedLevels.length - 1];
      if (prev && prev.specimen === specimen && prev.castShadows === castShadows) {
        collapsedLevels[collapsedLevels.length - 1] = {
          ...prev,
          screenRelativeTransitionHeight: thresholds[level]!
        };
      } else {
        collapsedLevels.push({
          screenRelativeTransitionHeight: thresholds[level]!,
          level,
          specimen,
          castShadows
        });
      }
    }
    return { collapsedLevels, thresholds, shadows };
  }

  private createInstancedPlantRecord(
    instance: LandscapePlantInstance,
    tree: boolean,
    fields = this.groundingFields,
    rockSupport = this.preparedRockGround ?? this.rockGround,
    precomputedGround?: number
  ): InstancedUnderstoryRecord | undefined {
    const pool = tree ? this.instancedTrees : this.instancedUnderstory;
    if (!pool) return undefined;
    const source = this.sourceForPlant(instance, 0);
    if (!source) return undefined;
    const groundHeight = precomputedGround ?? this.plantGroundHeight(fields, instance, source, rockSupport);
    const b = source.bounds;
    const groundingOffset = planningNaturalPlantGroundingOffset(source, plantingHeights.get(instance.assetId));
    const uniformScale = [instance.scale, instance.scale, instance.scale] as const;
    const scaleAxes = source.variantStone ? uniformScale : (instance.scaleAxes ?? uniformScale);
    const maxScale = Math.max(Math.abs(scaleAxes[0]), Math.abs(scaleAxes[1]), Math.abs(scaleAxes[2]));
    const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    const refYOffset = ((b.max[1] - b.min[1]) / 2 + groundingOffset) * scaleAxes[1];
    const worldSize = size * maxScale;
    const worldHeight =
      source.variantStone && source.stoneFittedSize
        ? source.stoneFittedSize[1] * Math.abs(instance.scale)
        : (b.max[1] - b.min[1]) * scaleAxes[1];
    const { collapsedLevels, shadows } = this.resolvePlantCollapsedLevels(
      instance,
      source,
      tree,
      worldSize,
      worldHeight
    );
    if (!canInstanceUnderstoryLevels(source, collapsedLevels)) return undefined;
    const origin = planningNaturalPlantOrigin(source, groundingOffset);
    const receiveShadows =
      source.kind === "stone" ? (source.rendererBindings[0]?.renderer.receiveShadows ?? true) : shadows.receiveShadows;
    return buildInstancedUnderstoryRecord({
      instance,
      groundHeight,
      refYOffset,
      worldSize,
      origin,
      appliedScale: scaleAxes,
      levels: collapsedLevels,
      receiveShadows,
      interactionOccluder: !PLANT_GROUND_COVER_VARIATIONS.has(instance.assetId),
      pickId: resolvePlanningNaturalPlantPick(instance, tree, source.kind),
      excluded: this.groundExcluded(instance),
      resolveColor: (binding) => this.plantColor(instance, binding),
      resolveOverrideMask: (materialId) => {
        const authoredChannels = plantMaterialColorOverrideMask(this.materialParameters, instance.assetId, materialId);
        const previewColor = this.previewColors.has(JSON.stringify([instance.assetId, materialId]));
        return previewColor ? ([1, 1, 1] as const) : authoredChannels;
      },
      isGrassMaterial: (material) => this.grassMaterials.has(material)
    });
  }

  private createCellRecord(
    instance: LandscapePlantInstance,
    fields = this.groundingFields,
    rockSupport = this.preparedRockGround ?? this.rockGround
  ): CellPlantRecord {
    const source = this.sourceForPlant(instance, 0);
    const groundHeight = this.plantGroundHeight(fields, instance, source, rockSupport);
    const b = source.bounds;
    const groundingOffset = planningNaturalPlantGroundingOffset(source, plantingHeights.get(instance.assetId));
    const uniformScale = [instance.scale, instance.scale, instance.scale] as const;
    const scaleAxes = source.variantStone ? uniformScale : (instance.scaleAxes ?? uniformScale);
    const maxScale = Math.max(Math.abs(scaleAxes[0]), Math.abs(scaleAxes[1]), Math.abs(scaleAxes[2]));
    const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    const refYOffset = ((b.max[1] - b.min[1]) / 2 + groundingOffset) * scaleAxes[1];
    const worldSize = size * maxScale;
    const thresholds = this.resolvePlantTransitionHeights(instance, source, false);
    const instanced = this.createInstancedPlantRecord(instance, false, fields, rockSupport, groundHeight);

    return {
      instance,
      groundHeight,
      refYOffset,
      worldSize,
      terminalCutoff: thresholds[thresholds.length - 1] ?? 0,
      instanced
    };
  }

  private isRecordWithinMaterializeRange(
    record: CellPlantRecord,
    camX: number,
    camY: number,
    camZ: number,
    isOrtho: boolean,
    orthoSize: number,
    tanHalfFov: number,
    detailMaxDist: number
  ): boolean {
    if (!this.lodEnabled) return true;
    const dx = record.instance.position[0] - camX;
    const dz = record.instance.position[2] - camZ;
    const horizDistSq = dx * dx + dz * dz;
    const maxHoriz = detailMaxDist + 4;
    if (horizDistSq > maxHoriz * maxHoriz) return false;
    if (record.terminalCutoff <= 0) return true;
    if (isOrtho) return record.worldSize / Math.max(1e-6, 2 * orthoSize) >= record.terminalCutoff * 0.9;
    const dy = record.groundHeight + record.refYOffset - camY;
    const maxLodDist = record.worldSize / Math.max(1e-6, 2 * record.terminalCutoff * tanHalfFov) + 4;
    return horizDistSq + dy * dy <= maxLodDist * maxLodDist;
  }

  /** Active colliding companion stone OBBs grouped by resident detail cell key. */
  getCompanionStoneObstacles(): ReadonlyMap<string, readonly CompanionStoneObstacle[]> {
    const result = new Map<string, readonly CompanionStoneObstacle[]>();
    for (const [key, cell] of this.cells) {
      const active = this.activeStoneObstaclesForCell(cell);
      if (active.length) result.set(key, active);
    }
    return result;
  }

  /** Subscribes to resident companion stone obstacle updates and replays currently loaded cells immediately. */
  onCompanionStoneObstaclesChange(
    listener: (cellKey: string, obstacles: readonly CompanionStoneObstacle[] | undefined) => void
  ): () => void {
    this.stoneObstacleListeners.add(listener);
    for (const [key, cell] of this.cells) {
      const active = this.activeStoneObstaclesForCell(cell);
      if (active.length) listener(key, active);
    }
    return () => {
      this.stoneObstacleListeners.delete(listener);
    };
  }

  private activeStoneObstaclesForCell(cell?: Cell): readonly CompanionStoneObstacle[] {
    if (!cell?.stoneColliders?.length) return [];
    const active: CompanionStoneObstacle[] = [];
    for (const entry of cell.stoneColliders) {
      if (!this.groundExcluded(entry.record.instance)) active.push(entry.obstacle);
    }
    return active;
  }

  private notifyStoneObstacles(cellKey: string, cell?: Cell): void {
    if (!this.publishedStoneObstacleKeys || !this.stoneObstacleListeners) return;
    const active = this.activeStoneObstaclesForCell(cell);
    const hasActive = active.length > 0;
    const hadPublished = this.publishedStoneObstacleKeys.has(cellKey);
    if (!hasActive && !hadPublished) return;
    if (hasActive) this.publishedStoneObstacleKeys.add(cellKey);
    else this.publishedStoneObstacleKeys.delete(cellKey);
    if (!this.stoneObstacleListeners.size) return;
    const payload = hasActive ? active : undefined;
    for (const listener of this.stoneObstacleListeners) listener(cellKey, payload);
  }

  private attachCompanionStoneColliders(
    root: Entity,
    records: readonly CellPlantRecord[],
    plan: IslandPlan = this.plan
  ): CompanionStoneColliderEntry[] {
    const policy: RockCollisionPolicy = templateRockCollisionPolicy(plan.parameters?.worldTemplate?.id);
    const physicsReady = Boolean(
      (root.engine as unknown as { _physicsInitialized?: boolean } | undefined)?._physicsInitialized
    );
    const entries: CompanionStoneColliderEntry[] = [];
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      const source = this.sourceForPlant(record.instance, 0);
      if (!source || source.kind !== "stone") continue;
      let width: number;
      let height: number;
      let depth: number;
      if (source.variantStone && source.stoneFittedSize) {
        const s = Math.abs(record.instance.scale);
        width = source.stoneFittedSize[0] * s;
        height = source.stoneFittedSize[1] * s;
        depth = source.stoneFittedSize[2] * s;
      } else {
        const b = source.bounds;
        const scaleAxes = record.instance.scaleAxes ?? [
          record.instance.scale,
          record.instance.scale,
          record.instance.scale
        ];
        width = (b.max[0] - b.min[0]) * Math.abs(scaleAxes[0]);
        height = (b.max[1] - b.min[1]) * Math.abs(scaleAxes[1]);
        depth = (b.max[2] - b.min[2]) * Math.abs(scaleAxes[2]);
      }
      if (!(width > 0 && height > 0 && depth > 0)) continue;
      if (!resolveRockCollision({ width, depth, height }, policy)) continue;
      const obstacle = {
        id: record.instance.id,
        x: record.instance.position[0],
        z: record.instance.position[2],
        yaw: -(record.instance.yaw * Math.PI) / 180,
        width,
        depth,
        bottom: record.groundHeight,
        top: record.groundHeight + height
      };
      let colliderEntity: Entity | undefined;
      if (physicsReady) {
        colliderEntity = root.createChild(`Companion stone collider · ${record.instance.id}`);
        colliderEntity.transform.setPosition(obstacle.x, obstacle.bottom, obstacle.z);
        colliderEntity.transform.setRotation(0, record.instance.yaw, 0);
        colliderEntity.transform.setScale(1, 1, 1);
        colliderEntity.isActive = !this.groundExcluded(record.instance);
        const collider = colliderEntity.addComponent(StaticCollider);
        const shape = new BoxColliderShape();
        shape.size.set(width, height, depth);
        shape.position.set(0, height / 2, 0);
        const material = shape.getInstanceMaterial();
        material.staticFriction = 0.15;
        material.dynamicFriction = 0.05;
        collider.addShape(shape);
      }
      entries.push({ record, obstacle, colliderEntity });
    }
    return entries;
  }

  private async compileAndBuildCellStaged(
    planner: PlanningNaturalVegetation,
    x: number,
    z: number,
    parentStage: Entity,
    key: string,
    budget: SeedWorldFrameBudget,
    signal: AbortSignal | undefined,
    fields = this.groundingFields,
    rockSupport = this.preparedRockGround ?? this.rockGround,
    plan: IslandPlan = this.plan
  ): Promise<Cell> {
    signal?.throwIfAborted();
    let result: VegetationLandscapePlan;
    const maybeSteps = (
      planner as { compileCellSteps?: (cx: number, cz: number) => Generator<unknown, VegetationLandscapePlan> }
    ).compileCellSteps;
    if (typeof maybeSteps === "function") {
      const steps = maybeSteps.call(planner, x, z);
      for (;;) {
        signal?.throwIfAborted();
        const step = steps.next();
        if (step.done) {
          result = step.value;
          break;
        }
        await budget.yieldIfNeeded(signal);
      }
    } else {
      result = planner.compileCell(x, z);
      await budget.yieldIfNeeded(signal);
    }
    signal?.throwIfAborted();
    const root = parentStage.createChild(`Natural cell ${key}`);
    const records: CellPlantRecord[] = [];
    const instancedRecords: InstancedUnderstoryRecord[] = [];
    for (let i = 0; i < result.instances.length; i++) {
      const rec = this.createCellRecord(result.instances[i]!, fields, rockSupport);
      records.push(rec);
      if (rec.instanced) instancedRecords.push(rec.instanced);
      if ((i & 31) === 31) {
        await budget.yieldIfNeeded(signal);
      }
    }
    const stoneColliders = this.attachCompanionStoneColliders(root, records, plan);
    const plants: Plant[] = [];
    const camPos = this.camera?.entity?.transform?.worldPosition;
    if (camPos && records.length > 0) {
      const camX = camPos.x ?? 0,
        camY = camPos.y ?? 0,
        camZ = camPos.z ?? 0;
      const isOrtho = !!this.camera.isOrthographic;
      const orthoSize = this.camera.orthographicSize ?? 10;
      const tanHalfFov = Math.tan(((this.camera.fieldOfView ?? 45) * Math.PI) / 360);
      const detailMaxDist = this.lodEnabled
        ? SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres
        : Infinity;
      for (const record of records) {
        if (record.instanced) continue;
        if (
          this.isRecordWithinMaterializeRange(record, camX, camY, camZ, isOrtho, orthoSize, tanHalfFov, detailMaxDist)
        ) {
          record.plant = this.plant(root, record.instance, false, fields, rockSupport, record.groundHeight);
          plants.push(record.plant);
          await budget.yieldIfNeeded(signal);
        }
      }
    }
    return {
      root,
      plants,
      records,
      instancedRecords,
      stoneColliders,
      counts: result.diagnostics.layers,
      populations: result.diagnostics.populations,
      decorations: result.diagnostics.decorations,
      visibilityRejected: result.diagnostics.rejected.visibility ?? 0
    };
  }

  private plantEffectWarmupKey(assetId: string, isTree: boolean): string {
    const source = this.sources[0]?.get(assetId);
    if (!source) return `${assetId}:${isTree ? 1 : 0}`;
    const maskParts = source.rendererBindings.map((binding) => {
      const previewColor = this.previewColors.has(JSON.stringify([assetId, binding.materialId]));
      const mask = previewColor
        ? ([1, 1, 1] as const)
        : plantMaterialColorOverrideMask(this.materialParameters, assetId, binding.materialId);
      return `${binding.materialId}=${mask[0]}${mask[1]}${mask[2]}`;
    });
    return `${assetId}:${isTree ? 1 : 0}:${maskParts.join(",")}`;
  }

  private seedWarmedVegetationSpecsIfNeeded(): void {
    if (this.warmedSpecsSeeded) return;
    this.warmedSpecsSeeded = true;
    const recordSpecs = (rec: InstancedUnderstoryRecord) => {
      for (const lod of rec.lods) {
        for (const part of lod.parts) {
          this.warmedBucketSpecKeys.add(part.bucketSpec.key);
        }
      }
    };
    for (const rec of this.treeRecords) {
      recordSpecs(rec);
    }
    for (const cell of this.cells.values()) {
      for (const rec of cell.instancedRecords ?? []) {
        recordSpecs(rec);
      }
      for (const plant of cell.plants) {
        this.warmedPlantEffectKeys.add(this.plantEffectWarmupKey(plant.instance.assetId, false));
      }
    }
    for (const plant of this.trees) {
      this.warmedPlantEffectKeys.add(
        this.plantEffectWarmupKey(plant.instance.assetId, plant.instance.layerId === "乔木")
      );
    }
  }

  private async prewarmPendingVegetationVariants(
    stagedPlantRoots: readonly Entity[],
    stagedInstancedRecords: readonly InstancedUnderstoryRecord[],
    effectCandidates: readonly { instance: LandscapePlantInstance; isTree: boolean }[],
    signal?: AbortSignal
  ): Promise<void> {
    if (
      this.disposed ||
      !this.owner?.scene ||
      !(this.owner.engine as { _hardwareRenderer?: unknown } | undefined)?._hardwareRenderer
    ) {
      return;
    }
    this.seedWarmedVegetationSpecsIfNeeded();
    const unseenSpecs = new Map<string, InstancedUnderstoryBucketSpec>();
    for (const rec of stagedInstancedRecords) {
      for (const lod of rec.lods) {
        for (const part of lod.parts) {
          const spec = part.bucketSpec;
          if (!this.warmedBucketSpecKeys.has(spec.key) && !unseenSpecs.has(spec.key)) {
            unseenSpecs.set(spec.key, spec);
          }
        }
      }
    }
    const unseenEffects = new Map<string, { instance: LandscapePlantInstance; isTree: boolean }>();
    for (const item of effectCandidates) {
      const key = this.plantEffectWarmupKey(item.instance.assetId, item.isTree);
      if (!this.warmedPlantEffectKeys.has(key) && !unseenEffects.has(key)) {
        unseenEffects.set(key, item);
      }
    }
    if (stagedPlantRoots.length === 0 && unseenSpecs.size === 0 && unseenEffects.size === 0) {
      return;
    }
    let warmupRoot: Entity | undefined;
    const disposables: Array<() => void> = [];
    try {
      if (unseenSpecs.size > 0 || unseenEffects.size > 0) {
        warmupRoot = this.owner.createChild("PrecommitVegetationShaderWarmup");
        warmupRoot.isActive = false;
        for (const spec of unseenSpecs.values()) {
          const child = warmupRoot.createChild(`WarmupBucket:${spec.key}`);
          const renderer = child.addComponent(MeshRenderer);
          const recordFloats = spec.usesGpuVariation
            ? TREE_ASSEMBLY_GPU_VARIATION_INSTANCE_FLOATS
            : TREE_ASSEMBLY_INSTANCE_FLOATS;
          const storage = createTreeAssemblyInstanceStorage(this.owner.engine, 1, recordFloats);
          const view = createTreeAssemblyInstancedMesh(
            this.owner.engine,
            spec.mesh,
            1,
            new BoundingBox(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)),
            child.name,
            storage
          );
          view.mesh.instanceCount = 1;
          renderer.mesh = view.mesh;
          applyUnderstoryBucketSpecToRenderer(renderer, spec);
          disposables.push(() => {
            if (!renderer.destroyed) {
              renderer.mesh = null!;
              renderer.setMaterials([]);
            }
            view.mesh.destroy(true);
            storage.instanceBuffer.destroy(true);
          });
        }
        for (const { instance, isTree } of unseenEffects.values()) {
          if (!this.sources[0]?.has(instance.assetId)) continue;
          const tempPlant = this.plant(
            warmupRoot,
            instance,
            isTree,
            this.groundingFields,
            this.preparedRockGround ?? this.rockGround,
            0
          );
          for (const [renderer, casts] of tempPlant.lod.initialShadowCasters) {
            if (casts && !renderer.destroyed) renderer.castShadows = true;
          }
        }
      }
      const roots = warmupRoot ? [warmupRoot, ...stagedPlantRoots] : stagedPlantRoots;
      await warmupSeedWorldRendererVariants(this.owner.engine, this.owner.scene, this.camera, roots, {
        includeInactiveEntities: true,
        includeGenerationReveal: true,
        frameBudgetMilliseconds: 4,
        strict: false,
        signal
      });
      for (const key of unseenSpecs.keys()) this.warmedBucketSpecKeys.add(key);
      for (const key of unseenEffects.keys()) this.warmedPlantEffectKeys.add(key);
    } finally {
      for (const dispose of disposables) dispose();
      if (warmupRoot && !warmupRoot.destroyed) destroyTree(warmupRoot);
    }
  }

  private buildPopulatedCell(
    root: Entity,
    result: VegetationLandscapePlan,
    fields = this.groundingFields,
    rockSupport = this.preparedRockGround ?? this.rockGround,
    plan: IslandPlan = this.plan
  ): Cell {
    const records = result.instances.map((instance) => this.createCellRecord(instance, fields, rockSupport));
    const instancedRecords: InstancedUnderstoryRecord[] = [];
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]!;
      if (rec.instanced) instancedRecords.push(rec.instanced);
    }
    const stoneColliders = this.attachCompanionStoneColliders(root, records, plan);
    const plants: Plant[] = [];
    const camPos = this.camera?.entity?.transform?.worldPosition;
    if (camPos) {
      const camX = camPos.x ?? 0,
        camY = camPos.y ?? 0,
        camZ = camPos.z ?? 0;
      const isOrtho = !!this.camera.isOrthographic;
      const orthoSize = this.camera.orthographicSize ?? 10;
      const tanHalfFov = Math.tan(((this.camera.fieldOfView ?? 45) * Math.PI) / 360);
      const detailMaxDist = this.lodEnabled
        ? SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres
        : Infinity;
      for (const record of records) {
        if (record.instanced) continue;
        if (
          this.isRecordWithinMaterializeRange(record, camX, camY, camZ, isOrtho, orthoSize, tanHalfFov, detailMaxDist)
        ) {
          record.plant = this.plant(root, record.instance, false, fields, rockSupport, record.groundHeight);
          plants.push(record.plant);
        }
      }
    }
    return {
      root,
      plants,
      records,
      instancedRecords,
      stoneColliders,
      counts: result.diagnostics.layers,
      populations: result.diagnostics.populations,
      decorations: result.diagnostics.decorations,
      visibilityRejected: result.diagnostics.rejected.visibility ?? 0
    };
  }

  private materializeNearbyCellRecords(budgetMs: number): void {
    const camPos = this.camera?.entity?.transform?.worldPosition;
    if (!camPos || !this.cells?.size) return;
    const camX = camPos.x ?? 0,
      camY = camPos.y ?? 0,
      camZ = camPos.z ?? 0;
    const fovKey = this.camera.isOrthographic ? -(this.camera.orthographicSize ?? 10) : (this.camera.fieldOfView ?? 45);
    const movedSq =
      (camX - this.materializeCamX) * (camX - this.materializeCamX) +
      (camY - this.materializeCamY) * (camY - this.materializeCamY) +
      (camZ - this.materializeCamZ) * (camZ - this.materializeCamZ);
    if (!this.materializePendingMore && fovKey === this.materializeCamFov && movedSq < 0.25) return;

    this.materializeCamX = camX;
    this.materializeCamY = camY;
    this.materializeCamZ = camZ;
    this.materializeCamFov = fovKey;
    this.materializePendingMore = false;

    const isOrtho = !!this.camera.isOrthographic;
    const orthoSize = this.camera.orthographicSize ?? 10;
    const tanHalfFov = Math.tan(((this.camera.fieldOfView ?? 45) * Math.PI) / 360);
    const detailMaxDist = this.lodEnabled
      ? SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres
      : Infinity;
    const deadline = Number.isFinite(budgetMs) ? performance.now() + budgetMs : Infinity;

    const dematerializeDistSq = (detailMaxDist + 20) * (detailMaxDist + 20);
    for (const cell of this.cells.values()) {
      if (!cell.records) continue;
      for (const record of cell.records) {
        if (record.instanced) continue;
        if (record.plant) {
          const dx = record.instance.position[0] - camX;
          const dz = record.instance.position[2] - camZ;
          if (dx * dx + dz * dz > dematerializeDistSq) {
            const retired = record.plant;
            record.plant = undefined;
            const plantIndex = cell.plants.indexOf(retired);
            if (plantIndex >= 0) cell.plants.splice(plantIndex, 1);
            this.foliageColors = undefined;
            this.destroyPlant(retired);
            if (performance.now() >= deadline) {
              this.materializePendingMore = true;
              return;
            }
          }
          continue;
        }
        if (
          this.isRecordWithinMaterializeRange(record, camX, camY, camZ, isOrtho, orthoSize, tanHalfFov, detailMaxDist)
        ) {
          record.plant = this.plant(
            cell.root,
            record.instance,
            false,
            this.groundingFields,
            this.preparedRockGround ?? this.rockGround,
            record.groundHeight
          );
          cell.plants.push(record.plant);
          if (!this.lodMembershipDirty) {
            const lodEntry = this.plantLodEntry(record.plant, true);
            this.pendingRemovedLodEntries.delete(lodEntry);
            this.pendingAddedLodEntries.add(lodEntry);
          }
          if (performance.now() >= deadline) {
            this.materializePendingMore = true;
            return;
          }
        }
      }
    }
  }

  private groundExcluded(instance: LandscapePlantInstance): boolean {
    const b = this.assetBounds(instance.assetId);
    const scale = instance.scaleAxes ?? [instance.scale, instance.scale, instance.scale];
    const footprint = envelope(
      { x: instance.position[0], z: instance.position[2] },
      (b.max[0] - b.min[0]) * scale[0],
      (b.max[2] - b.min[2]) * scale[2],
      (instance.yaw * Math.PI) / 180
    );
    for (const areas of this.groundExclusions.values())
      for (const area of areas) if (overlap(footprint, area)) return true;
    return false;
  }

  /** Host occupancy is a reversible view overlay; it never edits ecology authoring or plant identities. */
  setGroundExclusions(owner: string, outlines: readonly (readonly PlanPoint[])[]): void {
    if (this.disposed) throw new Error("Native vegetation is disposed");
    if (!owner.trim()) throw new Error("Ground exclusion owner is required");
    const previous = this.groundExclusions.get(owner) ?? [];
    const owned = outlines.map((outline) => outline.map((p) => ({ ...p })));
    if (JSON.stringify(previous) === JSON.stringify(owned)) return;
    if (
      owned.some((outline) => outline.length < 3 || outline.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.z)))
    )
      throw new Error("Invalid occupied ground polygon");
    const beforeKeys = new Set(previous.map((outline) => JSON.stringify(outline)));
    const afterKeys = new Set(owned.map((outline) => JSON.stringify(outline)));
    const changed = [
      ...previous.filter((outline) => !afterKeys.has(JSON.stringify(outline))),
      ...owned.filter((outline) => !beforeKeys.has(JSON.stringify(outline)))
    ];
    if (owned.length) this.groundExclusions.set(owner, owned);
    else this.groundExclusions.delete(owner);
    // Gameplay occupancy masks canonical instances, including those in future
    // streamed cells. Feeding it back into the solver destroys stable neighbours
    // and forces whole 64m cells to be compiled and instantiated at tool commit.
    const bounds = changed.map((outline) => ({
      minX: Math.min(...outline.map((p) => p.x)),
      maxX: Math.max(...outline.map((p) => p.x)),
      minZ: Math.min(...outline.map((p) => p.z)),
      maxZ: Math.max(...outline.map((p) => p.z))
    }));
    const refresh = (plant: Plant) => {
      const { instance } = plant,
        b = this.assetBounds(instance.assetId);
      const sx = instance.scaleAxes?.[0] ?? instance.scale,
        sz = instance.scaleAxes?.[2] ?? instance.scale;
      // A yaw-independent envelope is only a broad phase; the exact footprint
      // predicate still decides visibility, including overlap with other owners.
      const radius = Math.hypot((b.max[0] - b.min[0]) * sx, (b.max[2] - b.min[2]) * sz) / 2 + 0.01;
      const [x, , z] = instance.position;
      if (
        bounds.some((b) => x + radius >= b.minX && x - radius <= b.maxX && z + radius >= b.minZ && z - radius <= b.maxZ)
      )
        plant.lod.setAuthoringVisible(!this.groundExcluded(instance));
    };
    for (const tree of this.trees) refresh(tree);
    for (const [key, cell] of this.cells) {
      for (const plant of cell.plants) refresh(plant);
      if (cell.stoneColliders?.length) {
        let stoneExclusionChanged = false;
        for (const entry of cell.stoneColliders) {
          const nextActive = !this.groundExcluded(entry.record.instance);
          if (entry.colliderEntity && !entry.colliderEntity.destroyed && entry.colliderEntity.isActive !== nextActive) {
            entry.colliderEntity.isActive = nextActive;
            stoneExclusionChanged = true;
          } else if (!entry.colliderEntity) {
            stoneExclusionChanged = true;
          }
        }
        if (stoneExclusionChanged) this.notifyStoneObstacles(key, cell);
      }
    }
    if (this.instancedTreeEffects?.size) {
      for (const [id, active] of [...this.instancedTreeEffects]) {
        if (active.record && this.groundExcluded(active.record.instance)) {
          this.abortInstancedTreeEffect(id, true);
        }
      }
    }
    this.instancedTrees?.updateGroundExclusions(
      bounds,
      (instance) => this.groundExcluded(instance) || !!this.instancedTreeEffects?.has(instance.id)
    );
    this.instancedUnderstory?.updateGroundExclusions(bounds, (instance) => this.groundExcluded(instance));
    this.lodCells?.invalidate();
    if (this.error) throw new Error(this.error);
  }
  /** Finish the existing nearby-cell demand before collecting its actual LOD renderers. */
  async preparePresentation(): Promise<void> {
    this.blockingPresentationDrain = true;
    try {
      this.update(0);
      while (this.detailTask) {
        await this.detailTask;
        if (this.disposed) return;
        this.update(0);
      }
      this.instancedTrees?.update(Infinity, true, (this.owner?.scene?.shadowDistance ?? 150) + 30);
      this.instancedUnderstory?.update(
        SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres,
        true
      );
    } finally {
      this.blockingPresentationDrain = false;
    }
  }

  /** Placement roots whose inactive LOD children must still be warmed up. */
  get shaderWarmupRoots(): readonly Entity[] {
    return [this.treeRoot, this.detailRoot];
  }

  /**
   * Returns only the spawn-frame view-culled instanced tree & understory renderers that `cull()`
   * will submit on the first reveal frame (both camera passes and shadow cascade views), without
   * creating synthetic representatives for offscreen species.
   */
  preparePrimaryShaderWarmup(): {
    readonly renderers: readonly MeshRenderer[];
    readonly cameraOnlyRenderers: readonly MeshRenderer[];
    readonly shadowOnlyRenderers: readonly MeshRenderer[];
    dispose(): void;
  } {
    if (this.disposed) {
      return { renderers: [], cameraOnlyRenderers: [], shadowOnlyRenderers: [], dispose() {} };
    }
    const trees = this.instancedTrees?.getPrimaryWarmupRenderers();
    const understory = this.instancedUnderstory?.getPrimaryWarmupRenderers();
    return {
      renderers: [...(trees?.renderers ?? []), ...(understory?.renderers ?? [])],
      cameraOnlyRenderers: [...(trees?.cameraOnlyRenderers ?? []), ...(understory?.cameraOnlyRenderers ?? [])],
      shadowOnlyRenderers: [...(trees?.shadowOnlyRenderers ?? []), ...(understory?.shadowOnlyRenderers ?? [])],
      dispose() {
        trees?.dispose();
        understory?.dispose();
      }
    };
  }

  /**
   * Prepares exact production-configured vegetation renderers for shader warmup without exposing raw
   * unstyled `resourceRoot` templates:
   * - Temporarily restores `castShadows` on inactive LOD renderers of materialized plants whose initial
   *   LOD configuration casts shadows.
   * - Instantiates one temporary representative via the real `plant()` or instanced understory path for
   *   each world-required species in `this.sources[0]` not yet materialized near spawn, with its exact
   *   template palette and shadow rules.
   */
  prepareShaderWarmup(): {
    readonly renderers: readonly MeshRenderer[];
    dispose(): void;
  } {
    if (this.disposed) {
      return { renderers: [], dispose() {} };
    }
    const materializedIds = new Set<string>();
    const restoredShadows: MeshRenderer[] = [];
    const restorePlantShadows = (plant: Plant) => {
      for (const [renderer, casts] of plant.lod.initialShadowCasters) {
        if (casts && !renderer.castShadows && !renderer.destroyed) {
          renderer.castShadows = true;
          restoredShadows.push(renderer);
        }
      }
    };
    for (const plant of this.trees) {
      materializedIds.add(plant.instance.assetId);
      restorePlantShadows(plant);
    }
    for (const rec of this.treeRecords) {
      if (rec.assignedLod >= 0) materializedIds.add(rec.instance.assetId);
    }
    const samplePendingByAsset = new Map<string, LandscapePlantInstance>();
    for (const rec of this.treeRecords) {
      if (rec.assignedLod < 0 && !samplePendingByAsset.has(rec.instance.assetId)) {
        samplePendingByAsset.set(rec.instance.assetId, rec.instance);
      }
    }
    for (const cell of this.cells.values()) {
      for (const plant of cell.plants) {
        materializedIds.add(plant.instance.assetId);
        restorePlantShadows(plant);
      }
      if (cell.records) {
        for (const record of cell.records) {
          if (record.instanced && record.instanced.assignedLod >= 0) {
            materializedIds.add(record.instance.assetId);
          } else if (!record.plant && !samplePendingByAsset.has(record.instance.assetId)) {
            samplePendingByAsset.set(record.instance.assetId, record.instance);
          }
        }
      }
    }

    const unmaterializedIds: string[] = [];
    for (const assetId of this.sources[0].keys()) {
      if (!materializedIds.has(assetId)) unmaterializedIds.push(assetId);
    }

    let warmupRoot: Entity | undefined;
    const extraRenderers: MeshRenderer[] = [];
    const warmupDisposables: Array<() => void> = [];
    if (this.instancedTrees) {
      warmupDisposables.push(this.instancedTrees.prepareWarmupBucketMeshes());
    }
    if (this.instancedUnderstory) {
      warmupDisposables.push(this.instancedUnderstory.prepareWarmupBucketMeshes());
    }
    if (unmaterializedIds.length > 0) {
      warmupRoot = this.owner.createChild("Vegetation shader warmup");
      warmupRoot.isActive = false;
      const seenInstancedBuckets = new Set<string>();
      try {
        for (const assetId of unmaterializedIds) {
          const source = this.sources[0].get(assetId);
          if (!source) continue;
          const pending = samplePendingByAsset.get(assetId);
          const isTree = pending ? pending.layerId === "乔木" : source.entry.category === "Trees";
          const synthetic: LandscapePlantInstance = pending ?? {
            id: `warmup:${assetId}`,
            clusterId: `warmup:${assetId}`,
            layerId: isTree ? "乔木" : "灌木",
            assetId,
            position: [0, 0, 0] as const,
            yaw: 0,
            scale: source.kind === "stone" ? 2 : 1,
            radius: 1,
            height: 1
          };
          const instancedPool = isTree ? this.instancedTrees : this.instancedUnderstory;
          if (instancedPool) {
            const b = source.bounds;
            const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
            const worldSize = size * synthetic.scale;
            const worldHeight = (b.max[1] - b.min[1]) * synthetic.scale;
            const { collapsedLevels, shadows } = this.resolvePlantCollapsedLevels(
              synthetic,
              source,
              isTree,
              worldSize,
              worldHeight
            );
            if (canInstanceUnderstoryLevels(source, collapsedLevels)) {
              for (const levelInfo of collapsedLevels) {
                for (const binding of levelInfo.specimen.rendererBindings) {
                  const original = binding.renderer;
                  const material = original.getMaterial()!;
                  const authoredChannels = plantMaterialColorOverrideMask(
                    this.materialParameters,
                    assetId,
                    binding.materialId
                  );
                  const previewColor = this.previewColors.has(JSON.stringify([assetId, binding.materialId]));
                  const overrideMask = previewColor ? ([1, 1, 1] as const) : authoredChannels;
                  const receiveShadows = source.kind === "stone" ? original.receiveShadows : shadows.receiveShadows;
                  const spec = buildUnderstoryBucketSpec(
                    original,
                    levelInfo.castShadows,
                    receiveShadows,
                    overrideMask,
                    !PLANT_GROUND_COVER_VARIATIONS.has(assetId),
                    this.grassMaterials.has(material)
                  );
                  if (seenInstancedBuckets.has(spec.key)) continue;
                  seenInstancedBuckets.add(spec.key);
                  const child = warmupRoot.createChild(`WarmupInstanced:${assetId}`);
                  const renderer = child.addComponent(MeshRenderer);
                  const recordFloats = spec.usesGpuVariation
                    ? TREE_ASSEMBLY_GPU_VARIATION_INSTANCE_FLOATS
                    : TREE_ASSEMBLY_INSTANCE_FLOATS;
                  const storage = createTreeAssemblyInstanceStorage(this.owner.engine, 1, recordFloats);
                  const view = createTreeAssemblyInstancedMesh(
                    this.owner.engine,
                    spec.mesh,
                    1,
                    new BoundingBox(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)),
                    child.name,
                    storage
                  );
                  view.mesh.instanceCount = 1;
                  renderer.mesh = view.mesh;
                  applyUnderstoryBucketSpecToRenderer(renderer, spec);
                  warmupDisposables.push(() => {
                    if (!renderer.destroyed) {
                      renderer.mesh = null!;
                      renderer.setMaterials([]);
                    }
                    view.mesh.destroy(true);
                    storage.instanceBuffer.destroy(true);
                  });
                  extraRenderers.push(renderer);
                }
              }
              continue;
            }
          }
          const plant = this.plant(warmupRoot, synthetic, isTree, this.groundingFields, this.rockGround, 0);
          for (const [renderer, casts] of plant.lod.initialShadowCasters) {
            if (casts && !renderer.destroyed) renderer.castShadows = true;
          }
          extraRenderers.push(...plant.root.getComponentsIncludeChildren(MeshRenderer, []));
        }
      } catch (error) {
        for (const dispose of warmupDisposables) dispose();
        for (const renderer of restoredShadows) {
          if (!renderer.destroyed) renderer.castShadows = false;
        }
        if (warmupRoot && !warmupRoot.destroyed) warmupRoot.destroy();
        throw error;
      }
    }

    return {
      renderers: extraRenderers,
      dispose: () => {
        for (const dispose of warmupDisposables) dispose();
        warmupDisposables.length = 0;
        for (const renderer of restoredShadows) {
          if (!renderer.destroyed) renderer.castShadows = false;
        }
        restoredShadows.length = 0;
        if (warmupRoot && !warmupRoot.destroyed) warmupRoot.destroy();
        warmupRoot = undefined;
      }
    };
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.time += dt;
    if (!this.error) {
      this.updateDetailStreaming();
      this.materializeNearbyCellRecords(this.blockingPresentationDrain || !this.lodEnabled ? Infinity : 2.0);
      this.instancedTrees?.update(Infinity, false, (this.owner?.scene?.shadowDistance ?? 150) + 30);
      this.instancedUnderstory?.update(
        this.lodEnabled ? SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres : Infinity
      );
    }
    if (
      this.lodMembershipDirty &&
      (this.blockingPresentationDrain ||
        !this.materializePendingMore ||
        this.time - this.lastLodMembershipRebuildTime >= 0.25)
    ) {
      const entries = this.trees.map((tree) => this.plantLodEntry(tree, false));
      for (const cell of this.cells.values())
        for (const plant of cell.plants) entries.push(this.plantLodEntry(plant, true));
      this.lodCells?.replaceEntries(entries);
      this.pendingAddedLodEntries?.clear();
      this.pendingRemovedLodEntries?.clear();
      this.lodMembershipDirty = false;
      this.lastLodMembershipRebuildTime = this.time;
    } else {
      // Even a deferred rebuild must drop destroyed renderers before advancing live LOD transitions.
      if (this.pendingRemovedLodEntries?.size > 0) {
        this.lodCells?.removeEntries(this.pendingRemovedLodEntries);
        this.pendingRemovedLodEntries.clear();
      }
      if (!this.lodMembershipDirty && this.pendingAddedLodEntries?.size > 0) {
        this.lodCells?.addEntries([...this.pendingAddedLodEntries]);
        this.pendingAddedLodEntries.clear();
      }
    }
    this.lodCells?.update(this.time);
  }

  private plantLodEntry(plant: Plant, detail: boolean): SeedWorldExactInstanceSpatialEntry {
    let entry = this.plantLodEntries.get(plant);
    if (!entry) {
      const distance = SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres;
      entry = createSeedWorldExactInstanceLodEntry(
        plant.instance.id,
        plant.instance.layerId,
        plant.root,
        plant.lod,
        detail
          ? {
              camera: this.camera,
              x: plant.instance.position[0],
              z: plant.instance.position[2],
              maxDistance: distance,
              hysteresisMetres:
                this.sources[0].get(plant.instance.assetId)?.kind === "stone"
                  ? UNDERSTORY_DISTANCE_HYSTERESIS_METRES
                  : 0
            }
          : undefined
      );
      this.plantLodEntries.set(plant, entry);
    }
    return entry;
  }

  private updateDetailStreaming(): void {
    this.pendingCells ??= [];
    const position = this.initialDrainPosition ?? this.camera.entity.transform.worldPosition;
    const dx = position.x - this.streamX;
    const dz = position.z - this.streamZ;
    if (Number.isNaN(this.streamX) || (this.lodEnabled && dx * dx + dz * dz >= 1.0)) {
      this.streamX = position.x;
      this.streamZ = position.z;
      this.refreshDetailResidency(position);
    }
    if (this.detailTask) return;
    let item = this.pendingCells.shift();
    while (item && this.cells.has(item.key)) item = this.pendingCells.shift();
    if (item) {
      const streamX = this.streamX,
        streamZ = this.streamZ;
      const planner = this.planner,
        rocks = this.rockSources;
      const isPresentationDrain = !!this.blockingPresentationDrain;
      const fastDrain = isPresentationDrain || !this.lodEnabled;
      const sliceBudgetMs = fastDrain ? 24 : 2;
      const yieldSlice = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
      const load = async () => {
        let sliceStartedAt = performance.now();
        let current: { key: string; x: number; z: number } | undefined = item;
        while (current) {
          const { key, x, z } = current;
          let result: VegetationLandscapePlan;
          if (typeof planner.compileCellSteps === "function") {
            const steps = planner.compileCellSteps(x, z);
            for (;;) {
              const next = steps.next();
              if (next.done) {
                result = next.value;
                break;
              }
              if (performance.now() - sliceStartedAt >= sliceBudgetMs) {
                await yieldSlice();
                if (this.disposed || this.planner !== planner || this.rockSources !== rocks) return;
                sliceStartedAt = performance.now();
              }
            }
          } else {
            result = planner.compileCell(x, z);
          }
          if (result.instances.length > 0) {
            const rockPrep = (
              rocks as
                | { prepareInstances?: (instances: readonly LandscapePlantInstance[]) => Promise<void> }
                | undefined
            )?.prepareInstances?.(result.instances);
            if (rockPrep) {
              await rockPrep;
            } else if (!fastDrain || performance.now() - sliceStartedAt >= sliceBudgetMs) {
              await yieldSlice();
              sliceStartedAt = performance.now();
            }
          } else if (!fastDrain) {
            await yieldSlice();
            sliceStartedAt = performance.now();
          }
          if (this.disposed || this.planner !== planner || this.rockSources !== rocks) return;
          const root = this.detailRoot.createChild(`Natural cell ${key}`);
          try {
            const records: CellPlantRecord[] = [];
            const instancedRecords: InstancedUnderstoryRecord[] = [];
            for (let i = 0; i < result.instances.length; i++) {
              const record = this.createCellRecord(result.instances[i]!);
              records.push(record);
              if (record.instanced) instancedRecords.push(record.instanced);
              if ((i & 31) === 31 && performance.now() - sliceStartedAt >= sliceBudgetMs) {
                await yieldSlice();
                if (this.disposed || this.planner !== planner || this.rockSources !== rocks) {
                  destroyTree(root);
                  return;
                }
                sliceStartedAt = performance.now();
              }
            }
            const plants: Plant[] = [];
            const camPos = this.camera?.entity?.transform?.worldPosition;
            if (camPos && records.length > 0) {
              const camX = camPos.x ?? 0,
                camY = camPos.y ?? 0,
                camZ = camPos.z ?? 0;
              const isOrtho = !!this.camera.isOrthographic;
              const orthoSize = this.camera.orthographicSize ?? 10;
              const tanHalfFov = Math.tan(((this.camera.fieldOfView ?? 45) * Math.PI) / 360);
              const detailMaxDist = this.lodEnabled
                ? SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres
                : Infinity;
              for (const record of records) {
                if (record.instanced) continue;
                if (
                  this.isRecordWithinMaterializeRange(
                    record,
                    camX,
                    camY,
                    camZ,
                    isOrtho,
                    orthoSize,
                    tanHalfFov,
                    detailMaxDist
                  )
                ) {
                  record.plant = this.plant(
                    root,
                    record.instance,
                    false,
                    this.groundingFields,
                    this.preparedRockGround ?? this.rockGround,
                    record.groundHeight
                  );
                  plants.push(record.plant);
                  if (performance.now() - sliceStartedAt >= sliceBudgetMs) {
                    await yieldSlice();
                    if (this.disposed || this.planner !== planner || this.rockSources !== rocks) {
                      destroyTree(root);
                      return;
                    }
                    sliceStartedAt = performance.now();
                  }
                }
              }
            }
            const stoneColliders = this.attachCompanionStoneColliders(root, records, this.plan);
            const cell: Cell = {
              root,
              plants,
              records,
              instancedRecords,
              stoneColliders,
              counts: result.diagnostics.layers,
              populations: result.diagnostics.populations,
              decorations: result.diagnostics.decorations,
              visibilityRejected: result.diagnostics.rejected.visibility ?? 0
            };
            this.publishDetailCell(key, cell);
            if (!this.lodMembershipDirty && plants.length > 0) {
              for (const plant of plants) {
                const lodEntry = this.plantLodEntry(plant, true);
                this.pendingRemovedLodEntries.delete(lodEntry);
                this.pendingAddedLodEntries.add(lodEntry);
              }
            }
            this.materializeCamX = NaN;
          } catch (error) {
            destroyTree(root);
            throw error;
          }
          if (this.lodEnabled) break;
          if (performance.now() - sliceStartedAt >= sliceBudgetMs) {
            await yieldSlice();
            if (this.disposed || this.planner !== planner || this.rockSources !== rocks || this.lodEnabled) return;
            sliceStartedAt = performance.now();
          }
          current = this.pendingCells.shift();
          while (current && this.cells.has(current.key)) current = this.pendingCells.shift();
        }
      };
      this.detailTask = load()
        .catch((error) => {
          if (this.disposed || this.planner !== planner || this.rockSources !== rocks) return;
          this.error = String(error);
          console.error("[planning-natural-vegetation]", error);
        })
        .finally(() => {
          this.detailTask = undefined;
          if (
            this.planner !== planner ||
            this.rockSources !== rocks ||
            (this.lodEnabled && (this.streamX !== streamX || this.streamZ !== streamZ))
          )
            this.streamX = NaN;
        });
    }
  }

  private refreshDetailResidency(position: { readonly x: number; readonly z: number }): void {
    const profile = SEED_WORLD_POPULATION_RUNTIME_PROFILE,
      cellSize = profile.cellMetres;
    const distance = this.lodEnabled
      ? profile.detail.materialFade.maximumDistanceMetres
      : Math.hypot(this.plan.parameters.width, this.plan.parameters.depth);
    const distanceSq = distance * distance;
    const retainSq = this.lodEnabled
      ? profile.detail.prefetchDistanceMetres * profile.detail.prefetchDistanceMetres
      : Infinity;
    const px = position.x,
      pz = position.z;
    const minX = Math.max(0, Math.floor((px - distance) / cellSize));
    const maxX = Math.min(Math.ceil(this.plan.parameters.width / cellSize) - 1, Math.floor((px + distance) / cellSize));
    const minZ = Math.max(0, Math.floor((pz - distance) / cellSize));
    const maxZ = Math.min(Math.ceil(this.plan.parameters.depth / cellSize) - 1, Math.floor((pz + distance) / cellSize));
    const pending: { key: string; x: number; z: number; distance: number }[] = [];
    for (let z = minZ; z <= maxZ; z++) {
      const zMin = z * cellSize;
      const dz = zMin > pz ? zMin - pz : pz > zMin + cellSize ? pz - (zMin + cellSize) : 0;
      const dzSq = dz * dz;
      for (let x = minX; x <= maxX; x++) {
        const xMin = x * cellSize;
        const dx = xMin > px ? xMin - px : px > xMin + cellSize ? px - (xMin + cellSize) : 0;
        const dSq = dx * dx + dzSq;
        if (dSq <= distanceSq) {
          const key = `${x}/${z}`;
          if (!this.cells.has(key)) pending.push({ key, x, z, distance: dSq });
        }
      }
    }
    if (pending.length > 1) pending.sort((a, b) => a.distance - b.distance);
    for (const [key, cell] of this.cells) {
      const slash = key.indexOf("/");
      const x = Number(key.slice(0, slash));
      const z = Number(key.slice(slash + 1));
      const xMin = x * cellSize;
      const zMin = z * cellSize;
      const dx = xMin > px ? xMin - px : px > xMin + cellSize ? px - (xMin + cellSize) : 0;
      const dz = zMin > pz ? zMin - pz : pz > zMin + cellSize ? pz - (zMin + cellSize) : 0;
      if (dx * dx + dz * dz > retainSq) this.evictDetailCell(key, cell);
    }
    this.pendingCells = pending;
  }

  private retirePlantLodEntry(plant: Plant): void {
    const entry = this.plantLodEntries.get(plant);
    if (entry && !this.pendingAddedLodEntries.delete(entry)) this.pendingRemovedLodEntries.add(entry);
  }

  private destroyPlant(plant: Plant): void {
    this.retirePlantLodEntry(plant);
    destroyTree(plant.root);
  }

  private destroyDetailCell(cell: Cell): void {
    for (const plant of cell.plants) this.retirePlantLodEntry(plant);
    destroyTree(cell.root);
  }

  private evictDetailCell(key: string, cell: Cell): void {
    this.destroyDetailCell(cell);
    this.publishDetailCell(key, undefined);
  }

  private publishDetailCell(key: string, cell: Cell | undefined): void {
    if (cell) {
      this.cells.set(key, cell);
      this.instancedUnderstory?.setCell(key, cell.instancedRecords ?? []);
    } else {
      this.cells.delete(key);
      this.instancedUnderstory?.removeCell(key);
    }
    this.notifyStoneObstacles(key, cell);
    this.foliageColors = undefined;
  }

  /** Detached replacements for changed woody plants and affected resident/visible understory cells. */
  async prepareWaterImpact(
    plan: IslandPlan,
    height: PlanningHeightmap,
    fields: SeedWorldFields,
    population: SeedWorldPopulationPreview,
    bounds: SeedWorldAuthoringRuntimeBoundsV1,
    signal: AbortSignal,
    rocks?: { plan: IslandPlan; formations: readonly RockFormationMesh[] }
  ): Promise<PreparedTerrainUpdate> {
    if (this.disposed) throw Error("Vegetation is disposed");
    signal.throwIfAborted();
    const previous = {
      plan: this.plan,
      rockGround: this.rockGround,
      height: this.height,
      fields: this.groundingFields,
      population: this.population,
      planner: this.planner,
      trees: [...this.trees],
      pool: new Map(this.treePool),
      treeRecords: [...this.treeRecords],
      treeRecordPool: new Map(this.treeRecordPool),
      cells: new Map<string, Cell | undefined>()
    };
    const rockSupport = rocks ? rockFormationGround(rocks.plan, rocks.formations) : this.rockGround;
    const liveCatalog = await loadPlantJSON<typeof PLANT_SPECIES_CATALOG>(
      this.owner.engine,
      plantSpeciesResourceUrl("plant-species.json", this.owner.engine)
    );
    if (this.populateMetadataFromCatalog(liveCatalog)) {
      this.plantAssets = this.buildPlantAssetsFromMetadata();
    }
    const frameBudget = createSeedWorldFrameBudget(4.5);
    let nextPlanner = new PlanningNaturalVegetation(
      plan,
      height,
      fields,
      population,
      this.plantAssets,
      this.presentation,
      this.excludedAssetIds,
      this.planner
    );
    let desired = planningEditablePlants(
      plan,
      height,
      this.plantAssets,
      population,
      this.excludedAssetIds,
      nextPlanner.trees
    );
    await frameBudget.yieldIfNeeded(signal);
    const prevAssets = this.plantAssets;
    await this.ensureGpuAssetsForWorld(plan, nextPlanner, desired, signal);
    signal.throwIfAborted();
    if (this.plantAssets !== prevAssets) {
      nextPlanner = new PlanningNaturalVegetation(
        plan,
        height,
        fields,
        population,
        this.plantAssets,
        this.presentation,
        this.excludedAssetIds,
        nextPlanner
      );
      desired = planningEditablePlants(
        plan,
        height,
        this.plantAssets,
        population,
        this.excludedAssetIds,
        nextPlanner.trees
      );
      await frameBudget.yieldIfNeeded(signal);
    }
    nextPlanner.setGroundExclusions([...this.groundExclusions.values()].flat());
    const stage = this.owner.createChild("Prepared water vegetation");
    stage.isActive = false;
    const nextTrees: Plant[] = [],
      nextTreeRecords: InstancedUnderstoryRecord[] = [],
      created: Plant[] = [],
      newlyBuiltTreeRecords: InstancedUnderstoryRecord[] = [],
      effectPreviewInstances: Array<{ instance: LandscapePlantInstance; isTree: boolean }> = [];
    const replacements = new Map<string, Cell>();
    const cellSize = SEED_WORLD_POPULATION_RUNTIME_PROFILE.cellMetres;
    const affectedCellKeys = () => {
      const keys = new Set(this.cells.keys());
      const position = this.camera.entity.transform.worldPosition;
      const distance = SEED_WORLD_POPULATION_RUNTIME_PROFILE.detail.materialFade.maximumDistanceMetres;
      for (
        let z = Math.max(0, Math.floor((position.z - distance) / cellSize));
        z <= Math.min(Math.ceil(plan.parameters.depth / cellSize) - 1, Math.floor((position.z + distance) / cellSize));
        z++
      )
        for (
          let x = Math.max(0, Math.floor((position.x - distance) / cellSize));
          x <=
          Math.min(Math.ceil(plan.parameters.width / cellSize) - 1, Math.floor((position.x + distance) / cellSize));
          x++
        )
          keys.add(`${x}/${z}`);
      for (const key of keys) {
        const [x, z] = key.split("/").map(Number);
        if (
          x * cellSize > bounds.maximumX ||
          (x + 1) * cellSize < bounds.minimumX ||
          z * cellSize > bounds.maximumZ ||
          (z + 1) * cellSize < bounds.minimumZ
        )
          keys.delete(key);
      }
      return keys;
    };
    try {
      for (let i = 0; i < desired.length; i++) {
        const instance = desired[i]!;
        if ((i & 31) === 31) {
          await frameBudget.yieldIfNeeded(signal);
        }
        const isTree = instance.layerId === "乔木";
        const source = this.sources[0].get(instance.assetId);
        const ground = this.plantGroundHeight(fields, instance, source, rockSupport);
        const oldInstanced = this.treeRecordPool.get(instance.id);
        if (
          oldInstanced &&
          sameLandscapePlantInstance(oldInstanced.instance, instance) &&
          oldInstanced.groundHeight === ground
        ) {
          nextTreeRecords.push(oldInstanced);
          continue;
        }
        const old = this.treePool.get(instance.id);
        if (old && sameLandscapePlantInstance(old.instance, instance) && old.groundHeight === ground) {
          nextTrees.push(old);
          continue;
        }
        const instanced = this.createInstancedPlantRecord(instance, isTree, fields, rockSupport, ground);
        if (instanced) {
          nextTreeRecords.push(instanced);
          newlyBuiltTreeRecords.push(instanced);
          effectPreviewInstances.push({ instance, isTree });
        } else {
          const plant = this.plant(stage, instance, isTree, fields, rockSupport);
          created.push(plant);
          nextTrees.push(plant);
          await frameBudget.yieldIfNeeded(signal);
        }
      }
      for (const key of affectedCellKeys()) {
        const [x, z] = key.split("/").map(Number);
        signal.throwIfAborted();
        const cell = await this.compileAndBuildCellStaged(
          nextPlanner,
          x,
          z,
          stage,
          key,
          frameBudget,
          signal,
          fields,
          rockSupport,
          plan
        );
        replacements.set(key, cell);
      }
      signal.throwIfAborted();
      const stagedInstancedRecords: InstancedUnderstoryRecord[] = [...newlyBuiltTreeRecords];
      for (const cell of replacements.values()) {
        if (cell.instancedRecords) {
          for (const rec of cell.instancedRecords) stagedInstancedRecords.push(rec);
        }
      }
      const createdRoots = [
        ...created.map((p) => p.root),
        ...[...replacements.values()].flatMap((cell) => cell.plants.map((p) => p.root))
      ];
      await this.prewarmPendingVegetationVariants(createdRoots, stagedInstancedRecords, effectPreviewInstances, signal);
      signal.throwIfAborted();
    } catch (error) {
      destroyTree(stage);
      throw error;
    }
    let state: "prepared" | "committed" | "finished" = "prepared";
    const retiredTrees = previous.trees.filter((tree) => !nextTrees.includes(tree));
    const oldActivity = new Map<Entity, boolean>();
    const resetDiagnostics = () => {
      this.lodMembershipDirty = true;
      this.streamX = NaN;
      this.treeRegions = undefined;
      this.foliageColors = undefined;
      this.barkColors = undefined;
    };
    const rollback = () => {
      if (state !== "committed") return;
      const errors: unknown[] = [];
      this.abortAllInstancedTreeEffects(true);
      for (const plant of created) this.abortPlantEffect(plant);
      for (const root of [...created.map((p) => p.root), ...[...replacements.values()].map((c) => c.root)])
        try {
          root.isActive = false;
        } catch (error) {
          errors.push(error);
        }
      for (const [root, active] of oldActivity)
        try {
          root.isActive = active;
        } catch (error) {
          errors.push(error);
        }
      this.trees.splice(0, this.trees.length, ...previous.trees);
      this.treePool.clear();
      for (const [id, tree] of previous.pool) this.treePool.set(id, tree);
      this.treeRecords.splice(0, this.treeRecords.length, ...previous.treeRecords);
      this.treeRecordPool.clear();
      for (const [id, rec] of previous.treeRecordPool) this.treeRecordPool.set(id, rec);
      for (const rec of this.treeRecords) rec.excluded = this.groundExcluded(rec.instance);
      this.instancedTrees?.setCell("trees", this.treeRecords);
      for (const cell of replacements.values()) if (cell.root.parent === this.detailRoot) stage.addChild(cell.root);
      for (const [key, old] of previous.cells) this.publishDetailCell(key, old);
      previous.cells.clear();
      oldActivity.clear();
      this.plan = previous.plan;
      this.rockGround = previous.rockGround;
      this.height = previous.height;
      this.groundingFields = previous.fields;
      this.population = previous.population;
      this.planner = previous.planner;
      resetDiagnostics();
      state = "prepared";
      if (errors.length) throw new AggregateError(errors, "Vegetation visibility rollback failed");
    };
    return {
      commit: () => {
        if (state !== "prepared" || this.disposed || this.plan !== previous.plan || this.planner !== previous.planner)
          throw Error("Stale water vegetation");
        signal.throwIfAborted();
        this.abortAllInstancedTreeEffects(true);
        const prevRecById = new Map(previous.treeRecords.map((rec) => [rec.instance.id, rec]));
        const prevPlantIds = new Set(previous.trees.map((tree) => tree.instance.id));
        const nextRecIds = new Set(nextTreeRecords.map((rec) => rec.instance.id));
        const nextPlantIds = new Set(nextTrees.map((tree) => tree.instance.id));
        // Streaming is independent of planning. Snapshot the owners at the synchronous swap,
        // including old-planner cells that arrived after staging. Never restore an evicted root.
        for (const tree of retiredTrees) oldActivity.set(tree.root, tree.root.isActive);
        for (const tree of nextTrees) if (!tree.root.isActive) oldActivity.set(tree.root, false);
        for (const key of affectedCellKeys()) {
          const old = this.cells.get(key);
          if (!old && !replacements.has(key)) continue;
          previous.cells.set(key, old);
          if (old) oldActivity.set(old.root, old.root.isActive);
        }
        state = "committed";
        try {
          for (const root of oldActivity.keys()) root.isActive = false;
          for (const plant of created) {
            this.treeRoot.addChild(plant.root);
            plant.root.isActive = true;
          }
          for (const key of previous.cells.keys()) {
            const cell = replacements.get(key);
            if (cell) {
              this.detailRoot.addChild(cell.root);
              cell.root.isActive = true;
            }
            // Newly visible cells outside the staged set must stream again under the new planner.
            this.publishDetailCell(key, cell);
          }
          for (const tree of nextTrees) if (!tree.root.isActive) tree.root.isActive = true;
          this.trees.splice(0, this.trees.length, ...nextTrees);
          for (const tree of nextTrees) this.treePool.set(tree.instance.id, tree);
          for (const tree of retiredTrees)
            if (!nextTrees.some((next) => next.instance.id === tree.instance.id))
              this.treePool.delete(tree.instance.id);
          for (const rec of nextTreeRecords) rec.excluded = this.groundExcluded(rec.instance);
          this.treeRecords.splice(0, this.treeRecords.length, ...nextTreeRecords);
          this.treeRecordPool.clear();
          for (const rec of nextTreeRecords) this.treeRecordPool.set(rec.instance.id, rec);
          this.instancedTrees?.setCell("trees", this.treeRecords);
          this.plan = plan;
          this.rockGround = rockSupport;
          this.height = height;
          this.groundingFields = fields;
          this.population = population;
          this.planner = nextPlanner;
          resetDiagnostics();

          // Play CRUD rainbow effects for newly added, structurally updated, or removed
          // area/cluster forest trees & shrubland shrubs (capped at 32 nearest to camera).
          const camPos = this.camera?.entity?.transform?.worldPosition;
          const camX = camPos?.x ?? 0;
          const camZ = camPos?.z ?? 0;
          const instancedEffectCandidates: Array<{
            instance: LandscapePlantInstance;
            ground: number;
            kind: "enter" | "exit" | "update";
            record?: InstancedUnderstoryRecord;
            distSq: number;
          }> = [];
          for (const rec of nextTreeRecords) {
            const id = rec.instance.id;
            const prevRec = prevRecById.get(id);
            let kind: "enter" | "update" | undefined;
            if (!prevRec && !prevPlantIds.has(id)) {
              kind = "enter";
            } else if (prevRec && prevRec !== rec) {
              const a = prevRec.instance;
              const b = rec.instance;
              const structuralChanged =
                a.assetId !== b.assetId ||
                a.position[0] !== b.position[0] ||
                a.position[2] !== b.position[2] ||
                a.yaw !== b.yaw ||
                a.scale !== b.scale ||
                !sameVec3Tuple(a.scaleAxes, b.scaleAxes) ||
                !samePlantAppearance(a.appearance, b.appearance);
              if (structuralChanged) kind = "update";
            }
            if (kind && !this.groundExcluded(rec.instance)) {
              const dx = rec.instance.position[0] - camX;
              const dz = rec.instance.position[2] - camZ;
              instancedEffectCandidates.push({
                instance: rec.instance,
                ground: rec.groundHeight,
                kind,
                record: rec,
                distSq: dx * dx + dz * dz
              });
            }
          }
          for (const prevRec of previous.treeRecords) {
            const id = prevRec.instance.id;
            if (!nextRecIds.has(id) && !nextPlantIds.has(id) && !this.groundExcluded(prevRec.instance)) {
              const dx = prevRec.instance.position[0] - camX;
              const dz = prevRec.instance.position[2] - camZ;
              instancedEffectCandidates.push({
                instance: prevRec.instance,
                ground: prevRec.groundHeight,
                kind: "exit",
                distSq: dx * dx + dz * dz
              });
            }
          }
          if (instancedEffectCandidates.length > 0) {
            instancedEffectCandidates.sort((a, b) => a.distSq - b.distSq);
            const maxEffects = Math.min(32, instancedEffectCandidates.length);
            for (let i = 0; i < maxEffects; i++) {
              const candidate = instancedEffectCandidates[i]!;
              this.playInstancedTreeEffect(candidate.instance, candidate.ground, candidate.kind, candidate.record);
            }
          }
          for (const plant of created) {
            if (!prevPlantIds.has(plant.instance.id) && !prevRecById.has(plant.instance.id)) {
              this.playPlantEffect(plant, "enter");
            }
          }
        } catch (error) {
          rollback();
          throw error;
        }
      },
      rollback,
      finalize: () => {
        if (state !== "committed") throw Error("Vegetation patch not committed");
        state = "finished";
        for (const tree of retiredTrees) {
          this.abortPlantEffect(tree);
          this.exitingPlants.delete(tree);
          this.destroyPlant(tree);
        }
        for (const old of previous.cells.values()) {
          if (old) {
            for (const plant of old.plants) {
              this.abortPlantEffect(plant);
              this.exitingPlants.delete(plant);
            }
            this.destroyDetailCell(old);
          }
        }
        destroyTree(stage);
        previous.cells.clear();
        oldActivity.clear();
        previous.pool.clear();
        previous.treeRecordPool.clear();
        previous.trees.length = 0;
        previous.treeRecords.length = 0;
        replacements.clear();
        created.length = 0;
        retiredTrees.length = 0;
      },
      discard: () => {
        if (state === "finished") return;
        rollback();
        state = "finished";
        for (const tree of created) this.destroyPlant(tree);
        for (const cell of replacements.values()) this.destroyDetailCell(cell);
        destroyTree(stage);
        previous.cells.clear();
        oldActivity.clear();
        previous.pool.clear();
        previous.treeRecordPool.clear();
        previous.trees.length = 0;
        previous.treeRecords.length = 0;
        replacements.clear();
        created.length = 0;
        retiredTrees.length = 0;
      }
    };
  }

  /** Stage vertical anchors against the same immutable terrain frame as buildings and solids.
   * Plant identities, XZ, species proportions, scale and streamed cell membership are retained.
   * Heights are stored on existing plants; preparation allocates no per-plant arrays or renderers.
   */
  private plantGroundHeight(
    fields: SeedWorldFields,
    instance: LandscapePlantInstance,
    source?: Source,
    rockSupport = this.preparedRockGround ?? this.rockGround
  ): number {
    const placement = this.rockSources?.sources.get(instance.assetId) ?? source;
    return naturalPlantGroundHeight(fields, instance, placement, rockSupport);
  }

  prepareGrounding(
    fields: SeedWorldFields,
    signal?: AbortSignal,
    rocks?: { plan: IslandPlan; formations: readonly RockFormationMesh[] },
    bounds?: SeedWorldAuthoringRuntimeBoundsV1
  ): { commit(): void; discard(): void } {
    if (this.disposed) throw new Error("Native vegetation is disposed");
    if (this.preparedGroundingFields) throw new Error("Native vegetation grounding is already prepared");
    signal?.throwIfAborted();
    this.preparedGroundingFields = fields;
    const rockGround = rocks ? rockFormationGround(rocks.plan, rocks.formations) : this.rockGround;
    this.preparedRockGround = rockGround;
    const cellSize = SEED_WORLD_POPULATION_RUNTIME_PROFILE.cellMetres;
    const margin = 2;
    const targetTrees = this.groundingTargetTrees;
    targetTrees.length = 0;
    const targetTreeRecords = this.groundingTargetTreeRecords;
    targetTreeRecords.length = 0;
    if (bounds) {
      const minBoundX = bounds.minimumX - margin;
      const maxBoundX = bounds.maximumX + margin;
      const minBoundZ = bounds.minimumZ - margin;
      const maxBoundZ = bounds.maximumZ + margin;
      for (let i = 0; i < this.trees.length; i++) {
        const tree = this.trees[i]!;
        const [x, , z] = tree.instance.position;
        if (x >= minBoundX && x <= maxBoundX && z >= minBoundZ && z <= maxBoundZ) targetTrees.push(tree);
      }
      for (let i = 0; i < (this.treeRecords?.length ?? 0); i++) {
        const record = this.treeRecords[i]!;
        const [x, , z] = record.instance.position;
        if (x >= minBoundX && x <= maxBoundX && z >= minBoundZ && z <= maxBoundZ) targetTreeRecords.push(record);
      }
    } else {
      for (let i = 0; i < this.trees.length; i++) targetTrees.push(this.trees[i]!);
      for (let i = 0; i < (this.treeRecords?.length ?? 0); i++) targetTreeRecords.push(this.treeRecords[i]!);
    }
    const targetCells = this.groundingTargetCells;
    targetCells.length = 0;
    if (bounds) {
      const minBoundX = bounds.minimumX - margin;
      const maxBoundX = bounds.maximumX + margin;
      const minBoundZ = bounds.minimumZ - margin;
      const maxBoundZ = bounds.maximumZ + margin;
      const minCx = Math.ceil(minBoundX / cellSize) - 1;
      const maxCx = Math.floor(maxBoundX / cellSize);
      const minCz = Math.ceil(minBoundZ / cellSize) - 1;
      const maxCz = Math.floor(maxBoundZ / cellSize);
      const span = maxCx >= minCx && maxCz >= minCz ? (maxCx - minCx + 1) * (maxCz - minCz + 1) : 0;
      if (span > 0 && span <= this.cells.size) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          for (let cz = minCz; cz <= maxCz; cz++) {
            const key = `${cx}/${cz}`;
            const cell = this.cells.get(key);
            if (cell) targetCells.push({ key, cell });
          }
        }
      } else if (span > 0) {
        for (const [key, cell] of this.cells) {
          const sep = key.indexOf("/");
          const cx = Number(key.slice(0, sep));
          const cz = Number(key.slice(sep + 1));
          const minX = cx * cellSize;
          const maxX = minX + cellSize;
          const minZ = cz * cellSize;
          const maxZ = minZ + cellSize;
          if (maxX >= minBoundX && minX <= maxBoundX && maxZ >= minBoundZ && minZ <= maxBoundZ)
            targetCells.push({ key, cell });
        }
      }
    } else {
      for (const [key, cell] of this.cells) targetCells.push({ key, cell });
    }
    try {
      for (const tree of targetTrees)
        tree.groundHeight = this.plantGroundHeight(fields, tree.instance, this.sources[0].get(tree.instance.assetId));
      for (const record of targetTreeRecords) {
        const h = this.plantGroundHeight(fields, record.instance, this.sources[0].get(record.instance.assetId));
        this.stagedTreeRecordHeights?.set(record, h);
      }
      for (const { cell } of targetCells) {
        if (cell.records) {
          for (const record of cell.records) {
            const h = this.plantGroundHeight(fields, record.instance, this.sources[0].get(record.instance.assetId));
            record.stagedGroundHeight = h;
            if (record.plant) record.plant.groundHeight = h;
          }
        } else {
          for (const plant of cell.plants)
            plant.groundHeight = this.plantGroundHeight(
              fields,
              plant.instance,
              this.sources[0].get(plant.instance.assetId)
            );
        }
      }
    } catch (error) {
      targetTrees.length = 0;
      targetTreeRecords.length = 0;
      targetCells.length = 0;
      this.preparedGroundingFields = undefined;
      this.preparedRockGround = undefined;
      throw error;
    }
    let consumed = false;
    return {
      commit: () => {
        if (consumed) throw new Error("Native vegetation grounding already consumed");
        if (this.disposed) throw new Error("Native vegetation is disposed");
        signal?.throwIfAborted();
        for (const tree of targetTrees) commitPlantGrounding(tree);
        if (targetTreeRecords.length > 0) {
          this.instancedTrees?.updateCellGroundHeights(
            "trees",
            (inst) => this.stagedTreeRecordHeights?.get(inst) ?? inst.groundHeight
          );
          for (const record of targetTreeRecords) this.stagedTreeRecordHeights?.delete(record);
          if (this.instancedTreeEffects?.size) {
            for (const active of this.instancedTreeEffects.values()) {
              if (!active.record || active.plant.root.destroyed || active.plant.root.pendingDestroy) continue;
              active.plant.groundHeight = active.record.groundHeight;
              const pos = active.plant.root.transform.position;
              if (Math.abs(pos.y - active.record.groundHeight) > 1e-6) {
                active.plant.root.transform.setPosition(pos.x, active.record.groundHeight, pos.z);
              }
            }
          }
        }
        for (const { key, cell } of targetCells) {
          if (cell.records) {
            for (const record of cell.records) {
              if (record.stagedGroundHeight !== undefined) {
                record.groundHeight = record.stagedGroundHeight;
                record.stagedGroundHeight = undefined;
              }
            }
            if (cell.instancedRecords?.length) {
              const heightByInstanced = new Map<InstancedUnderstoryRecord, number>();
              for (const record of cell.records) {
                if (record.instanced) heightByInstanced.set(record.instanced, record.groundHeight);
              }
              this.instancedUnderstory?.updateCellGroundHeights(
                key,
                (inst) => heightByInstanced.get(inst) ?? inst.groundHeight
              );
            }
          }
          for (const plant of cell.plants) commitPlantGrounding(plant);
          if (cell.stoneColliders?.length) {
            let moved = false;
            for (const entry of cell.stoneColliders) {
              const nextY = entry.record.groundHeight;
              if (Math.abs(nextY - entry.obstacle.bottom) > 1e-6) {
                const height = entry.obstacle.top - entry.obstacle.bottom;
                entry.obstacle.bottom = nextY;
                entry.obstacle.top = nextY + height;
                if (entry.colliderEntity && !entry.colliderEntity.destroyed) {
                  entry.colliderEntity.transform.setPosition(entry.obstacle.x, nextY, entry.obstacle.z);
                }
                moved = true;
              }
            }
            if (moved) this.notifyStoneObstacles(key, cell);
          }
        }
        targetTrees.length = 0;
        targetTreeRecords.length = 0;
        targetCells.length = 0;
        this.lodMembershipDirty = true;
        this.materializeCamX = NaN;
        this.groundingFields = fields;
        this.rockGround = rockGround;
        this.preparedGroundingFields = undefined;
        this.preparedRockGround = undefined;
        consumed = true;
      },
      discard: () => {
        if (consumed) return;
        for (const record of targetTreeRecords) this.stagedTreeRecordHeights?.delete(record);
        for (const { cell } of targetCells) {
          if (cell.records) for (const record of cell.records) record.stagedGroundHeight = undefined;
        }
        targetTrees.length = 0;
        targetTreeRecords.length = 0;
        targetCells.length = 0;
        this.preparedGroundingFields = undefined;
        this.preparedRockGround = undefined;
        consumed = true;
      }
    };
  }
  private lodDistanceScale = 1;
  /** Applies debug Mesh LOD toggle & distance scale to instanced trees and understory shrubs/stones. */
  setLodTuning(tuning: { readonly enabled: boolean; readonly distanceScale: number }): void {
    if (this.disposed) return;
    const enabledChanged = this.lodEnabled !== tuning.enabled;
    this.lodEnabled = tuning.enabled;
    this.lodDistanceScale = tuning.distanceScale;
    this.instancedTrees?.setLodTuning(tuning.enabled, tuning.distanceScale);
    this.instancedUnderstory?.setLodTuning(tuning.enabled, tuning.distanceScale);
    for (const tree of this.trees) tree.lod.setTuning(tuning);
    for (const cell of this.cells.values()) {
      for (const plant of cell.plants) plant.lod.setTuning(tuning);
    }
    if (enabledChanged) {
      this.streamX = NaN;
      this.streamZ = NaN;
      this.materializeCamX = NaN;
      this.updateDetailStreaming();
    }
  }
  getLodTuning(): { enabled: boolean; distanceScale: number } {
    return { enabled: this.lodEnabled, distanceScale: this.lodDistanceScale };
  }
  /** LOD visibility stays renderer-owned; descriptor identities survive every LOD transition. */
  visitPickBatches(visitor: SeedWorldPickVisitor): void {
    if (this.disposed) return;
    for (const tree of this.trees) visitPlantPickBatches(tree, visitor);
    if (this.instancedTreeEffects) {
      for (const active of this.instancedTreeEffects.values()) {
        if (active.record) visitPlantPickBatches(active.plant, visitor);
      }
    }
    this.instancedTrees?.visitPickBatches(visitor);
    for (const cell of this.cells.values()) for (const plant of cell.plants) visitPlantPickBatches(plant, visitor);
    this.instancedUnderstory?.visitPickBatches(visitor);
  }
  getAuthoringSnapshot() {
    return {
      trees: [
        ...this.trees.map((plant) => ({
          ...plant.instance,
          position: [plant.instance.position[0], plant.root.transform.position.y, plant.instance.position[2]] as [
            number,
            number,
            number
          ]
        })),
        ...(this.treeRecords ?? []).map((record) => ({
          ...record.instance,
          position: [record.instance.position[0], record.groundHeight, record.instance.position[2]] as [
            number,
            number,
            number
          ]
        }))
      ],
      authoredPlantIds: (this.plan.authoredResources ?? [])
        .filter(
          (resource) =>
            resource.resourceType === "vegetation-brush" &&
            ["tree", "shrub", "flower"].includes(resource.properties.category)
        )
        .map((resource) => resource.resourceId),
      flowers: this.plan.flowerRegions ?? [],
      seed: this.plan.parameters.seed
    };
  }
  getDiagnostics() {
    const layers: Record<string, number> = {};
    const flowerAssets: Record<string, number> = {};
    const allTreeInstances: LandscapePlantInstance[] = [
      ...this.trees.map((tree) => tree.instance),
      ...(this.treeRecords ?? []).map((record) => record.instance)
    ];
    if (!this.treeRegions) {
      this.treeRegions = {};
      const speciesAt = createNaturalTreeSpeciesRegions(this.plan.parameters.seed);
      const groups = new Map(PLANT_TREE_SPECIES.map((species) => [species.assetId, species.speciesGroup]));
      for (const instance of allTreeInstances) {
        if (instance.layerId !== "乔木") continue;
        const region = speciesAt([instance.position[0], instance.position[2]], instance.id);
        const entry = (this.treeRegions[region.regionId] ??= {
          dominantGroup: region.dominantGroup,
          species: {},
          interior: 0,
          interiorOtherSpecies: 0,
          boundary: 0
        });
        entry.species[instance.assetId] = (entry.species[instance.assetId] ?? 0) + 1;
        if (region.secondaryWeight > 0) entry.boundary++;
        else {
          entry.interior++;
          if (groups.get(instance.assetId) !== region.dominantGroup) entry.interiorOtherSpecies++;
        }
      }
    }
    const treeSpecies: Record<string, number> = {};
    for (const instance of allTreeInstances) {
      layers[instance.layerId] = (layers[instance.layerId] ?? 0) + 1;
      if (instance.layerId === "乔木") treeSpecies[instance.assetId] = (treeSpecies[instance.assetId] ?? 0) + 1;
    }
    // Actual renderer inputs, before lighting/season. This also covers source-part and explicit material colours.
    const foliageColors = this.foliageColors ?? {};
    const barkColors = this.foliageColors ? this.barkColors! : {};
    const accumulateColor = (instance: LandscapePlantInstance, role: "foliage" | "bark", colorValues: Vector4[]) => {
      if (!colorValues.length) return;
      const gain = instance.appearance?.[role]?.brightness ?? 1;
      const colors = role === "foliage" ? foliageColors : barkColors;
      const entry = (colors[instance.assetId] ??= {
        plants: 0,
        brightness: [gain, gain],
        rendererLuminance: [Infinity, -Infinity],
        chromaticity: [
          [Infinity, -Infinity],
          [Infinity, -Infinity],
          [Infinity, -Infinity]
        ]
      });
      entry.plants++;
      entry.brightness[0] = Math.min(entry.brightness[0], gain);
      entry.brightness[1] = Math.max(entry.brightness[1], gain);
      for (const color of colorValues) {
        const luminance = color.x * 0.2126 + color.y * 0.7152 + color.z * 0.0722;
        entry.rendererLuminance[0] = Math.min(entry.rendererLuminance[0], luminance);
        entry.rendererLuminance[1] = Math.max(entry.rendererLuminance[1], luminance);
        for (const [axis, value] of [color.x, color.y, color.z].entries()) {
          const normalized = luminance > 0 ? value / luminance : 0;
          entry.chromaticity[axis][0] = Math.min(entry.chromaticity[axis][0], normalized);
          entry.chromaticity[axis][1] = Math.max(entry.chromaticity[axis][1], normalized);
        }
      }
    };
    const recordPlantColors = (plant: Plant, role: "foliage" | "bark") => {
      const renderers = role === "foliage" ? plant.foliageRenderers : plant.barkRenderers;
      if (!renderers.length) return;
      accumulateColor(
        plant.instance,
        role,
        renderers.map(
          (renderer) =>
            (role === "foliage" ? renderer.shaderData.getVector4("renderer_ProceduralTreeLeafColor") : undefined) ??
            renderer.shaderData.getVector4("renderer_AssetAssemblyColor")
        )
      );
    };
    const recordInstanceColors = (instance: LandscapePlantInstance, role: "foliage" | "bark") => {
      if (role === "foliage" && PLANT_GROUND_COVER_VARIATIONS.has(instance.assetId)) return;
      const specimen = this.sourceForPlant(instance, 0);
      if (!specimen) return;
      const matched = specimen.rendererBindings.filter((binding) => {
        const matRole = PLANT_SPECIES_MATERIALS[instance.assetId]?.[binding.materialId]?.role;
        return role === "foliage" ? matRole === "leaf" || matRole === "shrub" : matRole === "bark";
      });
      if (!matched.length) return;
      accumulateColor(
        instance,
        role,
        matched.map((binding) => this.plantColor(instance, binding))
      );
    };
    if (!this.foliageColors) {
      for (const tree of this.trees) {
        recordPlantColors(tree, "foliage");
        recordPlantColors(tree, "bark");
      }
      for (const record of this.treeRecords ?? []) {
        recordInstanceColors(record.instance, "foliage");
        recordInstanceColors(record.instance, "bark");
      }
      for (const cell of this.cells.values()) {
        if (cell.records) {
          for (const rec of cell.records) {
            if (rec.plant) {
              recordPlantColors(rec.plant, "foliage");
              recordPlantColors(rec.plant, "bark");
            } else {
              recordInstanceColors(rec.instance, "foliage");
              recordInstanceColors(rec.instance, "bark");
            }
          }
        } else {
          for (const plant of cell.plants) {
            recordPlantColors(plant, "foliage");
            recordPlantColors(plant, "bark");
          }
        }
      }
      // Material colours are immutable for this publication; only streamed residency changes this summary.
      this.foliageColors = foliageColors;
      this.barkColors = barkColors;
    }
    const companionRocks = {
      representation: "procedural",
      meshLods: 1,
      sources: this.rockSources?.specimenCount ?? 0,
      count: 0,
      residentTriangles: 0,
      activeTriangles: 0
    };
    const companionGroups: Record<string, Record<string, number>> = {};
    const speciesSizes: Record<string, { count: number; scaleY: [number, number]; heightM: [number, number] }> = {};
    const recordDiagnosticsItem = (
      instance: LandscapePlantInstance,
      plant?: Plant,
      instanced?: InstancedUnderstoryRecord
    ) => {
      const rockSpec = this.rockSources?.forInstance(instance);
      if (rockSpec) {
        companionRocks.count++;
        if (plant) {
          for (const { renderer } of plant.pickBatches) {
            const triangles = renderer.mesh?.subMeshes.reduce((sum, mesh) => sum + mesh.count / 3, 0) ?? 0;
            companionRocks.residentTriangles += triangles;
            if (renderer.enabled && renderer.entity.isActiveInHierarchy) companionRocks.activeTriangles += triangles;
          }
        } else {
          for (const binding of rockSpec.rendererBindings) {
            const triangles = binding.renderer.mesh?.subMeshes.reduce((sum, mesh) => sum + mesh.count / 3, 0) ?? 0;
            companionRocks.residentTriangles += triangles;
          }
          if (instanced && instanced.assignedLod >= 0) {
            const activeLod = instanced.lods[instanced.assignedLod];
            if (activeLod) {
              for (const part of activeLod.parts) {
                companionRocks.activeTriangles +=
                  part.bucketSpec.mesh.subMeshes.reduce((sum, mesh) => sum + mesh.count / 3, 0) ?? 0;
              }
            }
          }
        }
      }
      if (instance.companionAnchorId) {
        const counts = (companionGroups[instance.companionAnchorId] ??= {});
        counts[instance.layerId] = (counts[instance.layerId] ?? 0) + 1;
      }
      if (instance.layerId === "零星野花") flowerAssets[instance.assetId] = (flowerAssets[instance.assetId] ?? 0) + 1;
      const scale = plant
          ? plant.root.transform.scale.y
          : rockSpec
            ? instance.scale
            : (instance.scaleAxes?.[1] ?? instance.scale),
        bounds = this.assetBounds(instance.assetId);
      const height = (bounds.max[1] - bounds.min[1]) * scale;
      const size = (speciesSizes[instance.assetId] ??= {
        count: 0,
        scaleY: [scale, scale],
        heightM: [height, height]
      });
      size.count++;
      size.scaleY[0] = Math.min(size.scaleY[0], scale);
      size.scaleY[1] = Math.max(size.scaleY[1], scale);
      size.heightM[0] = Math.min(size.heightM[0], height);
      size.heightM[1] = Math.max(size.heightM[1], height);
    };
    for (const cell of this.cells.values()) {
      if (cell.records) {
        for (const rec of cell.records) recordDiagnosticsItem(rec.instance, rec.plant, rec.instanced);
      } else {
        for (const plant of cell.plants) recordDiagnosticsItem(plant.instance, plant);
      }
    }
    for (const cell of this.cells.values())
      for (const [key, count] of Object.entries(cell.counts)) layers[key] = (layers[key] ?? 0) + count;
    const flowers = { sampling: "single-pass-field", placed: 0, attempts: 0, rejected: {} as Record<string, number> };
    for (const cell of this.cells.values()) {
      const decoration = cell.decorations?.["零星野花"];
      if (!decoration) continue;
      flowers.placed += decoration.placed;
      flowers.attempts += decoration.attempts;
      for (const [reason, count] of Object.entries(decoration.rejected))
        flowers.rejected[reason] = (flowers.rejected[reason] ?? 0) + count;
    }
    const composition = this.presentation
      ? {
          subjectId: this.presentation.focus.objectId,
          kind: this.presentation.focus.kind,
          visibilityTargets: this.presentation.focus.visibility.length,
          visibilityRejected: [...this.cells.values()].reduce((sum, cell) => sum + cell.visibilityRejected, 0)
        }
      : undefined;
    return {
      mode: "natural-meadow",
      composition,
      flowerPopulation: flowers,
      flowerAssets,
      treeSpecies,
      treeRegions: this.treeRegions,
      trees: layers.乔木 ?? 0,
      residentCells: this.cells.size,
      layers,
      treeSizing: "species-proportions",
      ecology: this.plan.naturalVegetation?.world,
      plantSizes: this.plan.naturalVegetation?.plantSizes,
      speciesSizes,
      foliageColors,
      barkColors,
      groundCoverColors: { source: "grass-field", shading: "plant", brightness: this.groundCoverBrightness },
      companionGroups,
      companionRocks,
      assets: [...(this.sources[0]?.keys() ?? [])],
      materialParameters: this.materialParameters,
      shadows: {
        trees: SEED_WORLD_POPULATION_RUNTIME_PROFILE.tree.shadows,
        shrubs: SEED_WORLD_POPULATION_RUNTIME_PROFILE.shrub.shadows,
        ground: SEED_WORLD_POPULATION_RUNTIME_PROFILE.shadows
      },
      error: this.error
    };
  }
  private playPlantEffect(
    plant: Plant,
    kind: "enter" | "exit" | "update",
    onComplete?: () => void,
    onSettled?: () => void
  ): void {
    this.abortPlantEffect(plant);
    if (this.disposed || plant.root.destroyed || plant.root.pendingDestroy) {
      onComplete?.();
      onSettled?.();
      return;
    }
    const controller = new AbortController();
    this.plantEffects.set(plant, controller);
    const play =
      kind === "enter"
        ? playAssetEntranceEffect([plant.root], { durationMs: 1350, signal: controller.signal, onComplete })
        : kind === "exit"
          ? playAssetExitEffect([plant.root], { durationMs: 750, signal: controller.signal, onComplete })
          : playAssetUpdateEffect([plant.root], { durationMs: 850, signal: controller.signal, onComplete });
    void play
      .catch(() => {})
      .finally(() => {
        if (this.plantEffects.get(plant) === controller) this.plantEffects.delete(plant);
        onSettled?.();
      });
  }
  private abortPlantEffect(plant: Plant): void {
    const active = this.plantEffects.get(plant);
    if (!active) return;
    this.plantEffects.delete(plant);
    active.abort();
  }
  private playInstancedTreeEffect(
    instance: LandscapePlantInstance,
    groundHeight: number,
    kind: "enter" | "exit" | "update",
    record?: InstancedUnderstoryRecord
  ): boolean {
    if (this.disposed || !this.sources[0]?.has(instance.assetId)) return false;
    this.abortInstancedTreeEffect(instance.id);
    if (kind !== "exit" && this.groundExcluded(instance)) return false;
    const isTree = instance.layerId === "乔木";
    const tempPlant = this.plant(
      this.treeRoot,
      instance,
      isTree,
      this.groundingFields,
      this.preparedRockGround ?? this.rockGround,
      groundHeight
    );
    tempPlant.lod.setAuthoringVisible(true);
    const snapped = tempPlant.lod.snapToCurrentLod(this.time);
    if (snapped.rendererSets.length === 0) {
      destroyTree(tempPlant.root);
      return false;
    }
    if (record) {
      record.excluded = true;
      this.instancedTrees?.markMembershipDirty();
    }
    const entry = { plant: tempPlant, record };
    this.instancedTreeEffects.set(instance.id, entry);
    const cleanup = () => {
      if (this.instancedTreeEffects.get(instance.id) !== entry) return;
      this.instancedTreeEffects.delete(instance.id);
      if (record && !this.disposed) {
        record.excluded = this.groundExcluded(record.instance);
        this.instancedTrees?.markMembershipDirty();
      }
      if (!tempPlant.root.destroyed && !tempPlant.root.pendingDestroy) {
        destroyTree(tempPlant.root);
      }
    };
    this.playPlantEffect(tempPlant, kind, cleanup, cleanup);
    return true;
  }
  private abortInstancedTreeEffect(instanceId: string, restoreRecord = true): void {
    const active = this.instancedTreeEffects?.get(instanceId);
    if (!active) return;
    this.instancedTreeEffects.delete(instanceId);
    this.abortPlantEffect(active.plant);
    if (restoreRecord && active.record && !this.disposed) {
      active.record.excluded = this.groundExcluded(active.record.instance);
      this.instancedTrees?.markMembershipDirty();
    }
    if (!active.plant.root.destroyed && !active.plant.root.pendingDestroy) {
      destroyTree(active.plant.root);
    }
  }
  private abortAllInstancedTreeEffects(restoreRecords = true): void {
    if (!this.instancedTreeEffects?.size) return;
    for (const id of [...this.instancedTreeEffects.keys()]) {
      this.abortInstancedTreeEffect(id, restoreRecords);
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortAllInstancedTreeEffects(false);
    for (const controller of this.plantEffects.values()) controller.abort();
    this.plantEffects.clear();
    this.groundingTargetTrees.length = 0;
    this.groundingTargetTreeRecords.length = 0;
    this.groundingTargetCells.length = 0;
    this.instancedTrees?.dispose();
    this.instancedUnderstory?.dispose();
    destroyTree(this.treeRoot);
    destroyTree(this.detailRoot);
    for (const key of [...this.publishedStoneObstacleKeys]) this.notifyStoneObstacles(key, undefined);
    this.stoneObstacleListeners.clear();
    this.cells.clear();
    this.trees.length = 0;
    this.treePool.clear();
    if (this.treeRecords) this.treeRecords.length = 0;
    this.treeRecordPool?.clear();
    if (this.pendingCells) this.pendingCells.length = 0;
    this.lodCells?.replaceEntries([]);
    this.pendingAddedLodEntries.clear();
    this.pendingRemovedLodEntries.clear();
    this.groundExclusions.clear();
    this.metadataSources.clear();
    this.loadedProceduralIds.clear();
    for (const library of this.libraries) library.destroy();
    for (const release of this.releaseGrassAppearance) release();
    this.releaseGrassAppearance.length = 0;
    this.grassMaterials.clear();
    for (const variants of this.groundCoverMaterials.values())
      for (const material of variants.values()) material.destroy();
    this.groundCoverMaterials.clear();
    this.catalogSources?.destroy();
    this.materials?.destroy();
    this.rockSources?.dispose();
    this.resourceRoot.destroy();
  }
}

/** Convert the authored planting plane to the same scaled source space as its LOD0 bounds. */
export function planningNaturalPlantGroundingOffset(
  source: Pick<Source, "entry" | "bounds" | "kind">,
  plantingHeightM?: number
): number {
  if (source.kind === "stone" || plantingHeightM === undefined) return 0;
  return (
    source.bounds.min[1] -
    plantingHeightM * VEGETATION_AUTHORING_REFERENCE_SCALE * (source.entry.instanceScale?.[1] ?? 1)
  );
}

/** Every rendered LOD shares the canonical LOD0 planting origin; changing LOD never replants it. */
export function planningNaturalPlantOrigin(source: Pick<Source, "bounds" | "kind">, groundingOffset = 0): Matrix {
  const origin = new Matrix(),
    b = source.bounds;
  origin.elements[12] = -(b.min[0] + b.max[0]) / 2;
  origin.elements[13] = source.kind === "stone" ? 0 : -b.min[1] + groundingOffset;
  origin.elements[14] = -(b.min[2] + b.max[2]) / 2;
  return origin;
}
function naturalPlantGroundHeight(
  fields: SeedWorldFields,
  instance: LandscapePlantInstance,
  source?: Source,
  rockGround?: ReturnType<typeof rockFormationGround>
): number {
  const sample = (x: number, z: number) => {
    const terrain = sampleSeedWorldHeight(fields, x, z);
    return terrain === undefined ? undefined : (rockGround?.(x, z, terrain) ?? terrain);
  };
  let height = sample(instance.position[0], instance.position[2]) ?? instance.position[1];
  if (source?.kind === "stone" && !source.variantStone) {
    const scale = instance.scaleAxes ?? [instance.scale, instance.scale, instance.scale];
    const halfX = ((source.bounds.max[0] - source.bounds.min[0]) * scale[0]) / 2;
    const halfZ = ((source.bounds.max[2] - source.bounds.min[2]) * scale[2]) / 2;
    const yaw = (instance.yaw * Math.PI) / 180,
      cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    // Ground the actual rotated footprint at its lowest corner, matching published solids.
    for (const x of [-halfX, halfX])
      for (const z of [-halfZ, halfZ]) {
        const y = sample(instance.position[0] + x * cos + z * sin, instance.position[2] - x * sin + z * cos);
        if (y === undefined || !Number.isFinite(y)) throw new Error(`Invalid companion stone ground: ${instance.id}`);
        height = Math.min(height!, y);
      }
  }
  if (height === undefined || !Number.isFinite(height)) throw new Error(`Invalid native plant ground: ${instance.id}`);
  return height;
}
function sameVec3Tuple(a?: readonly [number, number, number], b?: readonly [number, number, number]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function samePlantColorSample(a?: PlantColorSample, b?: PlantColorSample): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.brightness !== b.brightness) return false;
  if (a.tint === b.tint) return true;
  if (!a.tint || !b.tint) return false;
  return a.tint.influence === b.tint.influence && sameVec3Tuple(a.tint.color, b.tint.color);
}

function samePlantAppearance(a?: PlantAppearanceSample, b?: PlantAppearanceSample): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return samePlantColorSample(a.foliage, b.foliage) && samePlantColorSample(a.bark, b.bark);
}

function sameLandscapePlantInstance(a: LandscapePlantInstance, b: LandscapePlantInstance): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.assetId === b.assetId &&
    a.layerId === b.layerId &&
    a.clusterId === b.clusterId &&
    a.scopeId === b.scopeId &&
    a.companionAnchorId === b.companionAnchorId &&
    a.yaw === b.yaw &&
    a.scale === b.scale &&
    a.radius === b.radius &&
    a.height === b.height &&
    a.groundingOffset === b.groundingOffset &&
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2] &&
    sameVec3Tuple(a.scaleAxes, b.scaleAxes) &&
    samePlantAppearance(a.appearance, b.appearance)
  );
}

function sameCompanionAnchor(a?: VegetationCompanionAnchor, b?: VegetationCompanionAnchor): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.layerId === b.layerId &&
    a.radius === b.radius &&
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2]
  );
}

function sameFlowerRegion(a?: FlowerRegion, b?: FlowerRegion): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.id !== b.id ||
    a.ownerId !== b.ownerId ||
    Boolean(a.authored) !== Boolean(b.authored) ||
    a.areaM2 !== b.areaM2 ||
    a.eligibleAreaM2 !== b.eligibleAreaM2 ||
    a.config.coverage !== b.config.coverage ||
    a.config.densityPerM2 !== b.config.densityPerM2 ||
    a.config.patchSizeM !== b.config.patchSizeM ||
    a.config.maxSlopeDegrees !== b.config.maxSlopeDegrees ||
    a.outlines.length !== b.outlines.length ||
    a.outline.length !== b.outline.length
  ) {
    return false;
  }
  for (let i = 0; i < a.outline.length; i++) {
    if (a.outline[i]!.x !== b.outline[i]!.x || a.outline[i]!.z !== b.outline[i]!.z) return false;
  }
  for (let r = 0; r < a.outlines.length; r++) {
    const ra = a.outlines[r]!,
      rb = b.outlines[r]!;
    if (ra.length !== rb.length) return false;
    for (let i = 0; i < ra.length; i++) {
      if (ra[i]!.x !== rb[i]!.x || ra[i]!.z !== rb[i]!.z) return false;
    }
  }
  const wa = a.config.assetWeights;
  const wb = b.config.assetWeights;
  if (wa === wb) return true;
  if (!wa || !wb) return false;
  const keysA = Object.keys(wa);
  const keysB = Object.keys(wb);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if ((wa as Record<string, unknown>)[k] !== (wb as Record<string, unknown>)[k]) return false;
  }
  return true;
}

function isRelevantWoodyAreaResource(resource: PlanningResource): boolean {
  if (resource.resourceType === "object-removal") return true;
  return (
    resource.resourceType === "vegetation-brush" &&
    resource.properties.distributionKind !== "single" &&
    (resource.properties.category === "tree" || resource.properties.category === "shrub")
  );
}

function sameWoodyAreaAuthoring(before?: readonly PlanningResource[], after?: readonly PlanningResource[]): boolean {
  if (before === after) return true;
  const listA = (before ?? []).filter(isRelevantWoodyAreaResource);
  const listB = (after ?? []).filter(isRelevantWoodyAreaResource);
  if (listA.length !== listB.length) return false;
  if (listA.length === 0) return true;
  // Compare only when there is at least one area/removal resource; order-independent by resourceId.
  const mapA = new Map(listA.map((r) => [r.resourceId, r]));
  if (mapA.size !== listB.length) return false;
  for (const rb of listB) {
    const ra = mapA.get(rb.resourceId);
    if (!ra) return false;
    if (ra === rb) continue;
    if (ra.resourceType !== rb.resourceType) return false;
    if (ra.resourceType === "object-removal" && rb.resourceType === "object-removal") {
      if (ra.properties.objectId !== rb.properties.objectId) return false;
      continue;
    }
    if (ra.resourceType === "vegetation-brush" && rb.resourceType === "vegetation-brush") {
      const pa = ra.properties,
        pb = rb.properties;
      if (
        pa.category !== pb.category ||
        pa.plantKind !== pb.plantKind ||
        pa.distributionKind !== pb.distributionKind ||
        pa.x !== pb.x ||
        pa.z !== pb.z ||
        pa.radiusMetres !== pb.radiusMetres ||
        pa.densityScale !== pb.densityScale ||
        pa.requestedPlantCount !== pb.requestedPlantCount ||
        pa.seed !== pb.seed
      ) {
        return false;
      }
    }
  }
  return true;
}

function applyPlantRendererColor(renderer: MeshRenderer, color: Vector4, proceduralLeaf: boolean): void {
  renderer.shaderData.setVector4("renderer_AssetAssemblyColor", color);
  if (proceduralLeaf) renderer.shaderData.setVector4("renderer_ProceduralTreeLeafColor", color);
}
function commitPlantGrounding(plant: Plant): void {
  plant.root.transform.setPosition(plant.instance.position[0], plant.groundHeight, plant.instance.position[2]);
  for (const grassRoot of plant.grassRootPositions) grassRoot.y = plant.groundHeight;
}
function visitPlantPickBatches(plant: Plant, visitor: SeedWorldPickVisitor): void {
  for (const batch of plant.pickBatches)
    if (batch.renderer.enabled && batch.renderer.entity.isActiveInHierarchy) visitor(batch);
}
function boundsDiffer(a: Source["bounds"], b: Source["bounds"]): boolean {
  return (
    Math.abs(a.min[0] - b.min[0]) > 1e-4 ||
    Math.abs(a.min[1] - b.min[1]) > 1e-4 ||
    Math.abs(a.min[2] - b.min[2]) > 1e-4 ||
    Math.abs(a.max[0] - b.max[0]) > 1e-4 ||
    Math.abs(a.max[1] - b.max[1]) > 1e-4 ||
    Math.abs(a.max[2] - b.max[2]) > 1e-4
  );
}
function destroyTree(root: Entity): void {
  for (let i = root.children.length - 1; i >= 0; i--) destroyTree(root.children[i]);
  root.destroy();
}

/** Same expected footprint/coverage conversion as Asset Assembly's native grass mode. */
export function planningNaturalGrassDensity(library: AssetAssemblySourceLibrary): number {
  const binding = library.grass.lods[0].renderer,
    bounds = new BoundingBox();
  BoundingBox.transform(binding.mesh.bounds, binding.localMatrix, bounds);
  const width = bounds.max.x - bounds.min.x,
    depth = bounds.max.z - bounds.min.z;
  const scale = getSeedWorldAssetPlacementProfile("grass").roleScale.field!;
  const area = landscapeGrassPaletteArea(
    [
      {
        assetId: library.grass.id,
        weight: 1,
        horizontalVariation: [DETAIL_HORIZONTAL_SCALE_VARIATION_MINIMUM, DETAIL_HORIZONTAL_SCALE_VARIATION_MAXIMUM]
      }
    ],
    [scale.minimum, scale.maximum],
    [
      {
        id: library.grass.id,
        height: bounds.max.y - bounds.min.y,
        radius: Math.hypot(width, depth) / 2,
        footprintArea: width * depth
      }
    ]
  );
  return -Math.log(1 - LANDSCAPE_GRASS_COVERAGE) / area;
}

/** Pre-fit each selected stone to the authored placement envelope once for all cells. */
async function createCompanionRockSources(
  parent: Entity,
  placements: readonly AtomicAssemblyPlacement[],
  plan: IslandPlan,
  settings: RockFormationSettings,
  signal: AbortSignal
) {
  const pools = rockVariantPools(plan);
  if (!pools || !placements.length) return undefined;
  const seed = plan.parameters.seed;
  const [assets] = await Promise.all([
    Promise.all(
      pools.stones.map(async (entry) => {
        const asset = await prepareRockVariant(parent.engine, entry);
        await prepareRockLodMeshes(parent.engine, asset);
        return asset;
      })
    ),
    prepareRockLodDither(parent.engine)
  ]);
  signal.throwIfAborted();
  const root = parent.createChild("Companion rock sources");
  root.isActive = false;
  const materials: PBRMaterial[] = [];
  const releases: (() => void)[] = [];
  const sources = new Map<string, Source>();
  const variants = new Map<string, Source[][]>();
  const dispose = () => {
    root.destroy();
    for (const material of materials) material.destroy(true);
    for (const release of releases) release();
  };
  const stoneBoost = WORLD_TEMPLATE_ART[plan.parameters.worldTemplate?.id ?? ""]?.stoneBoost ?? 1;
  const effectiveRockColor = (value: RockColorBlend): RockColorBlend =>
    stoneBoost === 1
      ? value
      : {
          color: value.color.map((channel) =>
            Math.max(0, Math.min(5.2, channel * stoneBoost))
          ) as RockColorBlend["color"]
        };
  try {
    const meshes = assets.map((asset) => {
      materials.push(createRockVariantMaterial(parent.engine, asset, effectiveRockColor(settings.colorBlend)));
      const lease = acquireRockVariantMesh(parent.engine, asset);
      releases.push(lease.release);
      const [middle, far] = rockLodMeshes(asset) ?? [];
      return [lease.mesh, middle, far].filter((mesh) => mesh !== undefined);
    });
    for (const placement of placements) {
      const { id, bounds } = placement;
      const entry = { id, category: "Rocks" as const };
      const { min, max } = bounds;
      const size: V3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
      const job: RockFormationJob = {
        id,
        seed: hashSeed(seed, id),
        origin: [(min[0] + max[0]) / 2, 0, (min[2] + max[2]) / 2],
        guides: [
          {
            id,
            ownerId: id,
            center: [0, size[1] / 2, 0],
            size,
            axes: [
              [1, 0, 0],
              [0, 1, 0],
              [0, 0, 1]
            ]
          }
        ]
      };
      const source = {
        entry,
        bounds,
        kind: "stone" as const,
        variantStone: true as const
      };
      sources.set(id, { ...source, rendererBindings: [] });
      variants.set(
        id,
        assets.map((asset, index) => {
          const fit = rockVariantFit(job, asset);
          const fitXScale = Math.hypot(fit[0], fit[2]) || 1;
          const fitZScale = Math.hypot(fit[8], fit[10]) || 1;
          const fitYScale = fit[5] || 1;
          const stoneFittedSize: readonly [number, number, number] = [
            (asset.bounds[1][0] - asset.bounds[0][0]) * fitXScale,
            (asset.bounds[1][1] - asset.bounds[0][1]) * fitYScale * (1 - asset.groundInset),
            (asset.bounds[1][2] - asset.bounds[0][2]) * fitZScale
          ];
          const matrix = new Matrix();
          matrix.elements.set(fit);
          matrix.elements[12] += job.origin[0];
          matrix.elements[14] += job.origin[2];
          const levels = meshes[index];
          const cutoff = placement.cullScreenHeight / SEED_WORLD_SURFACE_DETAIL_TERMINAL_DISTANCE_MULTIPLIER;
          const thresholds =
            levels.length === 1 ? [cutoff] : rockLodScreenHeights([1, 0.5, cutoff].slice(3 - levels.length));
          return levels.map((mesh) => {
            const entity = root.createChild(asset.id);
            entity.transform.localMatrix = matrix;
            const renderer = entity.addComponent(MeshRenderer);
            renderer.mesh = mesh;
            renderer.setMaterial(materials[index]);
            renderer.shaderData.setVector4("renderer_AssetAssemblyColor", new Vector4(1, 1, 1, 1));
            return {
              ...source,
              stoneFittedSize,
              transitionHeights: thresholds,
              rendererBindings: [{ renderer, materialId: "surface" }]
            };
          });
        })
      );
    }
    return {
      root,
      sources,
      specimenCount: assets.length,
      forInstance(instance: Pick<LandscapePlantInstance, "id" | "assetId">, level = 0) {
        return pickRockVariant(variants.get(instance.assetId) ?? [], hashSeed(seed, instance.id))?.[level];
      },
      setColorBlend(value: RockColorBlend) {
        const effective = effectiveRockColor(value);
        for (const material of materials) setRockColorBlend(material, effective);
      },
      dispose
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
