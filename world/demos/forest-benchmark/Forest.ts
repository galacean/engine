import { makeTimer } from "../tree-billboard/Benchmark";
import {
  type Camera,
  type Entity,
  Matrix,
  type ModelMesh,
  ShaderPropertyType,
  type Texture,
  Vector4,
  type WebGLEngine
} from "@galacean/engine";
import { registerTerrainProjectResources } from "@galacean/engine-terrain/terrain/loader/TerrainSceneLoader";
import {
  PLANT_SPECIES_CATALOG,
  PLANT_SPECIES_MATERIALS
} from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesCatalog";
import {
  plantSpeciesResourceUrl,
  useProjectPlantResources
} from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesResources";
import {
  createProceduralPlantLoadCache,
  ProceduralPlantLibraryRuntime
} from "@galacean/engine-vegetation/asset-assembly/ProceduralPlantLibraryRuntime";
import { loadProceduralPlantMaterialBindings } from "@galacean/engine-vegetation/asset-assembly/ProceduralPlantMaterialBindings";
import { SEED_WORLD_PRODUCTION_ASSET_CATALOG } from "@galacean/engine-vegetation/asset-assembly/SeedWorldProductionAssetCatalog";
import { PlantSpeciesSources } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesSources";
import { varyPlantColor } from "@galacean/engine-vegetation/world/VegetationColorVariation";
import { generateLayout, type TreePlacement, type ForestAppearance } from "./ForestLayout";
import { registerPlantProjectAssets } from "@galacean/engine-world-planning/integrations/vegetation/PlantProjectFormats";
import { preparePlanningPopulationResources } from "@galacean/engine-world-planning/spatial/runtime/PlanningPopulationRuntime";
import {
  buildInstancedUnderstoryRecord,
  type CollapsedUnderstoryLevel,
  type InstancedUnderstoryRecord,
  NaturalUnderstoryInstancedPool
} from "@galacean/engine-world-planning/spatial/runtime/NaturalUnderstoryInstancedPool";
import { planningNaturalPlantOrigin } from "@galacean/engine-world-planning/spatial/runtime/PlanningNaturalVegetationRuntime";
import {
  resolveSeedWorldTreeTransitionHeights,
  SEED_WORLD_TREE_SOURCE_LOD_INDICES
} from "@galacean/engine-world-planning/world/SeedWorldRuntimeLodProfile";

import {
  bakeTreeAtlas,
  bindBillboardAtlas,
  billboardTextureMemory,
  compressBillboardAtlas,
  compressBillboardSurface
} from "../tree-billboard/Billboard";
import { createOctahedral } from "../tree-billboard/Octahedral";
import { BILLBOARD_VIEWS } from "../tree-billboard/BillboardViews";
import { OCTAHEDRAL_AXIS, octahedralGridSize } from "../tree-billboard/OctahedralViews";
import { createForestCard } from "./ForestCards";

export const ATLAS_TILE = 256;
export const OCTAHEDRAL_TILE = 128;
export const modeLabels = {
  billboard: "Billboard",
  octahedral: "Octahedral impostor",
  auto: "Mesh · automatic LOD",
  detail: "Mesh · highest LOD",
  low: "Mesh · lowest LOD"
} as const;
export type OrbitMode = keyof typeof modeLabels;
export type ForestMode = OrbitMode;

export async function loadBenchmarkTrees(owner: Entity, camera: Camera, species: readonly string[]) {
  const engine = owner.engine;
  registerPlantProjectAssets();
  await registerTerrainProjectResources(engine, SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl);
  useProjectPlantResources(engine);
  const { library } = await preparePlanningPopulationResources(engine);
  const assetIds = new Set(species);
  const materials = await loadProceduralPlantMaterialBindings(
    engine,
    library,
    plantSpeciesResourceUrl(PLANT_SPECIES_CATALOG.materialFile, engine),
    assetIds
  );
  const sharedCache = createProceduralPlantLoadCache();
  const sourceRoot = owner.createChild("Forest prototypes");
  sourceRoot.isActive = false;
  const libraries = await Promise.all(
    SEED_WORLD_TREE_SOURCE_LOD_INDICES.map((lod) =>
      ProceduralPlantLibraryRuntime.load({
        owner: sourceRoot,
        camera,
        lod,
        assetIds,
        sharedCache,
        indexUrl: plantSpeciesResourceUrl("plant-species.json", engine),
        materialForSlot: materials.materialForSlot,
        colorForSlot: materials.colorForSlot,
        normalMapped: true,
        populationOnly: true
      })
    )
  );
  const native = await PlantSpeciesSources.load(sourceRoot, SEED_WORLD_TREE_SOURCE_LOD_INDICES, assetIds);
  const sources = libraries.map((lib) => new Map(lib.getPlacementSources(true).map((s) => [s.entry.id, s])));
  const thresholds = resolveSeedWorldTreeTransitionHeights(
    library.treeRecipes[0].lodGroup.screenRelativeTransitionHeights
  );
  return species.map((id) => {
    const levels = sources.map((map, level) => {
      const specimen = map.get(id) ?? native.levels[level].get(id);
      if (!specimen) throw new Error(`Missing ${id} at tree LOD ${level}`);
      return {
        level,
        specimen,
        screenRelativeTransitionHeight: native.transitionHeights.get(id)?.[level] ?? thresholds[level],
        castShadows: true
      };
    });
    const source = levels[0].specimen;
    const { min, max } = source.bounds;
    const height = max[1] - min[1];
    const width = Math.max(max[0] - min[0], max[2] - min[2]);
    function baseColor(role: string): readonly [number, number, number] {
      const binding = source.rendererBindings.find(
        (part) => PLANT_SPECIES_MATERIALS[id]?.[part.materialId]?.role === role
      );
      const color = binding?.renderer.shaderData.getVector4("renderer_AssetAssemblyColor") ?? white;
      return [color.x, color.y, color.z];
    }
    return {
      id,
      height,
      width,
      size: Math.max(width, height),
      levels,
      origin: planningNaturalPlantOrigin(source),
      barkColor: baseColor("bark"),
      foliageColor: baseColor("leaf")
    };
  });
}

type BenchmarkTree = Awaited<ReturnType<typeof loadBenchmarkTrees>>[number];
const identity = new Matrix();
const white = new Vector4(1, 1, 1, 1);

function record(
  tree: BenchmarkTree,
  levels: readonly CollapsedUnderstoryLevel[],
  placement: TreePlacement,
  appearance?: ForestAppearance,
  billboardSource?: BenchmarkTree
) {
  const { i, x, z, yaw, gain } = placement;
  const height = tree.height * placement.height;
  const size = tree.size * Math.max(placement.height, placement.width);
  const widthScale = billboardSource ? (placement.width * tree.width) / billboardSource.width : placement.width;
  const heightScale = billboardSource ? height / billboardSource.height : placement.height;
  const result = buildInstancedUnderstoryRecord({
    instance: {
      id: `tree-${i}`,
      assetId: tree.id,
      layerId: "乔木",
      clusterId: "forest",
      position: [x, 0, z],
      yaw,
      scale: placement.height,
      height,
      radius: size / 2
    },
    groundHeight: 0,
    refYOffset: height / 2,
    worldSize: size,
    origin: billboardSource ? identity : tree.origin,
    appliedScale: [widthScale, heightScale, widthScale],
    levels,
    receiveShadows: true,
    interactionOccluder: false,
    pickId: undefined,
    excluded: false,
    resolveColor(binding) {
      if (billboardSource) {
        const [r, g, b] = varyPlantColor(tree.foliageColor, appearance?.foliage);
        return new Vector4(r * gain, g * gain, b * gain, 1);
      }
      const source = binding.renderer.shaderData.getVector4("renderer_AssetAssemblyColor") ?? white;
      const role = PLANT_SPECIES_MATERIALS[tree.id]?.[binding.materialId]?.role;
      if (!appearance) return white;
      const tint = role === "bark" ? appearance.bark : role === "leaf" ? appearance.foliage : undefined;
      const [r, g, b] = varyPlantColor([source.x, source.y, source.z], tint);
      return new Vector4(r * gain, g * gain, b * gain, source.w);
    },
    resolveOverrideMask: () => [0, 0, 0],
    isGrassMaterial: () => false
  });
  if (!appearance) return result;
  const bark = billboardSource && varyPlantColor(tree.barkColor, appearance.bark);
  return {
    ...result,
    lods: result.lods.map((lod) => ({
      ...lod,
      parts: lod.parts.map((p) => {
        if (!p.bucketSpec.usesGpuVariation) return p;
        if (bark) {
          // The card shader uses the production instance variation vector for its second tint.
          return {
            ...p,
            varX: bark[0] * gain,
            varY: bark[1] * gain,
            varZ: bark[2] * gain
          };
        }
        const woody = p.bucketSpec.macros.includes("RENDERER_PROCEDURAL_TREE_GPU_BRANCH_VARIATION");
        return {
          ...p,
          varX: woody ? appearance.branchLength : Math.max(1, appearance.branchLength),
          varY: appearance.leafDensity,
          varZ: appearance.leafSize,
          varW: appearance.branchDirection,
          branchX: appearance.branchCurvature,
          branchY: appearance.branchDensity
        };
      })
    }))
  };
}

function treeTextures(records: readonly InstancedUnderstoryRecord[]) {
  const textures = new Set<Texture>();
  const seen = new Set<string>();
  for (const record of records) {
    for (const lod of record.lods)
      for (const part of lod.parts) {
        const spec = part.bucketSpec;
        if (seen.has(spec.key)) continue;
        seen.add(spec.key);
        if (spec.gpuLeafFrame) textures.add(spec.gpuLeafFrame.texture);
        const data = spec.material.shaderData;
        for (const prop of data.getProperties()) {
          if (prop.types & ShaderPropertyType.Texture) {
            const tex = data.getTexture(prop);
            if (tex) textures.add(tex);
          }
          if (prop.types & ShaderPropertyType.TextureArray) {
            for (const tex of data.getTextureArray(prop) ?? []) if (tex) textures.add(tex);
          }
        }
      }
  }
  return Array.from(textures, (t) => ({ id: t.instanceId, name: t.name, bytes: t._memorySize }));
}

export async function createForest(
  owner: Entity,
  camera: Camera,
  seed: number,
  floatCapture: boolean,
  gl: WebGL2RenderingContext,
  gridSize = OCTAHEDRAL_AXIS,
  compressedAlbedo = false,
  compressedSurface = false
) {
  gridSize = octahedralGridSize(gridSize);
  const scene = owner.scene!;
  const layout = generateLayout(seed);
  const trees = await loadBenchmarkTrees(owner, camera, Object.keys(layout.modelCounts));
  const byId = new Map(trees.map((tree) => [tree.id, tree]));
  // Native recipe foliage carries the same pivot/rank attributes as the variation renderer.
  // Activate only controls supported by the actual vertex format of each authored part.
  for (const tree of trees)
    for (const level of tree.levels)
      for (const { renderer } of level.specimen.rendererBindings) {
        const attributes = (renderer.mesh as ModelMesh).vertexElements.map((e) => e.attribute);
        const leaves = renderer.shaderData
          .getMacros()
          .some((m) => m.name === "RENDERER_PROCEDURAL_TREE_GPU_LEAF_FRAME");
        const wood = attributes.includes("TREE_VARIATION_CENTER");
        if (
          attributes.includes("TREE_VARIATION_ROOT") &&
          attributes.includes("TREE_VARIATION_DATA") &&
          (leaves || wood)
        ) {
          renderer.shaderData.enableMacro("RENDERER_PROCEDURAL_TREE_GPU_VARIATION");
          if (wood && !leaves) renderer.shaderData.enableMacro("RENDERER_PROCEDURAL_TREE_GPU_BRANCH_VARIATION");
        }
      }
  const pool = new NaturalUnderstoryInstancedPool(owner, camera, "Benchmark forest", { shadowLodPolicy: "lowest" });
  const sourceRoot = owner.createChild("Billboard prototypes");
  sourceRoot.isActive = false;
  const speciesByModel = new Map(layout.appearances.map((a) => [a.assetId, a.speciesGroup]));
  const time = makeTimer(gl);
  async function captureSpecies(speciesGroup: string) {
    // One representative of typical height for every seed, independent of placement order.
    const models = trees
      .filter((tree) => speciesByModel.get(tree.id) === speciesGroup)
      .sort((a, b) => a.height - b.height || a.id.localeCompare(b.id, "en"));
    const tree = models[Math.floor(models.length / 2)];
    const high = { ...tree.levels[0], screenRelativeTransitionHeight: 0 };
    pool.setCell("capture", [
      record(tree, [high], { i: 0, appearance: 0, x: 0, z: 0, yaw: 0, height: 1, width: 1, gain: 1 })
    ]);
    // Both atlas types capture neutral material colour once per species.
    pool.update(Infinity);
    const side = tree.size * 1.18;
    const billboardRenderer = createForestCard(sourceRoot, side, tree.height / 2, scene.sun!.reverseDirection);
    const billboardMaterial = billboardRenderer.getMaterial()!;
    let atlas!: ReturnType<typeof bakeTreeAtlas>;
    const billboardBake = await time(() => {
      atlas = bakeTreeAtlas(owner.engine, owner, camera, side, tree.height / 2, ATLAS_TILE, billboardMaterial, () => {
        pool.update(Infinity);
        camera.render();
      });
    });
    if (compressedAlbedo) await compressBillboardAtlas(atlas);
    if (compressedSurface) await compressBillboardSurface(atlas);
    atlas.color.name = `Forest billboard colour · ${speciesGroup}`;
    atlas.normalData.name = `Forest billboard normals and shading · ${speciesGroup}`;
    atlas.leaf.name = `Forest billboard leaf weight · ${speciesGroup}`;
    bindBillboardAtlas(billboardMaterial, atlas, side);
    function cardLevel(renderer: ReturnType<typeof createForestCard>): CollapsedUnderstoryLevel[] {
      return [
        {
          level: 0,
          screenRelativeTransitionHeight: 0,
          castShadows: true,
          specimen: { bounds: high.specimen.bounds, rendererBindings: [{ renderer, materialId: "atlas" }] }
        }
      ];
    }
    const billboard = cardLevel(billboardRenderer);
    const impostor = createOctahedral(
      owner.engine as WebGLEngine,
      owner,
      camera,
      tree.size,
      tree.height / 2,
      scene.sun!.reverseDirection,
      floatCapture,
      true
    );
    const octahedralBake = await time(() =>
      impostor.bake(
        OCTAHEDRAL_TILE,
        () => {
          pool.update(Infinity);
          camera.render();
        },
        gridSize
      )
    );
    if (compressedAlbedo) await impostor.compressColor();
    if (compressedSurface) await impostor.compressSurface();
    return {
      tree,
      atlas,
      impostor,
      billboard,
      billboardRenderer,
      octahedral: cardLevel(impostor.renderer),
      billboardBake,
      octahedralBake
    };
  }
  const speciesCards = new Map<string, Awaited<ReturnType<typeof captureSpecies>>>();
  // Captures share a camera and the source pool, so they must run sequentially.
  for (const speciesGroup of Object.keys(layout.speciesCounts).sort()) {
    speciesCards.set(speciesGroup, await captureSpecies(speciesGroup));
  }
  pool.removeCell("capture");
  const variants = layout.appearances.map((appearance) => {
    const tree = byId.get(appearance.assetId)!;
    const card = speciesCards.get(appearance.speciesGroup)!;
    const high = { ...tree.levels[0], screenRelativeTransitionHeight: 0 };
    const low = { ...tree.levels[tree.levels.length - 1], screenRelativeTransitionHeight: 0 };
    return {
      tree,
      billboardSource: card.tree,
      levels: {
        auto: tree.levels,
        detail: [high, low],
        low: [low],
        billboard: card.billboard,
        octahedral: card.octahedral
      }
    };
  });
  const cache = new Map<
    ForestMode,
    { records: InstancedUnderstoryRecord[]; textures: ReturnType<typeof treeTextures> }
  >();
  let active: ForestMode,
    activeCount = 0;
  function modeResources(mode: ForestMode) {
    let value = cache.get(mode);
    if (!value) {
      const cards = mode === "billboard" || mode === "octahedral";
      const records = layout.trees.map((placement) => {
        const variant = variants[placement.appearance];
        return record(
          variant.tree,
          variant.levels[mode],
          placement,
          layout.appearances[placement.appearance],
          cards ? variant.billboardSource : undefined
        );
      });
      value = { records, textures: treeTextures(records) };
      cache.set(mode, value);
    }
    return value;
  }
  return {
    layout,
    get gridSize() {
      return gridSize;
    },
    get atlasSources() {
      return Array.from(speciesCards, ([speciesGroup, { tree, atlas, impostor, billboardBake, octahedralBake }]) => ({
        speciesGroup,
        sourceModel: tree.id,
        billboard: {
          bake: billboardBake,
          views: BILLBOARD_VIEWS,
          cards: 1,
          ...billboardTextureMemory(ATLAS_TILE, atlas.color, atlas.normalData),
          textures: [atlas.color, atlas.normalData, atlas.leaf].map((texture) => ({
            id: texture.instanceId,
            bytes: texture._memorySize
          }))
        },
        octahedral: {
          bake: octahedralBake,
          ...impostor.textureMemory(),
          textures: impostor.textures().map((texture) => ({ id: texture.instanceId, bytes: texture._memorySize }))
        }
      }));
    },
    async rebakeOctahedral(nextGrid: number) {
      nextGrid = octahedralGridSize(nextGrid);
      if (nextGrid === gridSize) return;
      pool.removeCell("forest");
      const changed: Array<Awaited<ReturnType<typeof captureSpecies>>> = [];
      async function capture(card: Awaited<ReturnType<typeof captureSpecies>>, axis: number) {
        pool.setCell("capture", [
          record(card.tree, [{ ...card.tree.levels[0], screenRelativeTransitionHeight: 0 }], {
            i: 0,
            appearance: 0,
            x: 0,
            z: 0,
            yaw: 0,
            height: 1,
            width: 1,
            gain: 1
          })
        ]);
        pool.update(Infinity);
        const timing = await time(() =>
          card.impostor.bake(
            OCTAHEDRAL_TILE,
            () => {
              pool.update(Infinity);
              camera.render();
            },
            axis
          )
        );
        if (compressedAlbedo) await card.impostor.compressColor();
        if (compressedSurface) await card.impostor.compressSurface();
        return timing;
      }
      try {
        for (const card of speciesCards.values()) {
          card.octahedralBake = await capture(card, nextGrid);
          changed.push(card);
        }
        gridSize = nextGrid;
      } catch (error) {
        // Restore all species to the previous grid if a later capture fails.
        for (const card of changed) card.octahedralBake = await capture(card, gridSize);
        throw error;
      } finally {
        pool.removeCell("capture");
        const cached = cache.get("octahedral");
        if (cached) cached.textures = treeTextures(cached.records);
        if (activeCount) pool.setCell("forest", cache.get(active)!.records.slice(0, activeCount));
        pool.update(Infinity, true, scene.shadowDistance + 30);
      }
    },
    select(mode: ForestMode, count: number) {
      if (active === mode && activeCount === count) return;
      const value = modeResources(mode);
      active = mode;
      activeCount = count;
      pool.setCell("forest", value.records.slice(0, count));
      pool.update(Infinity, true, scene.shadowDistance + 30);
    },
    textures(mode: ForestMode) {
      return modeResources(mode).textures;
    },
    visibleCount() {
      const records = cache.get(active)!.records;
      let visible = 0;
      for (let i = 0; i < activeCount; i++) if (records[i].assignedLod >= 0) visible++;
      return visible;
    },
    update() {
      const sunDirection = scene.sun!.reverseDirection;
      for (const { impostor, billboardRenderer } of speciesCards.values()) {
        impostor.setSunDirection(sunDirection);
        billboardRenderer.getMaterial()!.shaderData.setVector3("material_Sun", sunDirection);
      }
      pool.update(Infinity, false, scene.shadowDistance + 30);
    }
  };
}
