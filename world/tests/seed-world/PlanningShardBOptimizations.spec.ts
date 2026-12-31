import { afterEach, describe, expect, it, vi } from "vitest";
import { BoundingBox, type Camera, type Engine, type Entity, Material, Matrix } from "@galacean/engine";
import { PLANT_SPECIES } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesCatalog";
import { PlantSpeciesSources } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesSources";
import { ProceduralPlantLibraryRuntime } from "@galacean/engine-vegetation/asset-assembly/ProceduralPlantLibraryRuntime";
import * as ProceduralPlantMaterials from "@galacean/engine-vegetation/asset-assembly/ProceduralPlantMaterialBindings";
import { TerrainClipmap } from "@galacean/engine-terrain/terrain/clipmap/TerrainClipmap";
import { createTerrainClipmapMaterialBinding } from "@galacean/engine-terrain/terrain/clipmap/TerrainClipmapMaterial";
import {
  packTerrainHeightAtlas,
  type TerrainClipmapRegionSource
} from "@galacean/engine-terrain/terrain/clipmap/TerrainHeightAtlas";
import { packTerrainNormalAtlas } from "@galacean/engine-terrain/terrain/clipmap/TerrainNormalAtlas";
import { TerrainPuddleHydrologyCompiler } from "@galacean/engine-terrain/terrain/clipmap/TerrainPuddleHydrology";
import {
  createSeedWorldFrameBudget,
  yieldSeedWorldFrame,
  yieldSeedWorldPreparationTask
} from "@galacean/engine-world-planning/world/SeedWorldPreparationTask";
import { PlanningRasterClient } from "@galacean/engine-world-planning/semantic-study/PlanningRasterClient";
import { planningAlphamap } from "@galacean/engine-world-planning/semantic-study/PlanningAlphamap";
import { createPlanningRingQuery } from "@galacean/engine-world-planning/semantic-study/WorldPlanningTerrain";
import { planningLakeCollarMinHeight } from "@galacean/engine-world-planning/spatial/hydrology/LakeRegions";
import { createSeedPlanningDocument } from "@galacean/engine-world-planning/spatial/PlanningInitialization";
import { exportPlanningRecipe } from "@galacean/engine-world-planning/spatial/PlanningDocument";
import { generatePlanningDocument } from "@galacean/engine-world-planning/spatial/PlanningRuntime";
import { PlanningSession } from "@galacean/engine-world-planning/spatial/PlanningSession";
import {
  isInstanceResource,
  tryEditSpatialInstances
} from "@galacean/engine-world-planning/spatial/layout/SpatialInstanceEdits";
import { compilePlanningAuthoredTreeInstances } from "@galacean/engine-world-planning/spatial/runtime/PlanningPopulationData";
import {
  compilePlanningSeedWorldData,
  stripPlanningTerrainNormalSamples
} from "@galacean/engine-world-planning/spatial/runtime/PlanningSeedWorldData";
import { planningSurfacePublicationGate } from "@galacean/engine-world-planning/spatial/runtime/PlanningWaterPublication";
import {
  PlanningNaturalVegetation,
  planningEditablePlants,
  planningNaturalGroundPopulation,
  preparePlanningNaturalGroundPopulation,
  type PlanningPlantAsset
} from "@galacean/engine-world-planning/spatial/runtime/PlanningNaturalVegetation";
import { PlanningNaturalVegetationRuntime } from "@galacean/engine-world-planning/spatial/runtime/PlanningNaturalVegetationRuntime";
import { SeedWorldExactInstanceCellRuntime } from "@galacean/engine-world-planning/world/SeedWorldExactInstanceCellRuntime";
import { SeedWorldTerrainRuntime } from "@galacean/engine-world-planning/runtime/SeedWorldTerrainRuntime";
import {
  cachedPlanningHeightmap,
  inheritPlanningHeightmap,
  planningHeightmap
} from "@galacean/engine-world-planning/semantic-study/PlanningHeightmap";
import { PlanningWorkerClient } from "../../demos/seed-world/src/planning/semantic-study/PlanningWorkerClient.ts";
import { exportPlanningScene, importPlanningScene } from "../../demos/seed-world/src/planning/spatial/PlanningSceneAsset.ts";
import { initializePlanningWater } from "../../demos/seed-world/src/planning/spatial/runtime/PlanningWaterInitialization.ts";
import { PlanningSeedWorldSession } from "../../demos/seed-world/src/planning/spatial/runtime/PlanningSeedWorldSession.ts";
import { state as createFixtureLiveState } from "../../../packages/world-planning/tests/editor/seed-world-fixture";

vi.hoisted(() => Object.defineProperty(globalThis, "window", { value: {}, configurable: true }));
const gpu = vi.hoisted(() => ({
  textures: [] as {
    name: string;
    width: number;
    height: number;
    pixels: Uint8Array;
    destroyed: boolean;
    uploads: number[][];
  }[],
  fail: ""
}));

vi.mock("@galacean/engine", async (original) => {
  const actual = await original<typeof import("@galacean/engine")>();
  return {
    ...actual,
    Buffer: class {
      destroyed = false;
      setData() {}
      destroy() {
        this.destroyed = true;
      }
    },
    BufferMesh: class {
      destroyed = false;
      subMesh: unknown;
      bounds = new actual.BoundingBox();
      setVertexElements() {}
      setVertexBufferBinding() {}
      setIndexBufferBinding() {}
      addSubMesh(start = 0, count = 0) {
        this.subMesh = { start, count };
      }
      destroy() {
        this.destroyed = true;
      }
    },
    MeshRenderer: class {
      protected _dirtyUpdateFlag = 0;
      protected _mesh: any = null;
      protected _transformEntity: any;
      destroyed = false;
      priority = 0;
      castShadows = false;
      receiveShadows = false;
      readonly shaderData = {
        enableMacro() {},
        disableMacro() {},
        setVector2() {},
        setVector3() {},
        setVector4() {},
        setFloat() {},
        setInt() {}
      };
      constructor(readonly entity: any) {
        this._transformEntity = entity;
      }
      get mesh() {
        return this._mesh;
      }
      set mesh(value: any) {
        this._mesh = value;
      }
      setMaterial() {}
      protected _updateBounds() {}
      destroy() {
        this.destroyed = true;
      }
    },
    Script: class {
      destroyed = false;
      constructor(readonly entity: any) {}
      destroy() {
        this.destroyed = true;
      }
    },
    Texture2D: class {
      name = "";
      pixels = new Uint8Array();
      destroyed = false;
      uploads: number[][] = [];
      constructor(
        readonly engine: unknown,
        readonly width: number,
        readonly height: number,
        readonly format: number
      ) {
        gpu.textures.push(this);
      }
      setPixelBuffer(pixels: ArrayBufferView, _mip = 0, x = 0, y = 0, width = this.width, height = this.height) {
        const channels =
          this.format === actual.TextureFormat.R8G8_UNorm ? 2 : this.format === actual.TextureFormat.R8_UNorm ? 1 : 4;
        if (!this.pixels.length) this.pixels = new Uint8Array(this.width * this.height * channels);
        const input = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
        for (let row = 0; row < height; row++) {
          this.pixels.set(
            input.subarray(row * width * channels, (row + 1) * width * channels),
            ((row + y) * this.width + x) * channels
          );
        }
        this.uploads.push([x, y, width, height]);
        if (gpu.fail === this.name) {
          gpu.fail = "";
          throw Error("mutated upload");
        }
      }
      destroy() {
        this.destroyed = true;
      }
    }
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createTerrainSource(size = 65, baseValue = 30000): TerrainClipmapRegionSource {
  const samples = new Uint16Array(size * size);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      samples[z * size + x] = baseValue + ((x * 131 + z * 97) % 4000);
    }
  }
  return {
    id: "region-main",
    worldPosition: [0, 0, 0],
    worldSize: [(size - 1) * 4, 40, (size - 1) * 4],
    heightSampleSize: [size, size],
    heightDecodeOffset: -10,
    heightDecodeScale: 40,
    heightSamples: samples
  };
}

function createMaterialBindingFixture(sources: TerrainClipmapRegionSource[], withAlpha = true) {
  gpu.fail = "";
  gpu.textures.length = 0;
  const data = new Map<string, unknown>();
  const shaderData = {
    setTexture: (k: string, v: unknown) => {
      data.set(k, v);
      if (gpu.fail === k) {
        gpu.fail = "";
        throw Error("mutated binding");
      }
    },
    getTexture: (k: string) => data.get(k),
    setVector2() {},
    setVector3() {},
    setVector4() {},
    setFloat() {},
    setInt() {},
    setFloatArray: (k: string, v: Float32Array) => {
      data.set(k, v.slice());
    },
    enableMacro() {},
    disableMacro() {}
  };
  const material = Object.create(Material.prototype, {
    name: { value: "test-terrain", writable: true, configurable: true },
    shaderData: { value: shaderData, configurable: true },
    clone: { value: () => ({ shaderData, destroy() {} }), configurable: true },
    destroy: { value: () => {}, configurable: true }
  }) as Material;
  const engine = {
    canvas: { _webCanvas: { getContext: () => ({ MAX_TEXTURE_SIZE: 1, getParameter: () => 2048 }) } },
    resourceManager: { addContentRestorer() {}, _addReferResource() {}, _deleteReferResource() {} },
    _renderElementPool: { get: () => ({}) },
    _subRenderElementPool: { get: () => ({}) }
  } as unknown as Engine;
  const alphaSize = [sources[0]!.heightSampleSize[0] - 1, sources[0]!.heightSampleSize[1] - 1] as const;
  const layers = withAlpha
    ? sources.map((s) => ({
        id: s.id,
        layers: [
          {
            id: "grass",
            tileSize: [1, 1] as const,
            tileOffset: [0, 0] as const,
            normalScale: 0,
            diffuseRemapMin: [1, 1, 1, 1] as const,
            diffuseRemapMax: [1, 1, 1, 1] as const,
            maskRemapMin: [0, 0, 0, 0] as const,
            maskRemapMax: [1, 1, 1, 1] as const,
            metallic: 0,
            smoothness: 0,
            specular: [1, 1, 1, 1] as const,
            snowResponse: 0.65
          }
        ],
        alphamaps: [
          {
            sampleSize: alphaSize,
            layers: ["grass", null, null, null] as const,
            weights: new Uint8Array(alphaSize[0] * alphaSize[1] * 4).fill(64)
          }
        ]
      }))
    : undefined;
  const binding = createTerrainClipmapMaterialBinding(engine, material, sources, layers);
  return { engine, material, binding, data, alphaSize };
}

function createMockClipmapHost(engine: Engine, material: Material, sources: TerrainClipmapRegionSource[]) {
  const makeEntity = (name: string): any => {
    const children: any[] = [];
    const components: any[] = [];
    return {
      name,
      engine,
      isActive: true,
      destroyed: false,
      children,
      transform: {
        position: { x: 0, y: 0, z: 0 },
        worldPosition: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        setPosition(x: number, y: number, z: number) {
          this.position.x = x;
          this.position.y = y;
          this.position.z = z;
          this.worldPosition.x = x;
          this.worldPosition.y = y;
          this.worldPosition.z = z;
        },
        setScale(x: number, y: number, z: number) {
          this.scale.x = x;
          this.scale.y = y;
          this.scale.z = z;
        }
      },
      createChild(childName: string) {
        const child = makeEntity(childName);
        children.push(child);
        return child;
      },
      findByName(targetName: string) {
        return children.find((c) => c.name === targetName) ?? null;
      },
      addComponent(Ctor: new (entity: any) => any) {
        const comp = new Ctor(this);
        comp.shaderData ??= {
          enableMacro() {},
          disableMacro() {},
          setVector2() {},
          setVector3() {},
          setVector4() {},
          setFloat() {},
          setInt() {}
        };
        comp.setMaterial ??= () => {};
        comp.clearVerticalBounds ??= () => {};
        comp.setVerticalBounds ??= () => {};
        comp.destroy ??= () => {};
        components.push(comp);
        return comp;
      },
      destroy() {
        this.destroyed = true;
      }
    };
  };
  const root = makeEntity("terrain-root") as Entity;
  const camera = {
    entity: makeEntity("camera"),
    farClipPlane: 1000,
    shaderData: { getFloat: () => 0 }
  } as unknown as Camera;
  return new TerrainClipmap(
    engine,
    root,
    camera,
    { vertexSpacing: 4, minHeight: -10, maxHeight: 40, sources },
    material,
    16,
    3
  );
}

describe("Shard B — 1. SeedWorldPreparationTask real frame-budget yielder (S11)", () => {
  it("coalesces visible-tab over-budget work onto requestAnimationFrame and falls back to 24ms timer if rAF stalls", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("document", { visibilityState: "visible" });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    let fakeNow = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow);

    const budget = createSeedWorldFrameBudget(4.5);
    // Under budget: must not schedule rAF or yield
    fakeNow = 1002.0;
    expect(await budget.yieldIfNeeded()).toBe(false);
    expect(rafCallbacks).toHaveLength(0);

    // Over budget: three concurrent tasks sharing the budget coalesce onto ONE rAF
    fakeNow = 1005.0;
    const p1 = budget.yieldIfNeeded();
    const p2 = budget.yieldIfNeeded();
    const p3 = budget.yieldIfNeeded();
    expect(rafCallbacks).toHaveLength(1);

    fakeNow = 1021.0;
    rafCallbacks[0]!(fakeNow);
    expect(await Promise.all([p1, p2, p3])).toEqual([true, true, true]);

    // Stalled rAF (never invoked): 24ms setTimeout safety fallback must still resolve without hanging
    const stalled = yieldSeedWorldFrame();
    expect(rafCallbacks).toHaveLength(2);
    await stalled;

    // Aborted caller rejects immediately with AbortError without breaking non-aborted sibling
    const abort = new AbortController();
    const abortedCall = yieldSeedWorldFrame(abort.signal);
    const healthyCall = yieldSeedWorldFrame();
    abort.abort();
    await expect(abortedCall).rejects.toThrow();
    rafCallbacks.at(-1)?.(fakeNow + 16);
    await expect(healthyCall).resolves.toBeUndefined();
  });
});

describe("Shard B — 2. SpatialInstanceEdits flower/woody/color fast-path equivalence & Worker keepalive (S1 & S2)", () => {
  it("routes flower brushes, woody area/single brushes, and vegetation-color through contentUpdate='instance' with 100% cold-solve equivalence while excluding grass", async () => {
    const rawDoc = createSeedPlanningDocument(1);
    rawDoc.entities.world.components.population = {
      values: { villageMin: 0, villageMax: 0, buildingMin: 0, buildingMax: 0 }
    };
    const session = new PlanningSession(
      exportPlanningRecipe(rawDoc),
      async (d, prev) => generatePlanningDocument(d, prev),
      rawDoc
    );
    await session.initialize();
    const baseDoc = session.export();
    const coldBaseline = session.result!;
    expect(coldBaseline.accepted).toBe(true);

    // Verify grass & water-grass brushes are strictly excluded from contentOnly fast path
    expect(
      isInstanceResource({
        resourceId: "grass-1",
        resourceType: "vegetation-brush",
        properties: {
          category: "grass",
          plantKind: "grass",
          distributionKind: "area",
          x: 512,
          z: 512,
          radiusMetres: 12,
          densityScale: 0.8
        }
      })
    ).toBe(false);
    expect(
      isInstanceResource({
        resourceId: "water-grass-1",
        resourceType: "vegetation-brush",
        properties: {
          category: "water-grass",
          plantKind: "aquatic-grass",
          distributionKind: "area",
          x: 512,
          z: 512,
          radiusMetres: 12,
          densityScale: 0.8
        }
      })
    ).toBe(false);

    const { x: spawnX, z: spawnZ } = coldBaseline.plan.spawn;
    // Pure vegetation-color edit must yield undefined from tryEditSpatialInstances so PlanningSession
    // takes the zero-clone presentationOnly path and preserves plan reference identity (=== coldBaseline.plan)
    const pureColorDoc = structuredClone(baseDoc);
    pureColorDoc.authoredResources = [
      ...(pureColorDoc.authoredResources ?? []),
      {
        resourceId: '["vegetation-color","area","golden-grove"]',
        resourceType: "vegetation-color",
        properties: {
          target: {
            kind: "area",
            id: "golden-grove",
            shape: { kind: "circle", center: { x: spawnX, z: spawnZ }, radiusMetres: 15 },
            targetKinds: ["tree"],
            featherMetres: 2
          },
          colors: { foliageColorRgb: [230, 180, 50] }
        }
      }
    ];
    expect(tryEditSpatialInstances(pureColorDoc, coldBaseline)).toBeUndefined();
    const pureColorReceipt = await session.load(pureColorDoc);
    expect(pureColorReceipt.status).toBe("accepted");
    expect(session.result!.plan).toBe(coldBaseline.plan);
    expect(session.result!.execution).toBe("presentation");

    // Add a 12m flower area brush + a tree area brush + a shrub area brush + a vegetation-color override
    const editedDoc = structuredClone(session.export());
    editedDoc.authoredResources = [
      ...(editedDoc.authoredResources ?? []),
      {
        resourceId: "flower-brush-1",
        resourceType: "vegetation-brush",
        properties: {
          category: "flower",
          plantKind: "flower",
          distributionKind: "area",
          x: spawnX,
          z: spawnZ,
          radiusMetres: 12,
          densityScale: 0.75
        }
      },
      {
        resourceId: "tree-area-1",
        resourceType: "vegetation-brush",
        properties: {
          category: "tree",
          plantKind: "tree",
          distributionKind: "area",
          x: spawnX + 18,
          z: spawnZ + 12,
          radiusMetres: 14,
          densityScale: 0.5
        }
      },
      {
        resourceId: "shrub-area-1",
        resourceType: "vegetation-brush",
        properties: {
          category: "shrub",
          plantKind: "shrub",
          distributionKind: "area",
          x: spawnX - 15,
          z: spawnZ + 10,
          radiusMetres: 10,
          densityScale: 0.7
        }
      },
      {
        resourceId: '["vegetation-color","flower-field","flowers:flower-brush-1"]',
        resourceType: "vegetation-color",
        properties: {
          target: { kind: "asset", assetKind: "flower-field", id: "flowers:flower-brush-1" },
          colors: { foliageColorRgb: [242, 90, 140] }
        }
      }
    ];

    const fastResult = tryEditSpatialInstances(editedDoc, coldBaseline);
    expect(fastResult).toBeDefined();
    expect(fastResult!.execution).toBe("local");
    expect(fastResult!.contentUpdate).toBe("instance");
    expect(fastResult!.changedIds).toContain("flower-brush-1");
    expect(fastResult!.changedIds).toContain("flowers:flower-brush-1");
    expect(fastResult!.changedIds).toContain("tree-area-1");
    expect(fastResult!.changedIds).toContain("shrub-area-1");

    const coldEdited = generatePlanningDocument(editedDoc);
    expect(coldEdited.accepted).toBe(true);

    // 100% equivalence on flowerRegions, authoredResources, landscapes, buildings, routes, and woody instances
    expect(fastResult!.plan.flowerRegions).toEqual(coldEdited.plan.flowerRegions);
    expect(fastResult!.plan.authoredResources).toEqual(coldEdited.plan.authoredResources);
    expect(fastResult!.plan.landscapes).toEqual(coldEdited.plan.landscapes);
    expect(fastResult!.plan.routes).toEqual(coldEdited.plan.routes);
    expect(fastResult!.plan.buildings).toEqual(coldEdited.plan.buildings);
    expect(compilePlanningAuthoredTreeInstances(fastResult!.plan)).toEqual(
      compilePlanningAuthoredTreeInstances(coldEdited.plan)
    );

    // Removing the flower brush via fast path also matches cold solve 100%
    const removedFlowerDoc = structuredClone(editedDoc);
    removedFlowerDoc.authoredResources = removedFlowerDoc.authoredResources!.filter(
      (r) => r.resourceId !== "flower-brush-1"
    );
    const fastAfterRemove = tryEditSpatialInstances(removedFlowerDoc, fastResult);
    const coldAfterRemove = generatePlanningDocument(removedFlowerDoc);
    expect(fastAfterRemove).toBeDefined();
    expect(fastAfterRemove!.plan.flowerRegions).toEqual(coldAfterRemove.plan.flowerRegions);
  }, 60000);

  it("memoizes PlanningSession.beginProjectEdit changed() checks and keeps Planning/Raster workers hot for 45s while releasing immediately on hidden tab", async () => {
    expect(PlanningRasterClient.IDLE_WORKER_RELEASE_MS).toBe(45_000);
    expect(PlanningWorkerClient.IDLE_WORKER_RELEASE_MS).toBe(45_000);

    const listeners = new Map<string, Set<() => void>>();
    const fakeDoc = {
      visibilityState: "visible",
      addEventListener(type: string, fn: () => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      }
    };
    vi.stubGlobal("document", fakeDoc);

    let terminatedCount = 0;
    class StubWorker {
      onmessage: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      postMessage() {}
      terminate() {
        terminatedCount++;
      }
    }
    vi.stubGlobal("Worker", StubWorker);

    const rasterClient = new PlanningRasterClient();
    const planningClient = new PlanningWorkerClient();
    rasterClient.prewarm();
    planningClient.prewarm();
    expect(listeners.get("visibilitychange")?.size).toBe(2);
    expect(terminatedCount).toBe(0);

    // Transitioning tab to hidden immediately releases idle workers and detaches visibility listeners
    fakeDoc.visibilityState = "hidden";
    for (const fn of [...(listeners.get("visibilitychange") ?? [])]) fn();
    expect(terminatedCount).toBe(2);
    expect(listeners.get("visibilitychange")?.size).toBe(0);
    rasterClient.dispose();
    planningClient.dispose();

    // Verify PlanningSession.beginProjectEdit does not repeat redundant full-document JSON.stringify
    const doc = createSeedPlanningDocument(1);
    doc.entities.world.components.population = {
      values: { villageMin: 0, villageMax: 0, buildingMin: 0, buildingMax: 0 }
    };
    const session = new PlanningSession(
      exportPlanningRecipe(doc),
      async (d, prev) => generatePlanningDocument(d, prev),
      doc
    );
    await session.initialize();
    const tx = session.beginProjectEdit();
    expect(tx.hasEdits()).toBe(false);
    const edited = tx.session.export();
    const { x: sx, z: sz } = tx.session.result!.plan.spawn;
    edited.authoredResources = [
      ...(edited.authoredResources ?? []),
      {
        resourceId: "single-tree-fast",
        resourceType: "vegetation-brush",
        properties: {
          category: "tree",
          plantKind: "tree",
          distributionKind: "single",
          x: sx,
          z: sz,
          radiusMetres: 1,
          densityScale: 1,
          requestedPlantCount: 1
        }
      }
    ];
    const receipt = await tx.session.load(edited);
    expect(receipt.status).toBe("accepted");
    const stringifySpy = vi.spyOn(JSON, "stringify");
    expect(tx.hasEdits()).toBe(true);
    const callsAfterFirstCheck = stringifySpy.mock.calls.length;
    expect(tx.hasEdits()).toBe(true);
    await tx.prepare(new AbortController().signal);
    // Repeated hasEdits() + prepare()'s two internal changed() checks hit the memoized result for unchanged draft.document
    const fullDocStringifies = stringifySpy.mock.calls.filter(
      (args) => args[0] === tx.session.document || (args[0] && typeof args[0] === "object" && "entities" in args[0] && "revision" in args[0])
    );
    expect(fullDocStringifies.length).toBeLessThanOrEqual(callsAfterFirstCheck);
    stringifySpy.mockRestore();
    await tx.discard();
  }, 60000);
});

describe("Shard B — 3. PlanningNaturalVegetation static footprint/tree reuse & prepareTrees flower cell invalidation (S4)", () => {
  it("reuses footprints, naturalTrees, flowerCoverage, and densityField on content edits with 100% identical cell compilation", async () => {
    const rawDoc = createSeedPlanningDocument(1);
    rawDoc.entities.world.components.population = {
      values: { villageMin: 0, villageMax: 0, buildingMin: 0, buildingMax: 0 }
    };
    const session = new PlanningSession(
      exportPlanningRecipe(rawDoc),
      async (d, prev) => generatePlanningDocument(d, prev),
      rawDoc
    );
    await session.initialize();
    const doc = session.export();
    const baseResult = session.result!;
    const height = planningHeightmap(baseResult.plan);
    const fields: any = {
      sizeMetres: baseResult.plan.parameters.width,
      worldOrigin: [0, 0],
      surfaceResolution: 64,
      waterMask: new Uint8Array(64 * 64),
      heightResolution: height.resolution,
      heightSamples: height.encoded,
      heightDecode: { offset: height.decodeOffset, scale: height.decodeScale }
    };
    const population: any = {
      treeInstances: [],
      detailDensityFields: [{ category: "grass", samples: new Uint8Array(64 * 64).fill(180) }]
    };
    const assets: PlanningPlantAsset[] = PLANT_SPECIES.map((entry) => ({
      id: entry.id,
      kind: entry.category === "Trees" ? "tree" : entry.category === "Shrubs" ? "shrub" : "flower",
      bounds: {
        min: [-1.5, 0, -1.5] as [number, number, number],
        max: [1.5, entry.category === "Trees" ? 18 : 1.6, 1.5] as [number, number, number]
      },
      height: entry.category === "Trees" ? 18 : 1.6,
      radius: entry.category === "Trees" ? 4.5 : 0.9,
      footprintArea: entry.category === "Trees" ? 16 : 2.2
    })) as unknown as PlanningPlantAsset[];
    const excluded = new Set<string>();
    const initialPlanner = new PlanningNaturalVegetation(
      baseResult.plan,
      height,
      fields,
      population,
      assets,
      undefined,
      excluded
    );

    const editedDoc = structuredClone(doc);
    const { x: fx, z: fz } = baseResult.plan.spawn;
    editedDoc.authoredResources = [
      ...(editedDoc.authoredResources ?? []),
      {
        resourceId: "flower-patch-cache-test",
        resourceType: "vegetation-brush",
        properties: {
          category: "flower",
          plantKind: "flower",
          distributionKind: "area",
          x: fx,
          z: fz,
          radiusMetres: 14,
          densityScale: 0.9
        }
      }
    ];
    const fastEdit = tryEditSpatialInstances(editedDoc, baseResult)!;
    const incrementalPlanner = new PlanningNaturalVegetation(
      fastEdit.plan,
      height,
      fields,
      population,
      assets,
      undefined,
      excluded,
      initialPlanner
    );
    expect(incrementalPlanner.reusedCacheStats).toEqual({
      footprints: true,
      naturalTrees: true,
      flowerCoverage: true,
      densityField: true
    });
    expect(incrementalPlanner.trees).toBe(initialPlanner.trees);
    expect(incrementalPlanner.anchors).toBe(initialPlanner.anchors);

    const coldPlanner = new PlanningNaturalVegetation(
      fastEdit.plan,
      height,
      fields,
      population,
      assets,
      undefined,
      excluded
    );
    const cellX = Math.floor(fx / 64);
    const cellZ = Math.floor(fz / 64);
    expect(incrementalPlanner.compileCell(cellX, cellZ)).toEqual(coldPlanner.compileCell(cellX, cellZ));
    expect(
      planningEditablePlants(fastEdit.plan, height, assets, population, excluded, incrementalPlanner.trees)
    ).toEqual(planningEditablePlants(fastEdit.plan, height, assets, population, excluded));
  }, 60000);

  it.each(["add", "remove"])("refreshes resident and late-streamed cells on flower region %s", async (edit) => {
    const runtime = Object.create(PlanningNaturalVegetationRuntime.prototype) as any;
    const compiledCells: string[] = [];
    const makeStepPlanner = () => ({
      trees: [],
      anchors: [],
      setGroundExclusions() {},
      *compileCellSteps(x: number, z: number) {
        yield undefined;
        compiledCells.push(`${x}/${z}`);
        return {
          version: 1 as const,
          regionId: `${x}/${z}`,
          seed: 1,
          instances: [],
          diagnostics: { layers: {}, populations: {}, decorations: {}, rejected: {} }
        };
      },
      compileCell(x: number, z: number) {
        compiledCells.push(`sync:${x}/${z}`);
        return {
          version: 1 as const,
          regionId: `${x}/${z}`,
          seed: 1,
          instances: [],
          diagnostics: { layers: {}, populations: {}, decorations: {}, rejected: {} }
        };
      }
    });
    const basePlan: any = {
      parameters: { width: 512, depth: 512, seed: 1 },
      land: [],
      islands: [],
      regions: [],
      waters: [],
      routes: [],
      buildings: [],
      rocks: [],
      flowerRegions: [],
      authoredResources: []
    };
    const makeMockEntity = (name: string): any => ({
      name,
      isActive: true,
      destroyed: false,
      children: [] as any[],
      createChild(childName: string) {
        const c = makeMockEntity(childName);
        this.children.push(c);
        return c;
      },
      addChild(c: any) {
        this.children.push(c);
      },
      destroy() {
        this.destroyed = true;
      }
    });
    Object.assign(runtime, {
      disposed: false,
      owner: {
        engine: { resourceManager: { load: vi.fn(async () => ({ data: { assets: [] } })) } },
        createChild: (name: string) => makeMockEntity(name)
      },
      camera: {
        entity: { transform: { worldPosition: { x: 127, y: 5, z: 100 } } },
        projectionMatrix: new Matrix(),
        viewMatrix: new Matrix()
      },
      plan: basePlan,
      time: 0,
      streamX: NaN,
      lodEnabled: true,
      sources: [new Map()],
      plantLodEntries: new WeakMap(),
      pendingAddedLodEntries: new Set(),
      pendingRemovedLodEntries: new Set(),
      height: { sample: () => 2 },
      groundingFields: {
        sizeMetres: 512,
        worldOrigin: [0, 0],
        surfaceResolution: 8,
        waterMask: new Uint8Array(64),
        heightResolution: 2,
        heightSamples: new Uint16Array(4),
        heightDecode: { offset: 0, scale: 10 }
      },
      population: {
        treeInstances: [],
        detailDensityFields: [{ category: "grass", samples: new Uint8Array(64).fill(100) }]
      },
      plantAssets: PLANT_SPECIES.map((entry) => ({
        id: entry.id,
        kind: entry.category === "Trees" ? "tree" : entry.category === "Shrubs" ? "shrub" : "flower",
        bounds: {
          min: [-0.8, 0, -0.8] as [number, number, number],
          max: [0.8, entry.category === "Trees" ? 8 : 1.2, 0.8] as [number, number, number]
        },
        height: entry.category === "Trees" ? 8 : 1.2,
        radius: entry.category === "Trees" ? 2.4 : 0.6,
        footprintArea: 1.5
      })),
      excludedAssetIds: new Set<string>(),
      planner: makeStepPlanner(),
      populateMetadataFromCatalog: () => false,
      ensureGpuAssetsForWorld: async () => {},
      treeRoot: makeMockEntity("treeRoot"),
      detailRoot: makeMockEntity("detailRoot"),
      trees: [],
      treePool: new Map(),
      treeRecords: [],
      treeRecordPool: new Map(),
      cells: new Map([
        ["1/1", { root: makeMockEntity("cell-1-1"), plants: [], records: [], instancedRecords: [] }],
        ["0/1", { root: makeMockEntity("cell-0-1"), plants: [], records: [], instancedRecords: [] }]
      ]),
      groundExclusions: new Map(),
      instancedTrees: { setCell: vi.fn(), update: vi.fn() },
      instancedUnderstory: { setCell: vi.fn(), removeCell: vi.fn(), update: vi.fn() }
    });

    // Patch PlanningNaturalVegetation construction via prototype spy on compileCellSteps
    const stepSpy = vi
      .spyOn(PlanningNaturalVegetation.prototype, "compileCellSteps")
      .mockImplementation(function* (x: number, z: number) {
        yield undefined;
        compiledCells.push(`${x}/${z}`);
        return {
          version: 1 as const,
          regionId: `${x}/${z}`,
          seed: 1,
          instances: [],
          diagnostics: { layers: {}, populations: {}, decorations: {}, rejected: {} }
        } as any;
      });

    // The brush crosses from 1/1 into 2/1. Only 1/1 is resident when the edit starts.
    const flowerPlan = {
      ...basePlan,
      flowerRegions: [
        {
          id: "flowers:brush-1",
          ownerId: "brush-1",
          label: "花刷区域",
          authored: true,
          areaM2: 314,
          eligibleAreaM2: 314,
          config: { coverage: 0.8, densityPerM2: 2.5, patchSizeM: 6, maxSlopeDegrees: 35 },
          outlines: [
            [
              { x: 80, z: 80 },
              { x: 140, z: 80 },
              { x: 140, z: 100 },
              { x: 80, z: 100 }
            ]
          ],
          patches: [],
          outline: [
            { x: 80, z: 80 },
            { x: 140, z: 80 },
            { x: 140, z: 100 },
            { x: 80, z: 100 }
          ]
        }
      ]
    };

    runtime.plan = edit === "add" ? basePlan : flowerPlan;
    const retained = runtime.cells.get("0/1");
    const prepared = await runtime.prepareTrees(edit === "add" ? flowerPlan : basePlan);
    expect(compiledCells).toEqual(["1/1"]);

    // Normal streaming can complete while the host prewarms this edit.
    runtime.update(0.016);
    await runtime.detailTask;
    const late = runtime.cells.get("2/1");
    expect(late.root.destroyed).toBe(false);
    expect(compiledCells).toEqual(["1/1", "2/1"]);

    // Publish a live LOD transition in each cell before committing the edit.
    const addPlant = (cell: any, x: number) => {
      const root = cell.root.createChild("grass");
      root.getComponentsIncludeChildren = () => [{ bounds: new BoundingBox() }];
      const updateRenderers = vi.fn(() => true);
      const instance = { id: `grass-${x}`, assetId: "grass", layerId: "高草与杂草", position: [x, 0, 100] };
      const plant = { root, instance, lod: { updateRenderers } };
      cell.plants.push(plant);
      cell.records.push({ instance, plant, terminalCutoff: 0 });
      return updateRenderers;
    };
    const residentUpdate = addPlant(runtime.cells.get("1/1"), 120);
    const lateUpdate = addPlant(late, 135);
    const retainedUpdate = addPlant(retained, 60);
    const leavingUpdate = addPlant(retained, 47);
    const lod = new SeedWorldExactInstanceCellRuntime(runtime.camera, [], undefined, false);
    runtime.lodCells = lod;
    runtime.lodMembershipDirty = true;
    runtime.update(0.016);
    await runtime.detailTask;
    expect(lod.getSnapshot().totalInstanceCount).toBe(4);
    const beforeCommit = [...compiledCells];
    prepared.commit();
    expect(runtime.cells.get("0/1")).toBe(retained);
    expect(late.root.destroyed).toBe(true);
    expect(runtime.instancedUnderstory.removeCell).toHaveBeenCalledWith("2/1");
    expect(runtime.instancedUnderstory.setCell).toHaveBeenCalledWith("1/1", []);

    // Moving past 80 m retires one plant in the retained cell and uses the 2 ms frame budget.
    // Both destroyed cells and that plant must drop out even though the full rebuild is deferred.
    runtime.camera.entity.transform.worldPosition.x += 0.5;
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 3));
    runtime.update(0.016);
    clock.mockRestore();
    await runtime.detailTask;
    expect(retained.plants).toHaveLength(1);
    expect(runtime.lodMembershipDirty).toBe(true);
    expect(lod.getSnapshot().totalInstanceCount).toBe(1);
    expect(residentUpdate).toHaveBeenCalledOnce();
    expect(lateUpdate).toHaveBeenCalledOnce();
    expect(leavingUpdate).toHaveBeenCalledOnce();
    expect(retainedUpdate).toHaveBeenCalledTimes(2);
    expect(runtime.error).toBeUndefined();
    expect(compiledCells).toEqual([...beforeCommit, "2/1"]);
    expect(runtime.cells.get("2/1").root.destroyed).toBe(false);
    expect(runtime.instancedUnderstory.setCell).toHaveBeenLastCalledWith("2/1", []);
    const refilledUpdate = addPlant(runtime.cells.get("2/1"), 135);
    runtime.update(0.26);
    await runtime.detailTask;
    expect(lod.getSnapshot().totalInstanceCount).toBe(2);
    expect(refilledUpdate).toHaveBeenCalledOnce();
    stepSpy.mockRestore();
  });
});

describe("Shard B — 4. TerrainClipmap incremental height pyramid & in-place dirty-rect hydrology rollback (S3)", () => {
  it("recomputes dirty 16x16 pyramid blocks and 8x8 summary bit-identically to cold build on both lake carving and valley filling, and restores on rollback", async () => {
    const initial = createTerrainSource(65, 32000);
    // Plant a localized high peak across block boundary (15..18, 15..18) and a deep pit at (34..37, 34..37)
    for (let z = 15; z <= 18; z++) {
      for (let x = 15; x <= 18; x++) {
        initial.heightSamples[z * 65 + x] = 62000;
      }
    }
    for (let z = 34; z <= 37; z++) {
      for (let x = 34; x <= 37; x++) {
        initial.heightSamples[z * 65 + x] = 2000;
      }
    }
    const f1 = createMaterialBindingFixture([initial]);
    const clipmap = createMockClipmapHost(f1.engine, f1.material, [initial]);
    const snapshotPyramids = (c: TerrainClipmap) =>
      ((c as any)._regionHeightPyramids as any[]).map((p) => ({
        blockMinY: p.blockMinY.slice(),
        blockMaxY: p.blockMaxY.slice(),
        summaryMinY: p.summaryMinY.slice(),
        summaryMaxY: p.summaryMaxY.slice()
      }));
    const baselinePyramids = snapshotPyramids(clipmap);

    // Edit: CARVE down the 62000 peak to 12000 (lowers blockMaxY AND lowers blockMinY!)
    // AND FILL the 2000 pit up to 33000 (raises blockMinY!)
    const carved = { ...initial, heightSamples: initial.heightSamples.slice() };
    for (let z = 15; z <= 18; z++) {
      for (let x = 15; x <= 18; x++) {
        carved.heightSamples[z * 65 + x] = 12000;
      }
    }
    for (let z = 34; z <= 37; z++) {
      for (let x = 34; x <= 37; x++) {
        carved.heightSamples[z * 65 + x] = 33000;
      }
    }

    const prepared = await clipmap.prepareRegionUpdateAsync({ sources: [carved] }, { reuseDerivedAtlases: true });
    prepared.commit();
    const incrementalPyramids = snapshotPyramids(clipmap);

    // Build a completely cold TerrainClipmap from `carved` and assert 100% bit-exact Float32Array equality
    const fCold = createMaterialBindingFixture([carved]);
    const coldClipmap = createMockClipmapHost(fCold.engine, fCold.material, [carved]);
    const coldPyramids = snapshotPyramids(coldClipmap);
    expect(incrementalPyramids).toEqual(coldPyramids);

    // Rollback must restore exact baseline pyramids
    prepared.rollback();
    expect(snapshotPyramids(clipmap)).toEqual(baselinePyramids);
    prepared.discard();

    // Direct updateHeightRegion carving a patch also matches cold rebuild bit-for-bit
    const patchSize = 6;
    const patchSamples = new Uint16Array(patchSize * patchSize).fill(9000);
    clipmap.updateHeightRegion({
      regionId: initial.id,
      sampleOrigin: [14, 14],
      sampleSize: [patchSize, patchSize],
      samples: patchSamples
    });
    const patchedSource = { ...initial, heightSamples: initial.heightSamples.slice() };
    for (let dz = 0; dz < patchSize; dz++) {
      for (let dx = 0; dx < patchSize; dx++) {
        patchedSource.heightSamples[(14 + dz) * 65 + (14 + dx)] = 9000;
      }
    }
    const fColdPatched = createMaterialBindingFixture([patchedSource]);
    const coldPatchedClipmap = createMockClipmapHost(fColdPatched.engine, fColdPatched.material, [patchedSource]);
    expect(snapshotPyramids(clipmap)).toEqual(snapshotPyramids(coldPatchedClipmap));

    clipmap.destroy();
    coldClipmap.destroy();
    coldPatchedClipmap.destroy();
  });

  it("skips normal/hydrology on alphamap-only updates and performs in-place sub-rect uploads with pixel-exact rollback on height edits", async () => {
    const initial = createTerrainSource(33, 28000);
    const f = createMaterialBindingFixture([initial], true);
    const initialTextureCount = gpu.textures.length;
    const normalTex = f.data.get("material_TerrainNormalAtlas") as (typeof gpu.textures)[number];
    const puddleTex = f.data.get("material_TerrainPuddleAtlas") as (typeof gpu.textures)[number];
    const alphaTex = gpu.textures.find((t) => t.width === f.alphaSize[0] && t.height === f.alphaSize[1] && t !== normalTex && t !== puddleTex)!;

    const normalUploadsBefore = normalTex.uploads.length;
    const puddleUploadsBefore = puddleTex.uploads.length;
    const alphaBeforeBytes = alphaTex.pixels.slice();

    // 1. Alphamap-only edit (heightsChanged === false): 0 new textures, 0 normal/puddle uploads, sub-rect alpha upload
    const nextAlpha = new Uint8Array(f.alphaSize[0] * f.alphaSize[1] * 4).fill(64);
    nextAlpha[(5 * f.alphaSize[0] + 7) * 4] = 220;
    const alphaOnly = await f.binding.prepareRegionUpdateAsync!(
      {
        sources: [initial],
        alphamaps: [
          {
            regionId: initial.id,
            mapIndex: 0,
            sampleSize: f.alphaSize,
            pixels: nextAlpha
          }
        ]
      },
      { reuseDerivedAtlases: true }
    );
    expect(alphaOnly.heightsChanged).toBe(false);
    alphaOnly.commit();
    expect(gpu.textures.length).toBe(initialTextureCount);
    expect(normalTex.uploads.length).toBe(normalUploadsBefore);
    expect(puddleTex.uploads.length).toBe(puddleUploadsBefore);
    expect(alphaTex.uploads.at(-1)).toEqual([7, 5, 1, 1]);
    alphaOnly.rollback();
    expect(alphaTex.pixels).toEqual(alphaBeforeBytes);
    alphaOnly.discard();

    // 2. Local height basin edit with reuseDerivedAtlases: 0 new Texture2D allocations, pixel-exact commit & rollback
    const normalBeforeBytes = normalTex.pixels.slice();
    const puddleBeforeBytes = puddleTex.pixels.slice();
    const hydrologyBefore = f.binding.puddleHydrology.pixels.slice();

    const dug = { ...initial, heightSamples: initial.heightSamples.slice() };
    for (let z = 12; z <= 20; z++) {
      for (let x = 12; x <= 20; x++) {
        dug.heightSamples[z * 33 + x] = 8000;
      }
    }
    const heightEdit = await f.binding.prepareRegionUpdateAsync!({ sources: [dug] }, { reuseDerivedAtlases: true });
    expect(heightEdit.heightsChanged).toBe(true);
    expect(heightEdit.heightDirtyRects?.get(initial.id)).toEqual({ x: 12, z: 12, width: 9, height: 9 });
    expect(gpu.textures.length).toBe(initialTextureCount);

    heightEdit.commit();
    expect(f.data.get("material_TerrainNormalAtlas")).toBe(normalTex);
    expect(f.data.get("material_TerrainPuddleAtlas")).toBe(puddleTex);
    expect(gpu.textures.length).toBe(initialTextureCount);

    const expectedNormals = packTerrainNormalAtlas([dug], packTerrainHeightAtlas([dug], 2048));
    const expectedHydrology = new TerrainPuddleHydrologyCompiler([dug], 2048).compile();
    expect(normalTex.pixels).toEqual(expectedNormals);
    expect(puddleTex.pixels).toEqual(expectedHydrology.pixels);
    expect(f.binding.puddleHydrology.pixels).toEqual(expectedHydrology.pixels);
    expect(f.binding.puddleHydrology.basinCount).toBe(expectedHydrology.basinCount);

    // Rollback must restore 100% of normal & puddle pixels in-place
    heightEdit.rollback();
    expect(normalTex.pixels).toEqual(normalBeforeBytes);
    expect(puddleTex.pixels).toEqual(puddleBeforeBytes);
    expect(f.binding.puddleHydrology.pixels).toEqual(hydrologyBefore);

    // Re-commit and finalize must keep reused textures alive (not destroyed!)
    heightEdit.commit();
    heightEdit.finalize();
    expect(normalTex.destroyed).toBe(false);
    expect(puddleTex.destroyed).toBe(false);
    expect(normalTex.pixels).toEqual(expectedNormals);
    expect(puddleTex.pixels).toEqual(expectedHydrology.pixels);

    f.binding.destroy();
    expect(normalTex.destroyed).toBe(true);
    expect(puddleTex.destroyed).toBe(true);
  });
});

describe("Shard B Round 2 — V8 long-frame root-cause eliminations (water_digLake & terrain_hill)", () => {
  it("yields a real rAF frame on first yieldSeedWorldPreparationTask after >16ms Worker gap and splits commit/afterCommit onto separate visible frames", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("document", { visibilityState: "visible" });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    let fakeNow = 50_000;
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow);

    // Simulate >16ms gap after Worker onmessage + 30ms synchronous work: first checkpoint MUST schedule rAF
    const firstYield = yieldSeedWorldPreparationTask();
    expect(rafCallbacks).toHaveLength(1);
    fakeNow = 50_016;
    rafCallbacks[0]!(fakeNow);
    await firstYield;

    // Subsequent checkpoint 1.5ms later (<4.5ms within same slice) must fast-path without scheduling a second rAF
    fakeNow = 50_017.5;
    await yieldSeedWorldPreparationTask();
    expect(rafCallbacks).toHaveLength(1);

    // Verify PlanningSession.beginProjectEdit().activate separates commit() and afterCommit() by one visible frame
    const events: string[] = [];
    const doc = createSeedPlanningDocument(1);
    doc.entities.world.components.population = {
      values: { villageMin: 0, villageMax: 0, buildingMin: 0, buildingMax: 0 }
    };
    const session = new PlanningSession(
      exportPlanningRecipe(doc),
      async (d, prev) => generatePlanningDocument(d, prev),
      doc,
      {
        preparePublication: async (_d, _r, ctx) => {
          if (!ctx.projectTransaction) return undefined;
          return {
            commit: () => events.push("commit"),
            afterCommit: async () => {
              events.push("afterCommit");
            },
            discard: () => {}
          };
        }
      }
    );
    await session.initialize();

    const tx = session.beginProjectEdit();
    const draftDoc = tx.session.export();
    draftDoc.authoredResources = [
      {
        resourceId: "tree-single-r2",
        resourceType: "vegetation-brush",
        properties: {
          category: "tree",
          plantKind: "tree",
          distributionKind: "single",
          x: session.result!.plan.spawn.x + 8,
          z: session.result!.plan.spawn.z + 8,
          radiusMetres: 1,
          densityScale: 1,
          requestedPlantCount: 1
        }
      }
    ];
    expect((await tx.session.load(draftDoc)).status).toBe("accepted");
    await tx.prepare(new AbortController().signal);
    tx.commit();

    const rafBeforeActivate = rafCallbacks.length;
    const activatePromise = tx.activate();
    // Wait a microtask/macrotask tick: commit() must have fired, while afterCommit() awaits rAF
    await new Promise((r) => setTimeout(r, 2));
    expect(events).toEqual(["commit"]);
    expect(rafCallbacks.length).toBe(rafBeforeActivate + 1);

    fakeNow += 16;
    rafCallbacks.at(-1)!(fakeNow);
    await activatePromise;
    expect(events).toEqual(["commit", "afterCommit"]);
  }, 60000);

  it("keeps water.digLake on local-native gate across real initializePlanningWater + exportPlanningScene/importPlanningScene round-trip", async () => {
    const doc = createSeedPlanningDocument(1);
    const session = new PlanningSession(exportPlanningRecipe(doc), undefined, doc);
    await session.initialize();
    const beforeDoc = session.export();
    const beforePlan = session.result!.plan;
    const beforeCompiled = compilePlanningSeedWorldData(beforePlan, {
      height: planningHeightmap(beforePlan),
      alpha: planningAlphamap(beforePlan)
    });
    const fakePrevious = {
      plan: beforePlan,
      data: stripPlanningTerrainNormalSamples(beforeCompiled),
      revision: beforeDoc.revision,
      vegetation: {},
      world: { exactPrefabs: { exactInstances: [] }, applyAuthoringHeightPatch: () => {} },
      masonry: { terrainEditPending: false }
    } as any;

    const lakeId = "lake:authored:dig-lake-scene-roundtrip";
    const hmap = planningHeightmap(beforePlan);
    const landQueries = [beforePlan.land, ...beforePlan.islands].map((o) => createPlanningRingQuery(o));
    const waterQueries = beforePlan.waters.map((w) => createPlanningRingQuery(w.outline));
    let shoreline: { id: string; ring: string; x: number; z: number }[] | undefined;
    let refLevel = 0;
    for (let radiusOffset = 18; radiusOffset <= 120 && !shoreline; radiusOffset += 12) {
      for (let dir = 0; dir < 8; dir++) {
        const theta = (dir / 8) * Math.PI * 2;
        const cx = beforePlan.spawn.x + Math.cos(theta) * radiusOffset;
        const cz = beforePlan.spawn.z + Math.sin(theta) * radiusOffset;
        const candidateRing = Array.from({ length: 8 }, (_, idx) => {
          const angle = (idx / 8) * Math.PI * 2;
          return {
            id: `${lakeId}:shore:0:${idx}`,
            ring: "shore",
            x: cx + Math.cos(angle) * 8,
            z: cz + Math.sin(angle) * 8
          };
        });
        if (!landQueries.some((land) => land.containsPolygon(candidateRing))) continue;
        if (waterQueries.some((water) => water.overlapsPolygon(candidateRing))) continue;
        const collarMin = planningLakeCollarMinHeight(beforePlan, candidateRing, (p) => hmap.sample(p));
        if (collarMin > 0.5) {
          shoreline = candidateRing;
          refLevel = Math.fround(collarMin - 0.15);
          break;
        }
      }
    }
    expect(shoreline).toBeDefined();
    const receipt = await session.createWater({
      kind: "lake",
      id: lakeId,
      parameters: {
        referenceLevel: refLevel,
        levelOffsetM: 0,
        depthM: 2.0,
        bankWidthM: 3.0,
        allowCarving: true,
        shoreline: shoreline!
      }
    });
    expect(receipt.status).toBe("accepted");
    const afterResult = session.result!;

    // Run real initializePlanningWater + exportPlanningScene -> JSON -> importPlanningScene round-trip
    const virtualFiles: Record<string, string> = {};
    const fakeDraft = {
      preview: () => ({ project: { scene: "Main.scene", files: [] }, contents: virtualFiles }),
      writeDocument: (path: string, content: string) => {
        virtualFiles[path] = content;
      }
    } as any;
    const initialized = initializePlanningWater(fakeDraft, session.export(), beforePlan);
    const sceneAsset = exportPlanningScene(initialized);
    const afterRoundTrip = importPlanningScene(JSON.parse(JSON.stringify(sceneAsset)));

    expect(
      planningSurfacePublicationGate(fakePrevious, beforeDoc, afterRoundTrip, afterResult, false, undefined, true)
    ).toBeUndefined();
  }, 60000);

  it("reuses groundProjection across field.hash mutations and reuses PlanningNaturalVegetation caches across Worker postMessage clones", async () => {
    const doc = createSeedPlanningDocument(1);
    const session = new PlanningSession(exportPlanningRecipe(doc), undefined, doc);
    await session.initialize();
    const basePlan = session.result!.plan;
    const baseHeight = planningHeightmap(basePlan);
    const baseCompiled = compilePlanningSeedWorldData(basePlan, {
      height: baseHeight,
      alpha: planningAlphamap(basePlan)
    });
    const assets: PlanningPlantAsset[] = PLANT_SPECIES.map((species) => ({
      id: species.id,
      height: species.category === "tree" ? 16 : species.category === "shrub" ? 1.8 : 0.45,
      radius: species.category === "tree" ? 3.5 : species.category === "shrub" ? 0.8 : 0.2,
      footprintArea: species.category === "tree" ? 4.0 : 0.35,
      bounds: {
        min: [-1, 0, -1],
        max: [1, species.category === "tree" ? 16 : species.category === "shrub" ? 1.8 : 0.45, 1]
      }
    }));

    // 1. Project initial ground population (simulating what PublishedPlanningSeedScene.data.population stores)
    const signal = new AbortController().signal;
    const firstProjected = await preparePlanningNaturalGroundPopulation(
      baseCompiled.population,
      18,
      basePlan,
      assets,
      signal
    );

    // Apply a local terrain-patch hill edit -> Worker produces a detached IslandPlan & mutated grass field.hash
    const hillDoc = session.export();
    hillDoc.authoredResources = [
      ...(hillDoc.authoredResources ?? []),
      {
        resourceId: "hill-r2-test",
        resourceType: "terrain-patch",
        properties: {
          x: basePlan.spawn.x + 25,
          z: basePlan.spawn.z + 25,
          radiusMetres: 18,
          heightDeltaMetres: 18
        }
      }
    ];
    expect((await session.load(hillDoc)).status).toBe("accepted");
    // structuredClone simulates PlanningWorker postMessage detaching every reference
    const clonedHillPlan = structuredClone(session.result!.plan);
    const hillHeight = planningHeightmap(clonedHillPlan);
    const hillCompiled = compilePlanningSeedWorldData(clonedHillPlan, {
      height: hillHeight,
      alpha: planningAlphamap(clonedHillPlan)
    });

    // Incremental preparePlanningNaturalGroundPopulation (receiving `firstProjected` as `previous`)
    // must match cold synchronous projection bit-for-bit even though `field.hash` changed
    const incrementalProjected = await preparePlanningNaturalGroundPopulation(
      hillCompiled.population,
      18,
      clonedHillPlan,
      assets,
      signal,
      firstProjected
    );
    const coldProjected = planningNaturalGroundPopulation(hillCompiled.population, 18, clonedHillPlan, assets);
    expect(incrementalProjected.detailDensityFields.length).toBe(coldProjected.detailDensityFields.length);
    for (let i = 0; i < coldProjected.detailDensityFields.length; i++) {
      const inc = incrementalProjected.detailDensityFields[i]!;
      const cold = coldProjected.detailDensityFields[i]!;
      expect(inc.samples).toEqual(cold.samples);
      expect(inc.hash).toBe(cold.hash);
      expect(inc.heightRangeMetres?.samples).toEqual(cold.heightRangeMetres?.samples);
    }

    // 2. PlanningNaturalVegetation constructor must reuse densityField, flowerCoverage, footprints,
    // and naturalTrees (with Y-reprojection) across structuredClone(plan) + changed heightmap
    const basePlanner = new PlanningNaturalVegetation(
      basePlan,
      baseHeight,
      baseCompiled.fields,
      firstProjected,
      assets
    );
    const warmHillPlanner = new PlanningNaturalVegetation(
      clonedHillPlan,
      hillHeight,
      hillCompiled.fields,
      incrementalProjected,
      assets,
      undefined,
      undefined,
      basePlanner
    );
    expect(warmHillPlanner.reusedCacheStats).toEqual({
      footprints: true,
      naturalTrees: true,
      flowerCoverage: true,
      densityField: true
    });
    const coldHillPlanner = new PlanningNaturalVegetation(
      clonedHillPlan,
      hillHeight,
      hillCompiled.fields,
      coldProjected,
      assets
    );
    expect(warmHillPlanner.trees).toEqual(coldHillPlanner.trees);
    expect(warmHillPlanner.anchors).toEqual(coldHillPlanner.anchors);
  }, 120000);

  it("runs sparse dirtyPatch height tween without full-atlas re-uploads even when a +18m hill changes heightDecode.scale", () => {
    const res = 65;
    const prevSamples = new Uint16Array(res * res).fill(16384); // -10 + 0.25 * 40 = 0m
    const prevFields = {
      rootSeed: 1,
      sizeMetres: 256,
      heightResolution: res,
      surfaceResolution: res - 1,
      heightSamples: prevSamples,
      heightDecode: { offset: -10, scale: 40 }
    } as any;

    // Expand global scale from 40 -> 60 (+18m hill), re-encoding untouched 0m terrain to round((0 - (-10))/60 * 65535) = 10923
    const baseNewCode = Math.round((10 / 60) * 65535);
    const nextSamples = new Uint16Array(res * res).fill(baseNewCode);
    for (let row = 28; row <= 36; row++) {
      for (let col = 28; col <= 36; col++) {
        // +18m peak => (18 - (-10)) / 60 * 65535 = 30583
        nextSamples[row * res + col] = Math.round((28 / 60) * 65535);
      }
    }
    const nextFields = {
      ...prevFields,
      heightSamples: nextSamples,
      heightDecode: { offset: -10, scale: 60 }
    } as any;

    const framePatches: { sampleOrigin: readonly [number, number]; sampleSize: readonly [number, number]; samples: Uint16Array }[] = [];
    const runtime = Object.create(SeedWorldTerrainRuntime.prototype) as any;
    runtime._destroyed = false;
    runtime._heightTransition = undefined;
    runtime._residentHeightSamples = prevSamples;
    runtime.root = { scene: { shaderData: { setVector3() {}, setFloat() {} } } };
    runtime.clipmap = {
      renderMaterials: [],
      updateHeightRegionFrame: (patch: any) => {
        framePatches.push({
          sampleOrigin: patch.sampleOrigin,
          sampleSize: patch.sampleSize,
          samples: patch.samples.slice()
        });
      }
    };
    runtime.population = { applyAuthoringHeightFrame() {} };
    runtime.applyAuthoringHeightPatch = () => {};

    let completed = false;
    runtime.playLocalHeightTransition(
      prevFields,
      nextFields,
      { minimumX: 100, minimumZ: 100, maximumX: 160, maximumZ: 160 },
      1.0,
      undefined,
      () => {
        completed = true;
      }
    );

    // Advance 3 intermediate tween frames + final completion frame
    runtime._terrainEditWave(0.25);
    runtime._terrainEditWave(0.5);
    runtime._terrainEditWave(1.0);
    expect(completed).toBe(true);
    expect(framePatches.length).toBeGreaterThanOrEqual(4);

    // EVERY single frame (including frame 0 and final frame) must upload ONLY the 11x11 dirtyPatch (27..37), NEVER 65x65!
    for (const patch of framePatches) {
      expect(patch.sampleOrigin).toEqual([27, 27]);
      expect(patch.sampleSize).toEqual([11, 11]);
    }
    // Final frame center sample must equal exact target peak height code
    const finalPatch = framePatches.at(-1)!;
    expect(finalPatch.samples[5 * 11 + 5]).toBe(Math.round((28 / 60) * 65535));
  });
});

describe("Shard B Round 3 — CR Findings (B-1, B-3) & Composite Draft Vegetation Fast Path (S-1)", () => {
  it("B-1: converges TerrainClipmap height pyramids and segment vertical bounds across transient heightDecode frames and partial settlements", () => {
    const baseSource = createTerrainSource(65, 16384); // ~0m baseline
    const f = createMaterialBindingFixture([baseSource], false);
    const clipmap = createMockClipmapHost(f.engine, f.material, [baseSource]);
    clipmap.snap({ x: 128, y: 20, z: 128 } as any);

    const readMaxSegmentBoundY = () => {
      let maxY = -Infinity;
      for (const seg of (clipmap as any)._segments) {
        const bounds = (seg.renderer as any)._verticalBounds;
        if (bounds && bounds[1] > maxY) maxY = bounds[1];
      }
      const pyramids = (clipmap as any)._regionHeightPyramids as { summaryMaxY: Float32Array }[];
      let summaryMax = -Infinity;
      for (const v of pyramids[0]!.summaryMaxY) if (v > summaryMax) summaryMax = v;
      return { rendererMaxY: maxY, summaryMax };
    };

    const baselineMax = readMaxSegmentBoundY().summaryMax;

    // Scenario 1: updateHeightRegionFrame WITH heightDecode raises peak to 65535 (+30m), then prepareRegionUpdate commits same samples
    const raisedSource: TerrainClipmapRegionSource = {
      ...baseSource,
      heightSamples: baseSource.heightSamples.slice()
    };
    const sub4x4 = new Uint16Array(16).fill(65535);
    for (let z = 0; z < 4; z++) {
      for (let x = 0; x < 4; x++) {
        raisedSource.heightSamples[(20 + z) * 65 + (20 + x)] = 65535;
      }
    }
    clipmap.updateHeightRegionFrame({
      regionId: baseSource.id,
      sampleOrigin: [20, 20],
      sampleSize: [4, 4],
      samples: sub4x4,
      heightDecode: { offset: baseSource.heightDecodeOffset, scale: baseSource.heightDecodeScale }
    });
    const prepared1 = clipmap.prepareRegionUpdate({ sources: [raisedSource] });
    prepared1.commit();
    // Pyramid summaryMax MUST reflect the +30m peak (decodeOffset -10 + 40 = 30)
    expect(readMaxSegmentBoundY().summaryMax).toBeCloseTo(30, 3);
    // Rollback must restore pre-commit pyramid & frame state, then re-commit + finalize locks +30m
    prepared1.rollback();
    expect(readMaxSegmentBoundY().summaryMax).toBeCloseTo(baselineMax, 3);
    prepared1.commit();
    prepared1.finalize();
    expect(readMaxSegmentBoundY().summaryMax).toBeCloseTo(30, 3);

    // Scenario 2: updateHeightRegionFrame WITHOUT heightDecode temporarily flattens the +30m peak back down,
    // then prepareRegionUpdate({ sources: [raisedSource] }) restores it (heightsChanged === false, heightDirtyRects.size > 0)
    const flattenedSub = new Uint16Array(16).fill(16384);
    clipmap.updateHeightRegionFrame({
      regionId: baseSource.id,
      sampleOrigin: [20, 20],
      sampleSize: [4, 4],
      samples: flattenedSub
    });
    expect(readMaxSegmentBoundY().summaryMax).toBeCloseTo(baselineMax, 3);
    const prepared2 = clipmap.prepareRegionUpdate({ sources: [raisedSource] });
    expect(prepared2.heightsChanged).toBe(false);
    prepared2.commit();
    prepared2.finalize();
    expect(readMaxSegmentBoundY().summaryMax).toBeCloseTo(30, 3);

    // Scenario 3: updateHeightRegionFrame WITH heightDecode raises R_1 ([4,4,4,4] -> 65535) on a clean base,
    // followed by updateHeightRegionFrame WITHOUT heightDecode updating disjoint R_2 ([48,48,4,4] -> 49151 = +20m)
    const resetClip = clipmap.prepareRegionUpdate({ sources: [baseSource] });
    resetClip.commit();
    resetClip.finalize();
    expect(readMaxSegmentBoundY().summaryMax).toBeCloseTo(baselineMax, 3);

    clipmap.updateHeightRegionFrame({
      regionId: baseSource.id,
      sampleOrigin: [4, 4],
      sampleSize: [4, 4],
      samples: new Uint16Array(16).fill(65535),
      heightDecode: { offset: baseSource.heightDecodeOffset, scale: baseSource.heightDecodeScale }
    });
    clipmap.updateHeightRegionFrame({
      regionId: baseSource.id,
      sampleOrigin: [48, 48],
      sampleSize: [4, 4],
      samples: new Uint16Array(16).fill(49151)
    });
    // Both R_1 (+30m) and R_2 (+20m) must be reconciled into the settled pyramid!
    expect(readMaxSegmentBoundY().summaryMax).toBeCloseTo(30, 3);
    const pyr = ((clipmap as any)._regionHeightPyramids as { blockMaxY: Float32Array; blockCols: number }[])[0]!;
    const r2BlockIdx = Math.floor(48 / 16) * pyr.blockCols + Math.floor(48 / 16);
    expect(pyr.blockMaxY[r2BlockIdx]).toBeCloseTo(-10 + (49151 / 65535) * 40, 2);

    clipmap.destroy();
    f.binding.destroy();
  });

  it("B-3: destroys already-fulfilled LOD ProceduralPlantLibraryRuntime instances on mid-flight abort and serializes concurrent ensureGpuAssetsForWorld calls", async () => {
    const runtime = Object.create(PlanningNaturalVegetationRuntime.prototype) as any;
    const makeMockEntity = () => ({
      engine: { resourceManager: {} },
      isActive: false,
      createChild: () => makeMockEntity(),
      destroy() {}
    });
    Object.assign(runtime, {
      disposed: false,
      owner: makeMockEntity(),
      resourceRoot: makeMockEntity(),
      camera: {},
      library: { stonePlacements: [] },
      loadedProceduralIds: new Set<string>(),
      metadataSources: new Map([
        [
          "custom-flower-proc",
          {
            entry: { id: "custom-flower-proc" },
            bounds: { min: [-0.2, 0, -0.2], max: [0.2, 0.5, 0.2] },
            lodCount: 4
          }
        ]
      ]),
      libraries: [],
      sources: [new Map(), new Map(), new Map()],
      plantAssets: [],
      gpuAssetEnsureQueue: Promise.resolve(),
      collectRequiredGpuAssetIds: () => ({
        assetIds: new Set(["custom-flower-proc"]),
        needsCompanionRocks: false
      }),
      configureLibraryMaterial: () => ({}),
      buildPlantAssetsFromMetadata: () => [{ id: "custom-flower-proc" }]
    });

    vi.spyOn(ProceduralPlantMaterials, "loadProceduralPlantMaterialBindings").mockResolvedValue({
      colorForSlot: () => [1, 1, 1],
      ensureAssets: async () => {},
      destroy: vi.fn()
    } as any);

    const fakeCatalog = {
      levels: [new Map(), new Map(), new Map()],
      ensureAssets: vi.fn(async () => {}),
      destroy: vi.fn()
    };
    vi.spyOn(PlantSpeciesSources, "load").mockResolvedValue(fakeCatalog as any);

    const destroyedLods: number[] = [];
    let releaseLod0!: () => void;
    const abort1 = new AbortController();

    const loadSpy = vi.spyOn(ProceduralPlantLibraryRuntime, "load").mockImplementation(async (opts: any) => {
      if (opts.lod === 0 && opts.signal === abort1.signal) {
        await new Promise<void>((resolve, reject) => {
          releaseLod0 = resolve;
          opts.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
            once: true
          });
        });
      }
      return {
        setShadows() {},
        getPlacementSources: () => [
          {
            entry: { id: "custom-flower-proc" },
            bounds: { min: [-0.2, 0, -0.2], max: [0.2, 0.6, 0.2] },
            rendererBindings: [],
            renderers: []
          }
        ],
        destroy: () => {
          destroyedLods.push(opts.lod);
        }
      } as any;
    });

    const dummyPlan = { parameters: { seed: 1, width: 256, depth: 256 } } as any;
    const p1 = runtime.ensureGpuAssetsForWorld(dummyPlan, {} as any, [], abort1.signal);
    const p2 = runtime.ensureGpuAssetsForWorld(dummyPlan, {} as any, [], new AbortController().signal);

    // Let lod=2 and lod=3 fulfill first while lod=0 hangs
    await new Promise((r) => setTimeout(r, 10));
    abort1.abort();
    releaseLod0?.();

    await expect(p1).rejects.toThrow();
    // Fulfilled lod=2 and lod=3 from p1 MUST have been destroyed immediately with 0 leak into runtime.libraries!
    expect(destroyedLods.sort()).toEqual([2, 3]);

    // Queued p2 (with healthy signal) must then enter lock, load cleanly, and populate libraries + plantAssets
    await expect(p2).resolves.toBeUndefined();
    expect(runtime.libraries).toHaveLength(3);
    expect(runtime.loadedProceduralIds.has("custom-flower-proc")).toBe(true);
    expect(runtime.plantAssets).toEqual([{ id: "custom-flower-proc" }]);
    expect(loadSpy).toHaveBeenCalledTimes(6); // 3 from aborted p1 + 3 from succeeded p2
  });

  it("S-1: executes composite draft vegetation.create + world.remove + vegetation.update(colorOverride) + world.query without recomputing natural trees and recovers inheritPlanningHeightmap across detached clones", async () => {
    const rawDoc = createSeedPlanningDocument(1);
    rawDoc.entities.world.components.population = {
      values: { villageMin: 0, villageMax: 0, buildingMin: 0, buildingMax: 0 }
    };
    const planning = new PlanningSession(
      exportPlanningRecipe(rawDoc),
      async (d, prev) => generatePlanningDocument(d, prev),
      rawDoc
    );
    await planning.initialize();
    const publishedPlan = planning.result!.plan;
    const hmap = planningHeightmap(publishedPlan);
    const compiled = compilePlanningSeedWorldData(publishedPlan, {
      height: hmap,
      alpha: planningAlphamap(publishedPlan)
    });

    // Verify inheritPlanningHeightmap recovers across a detached structuredClone lacking snapshotKeys
    const detachedPrev = structuredClone(publishedPlan);
    const derivedChild = { ...detachedPrev, flowerRegions: [] };
    expect(inheritPlanningHeightmap(derivedChild, detachedPrev)).toBe(true);
    expect(cachedPlanningHeightmap(derivedChild)).toBe(hmap);

    const plantAssets: PlanningPlantAsset[] = PLANT_SPECIES.map((species) => ({
      id: species.id,
      height: species.category === "tree" ? 16 : species.category === "shrub" ? 1.8 : 0.45,
      radius: species.category === "tree" ? 3.5 : species.category === "shrub" ? 0.8 : 0.2,
      footprintArea: species.category === "tree" ? 4.0 : 0.35,
      bounds: {
        min: [-1, 0, -1],
        max: [1, species.category === "tree" ? 16 : species.category === "shrub" ? 1.8 : 0.45, 1]
      }
    }));
    const projectedPop = planningNaturalGroundPopulation(compiled.population, 18, publishedPlan, plantAssets);
    const planner = new PlanningNaturalVegetation(publishedPlan, hmap, compiled.fields, projectedPop, plantAssets);
    expect(planner.trees.length).toBeGreaterThan(50);

    // Count heightmap.sample calls to prove natural trees (~hundreds/thousands) are NEVER re-sampled/re-solved in draft!
    let heightSampleCalls = 0;
    const wrappedHmap = {
      ...hmap,
      sample: (pt: { x: number; z: number }) => {
        heightSampleCalls++;
        return hmap.sample(pt);
      }
    };

    const fakeVegRuntime = {
      plantAssets,
      generatedNaturalTrees: planner.trees,
      activeExcludedAssetIds: new Set<string>(),
      terrainHeightmap: wrappedHmap,
      residentAcceptedCounts: { tree: planner.trees.length, shrub: 0, flower: 0, grass: 0 },
      getAuthoringSnapshot: () => ({
        trees: planner.trees,
        authoredPlantIds: [],
        flowers: publishedPlan.flowerRegions ?? [],
        seed: publishedPlan.parameters.seed
      })
    } as any;

    const liveFixture = createFixtureLiveState();
    const sessionHost = new PlanningSeedWorldSession({
      planning,
      engine: {} as any,
      root: {} as any,
      camera: { entity: { transform: { worldPosition: { x: publishedPlan.spawn.x, y: 12, z: publishedPlan.spawn.z }, worldForward: { x: 0, y: 0, z: -1 } } } } as any,
      navigation: { groundCollision: false, eyeHeight: 1.8, verticalOffset: 0 } as any,
      orbit: { target: { x: publishedPlan.spawn.x, y: 0, z: publishedPlan.spawn.z } } as any,
      lighting: {
        getSnapshot: () => ({
          timeHours: liveFixture.lighting.timeHours,
          phase: liveFixture.lighting.phase,
          playing: false,
          skyColorRgb: null,
          iblBakingEnabled: true,
          iblBake: { phase: "ready", progress: 1, publishedRevision: 1 }
        })
      } as any,
      environment: {
        weatherSystem: { getTargetSnapshot: () => ({}) },
        getSnapshot: () => ({
          season: { id: "spring", transitionProgress: 1 },
          weather: {
            precipitation: { rainRate: 0, snowRate: 0 },
            cloud: { cloudCoverage: 0.3 },
            skyLighting: { fogDensityMultiplier: 1 },
            wind: { forceMultiplier: 1, directionOffsetDegrees: 0, gustStrength: 0.1, turbulence: 0.1 },
            lightning: { frequency: 0, strength: 0 }
          },
          wind: { baseSpeedMps: 3, direction: [0, 0, -1] }
        })
      } as any,
      water: {
        system: { sample: () => ({ covered: false }), sampleDrops: () => [] },
        queryRegions: () => [],
        resolveColorBodyId: () => undefined
      } as any,
      readPublished: () => ({
        vegetation: fakeVegRuntime,
        plan: compiled.plan,
        fields: compiled.fields,
        world: {
          population: {
            treeAppearanceRevision: 0,
            residentCellCount: 0,
            residentAcceptedCounts: { tree: 0, shrub: 0, flower: 0, grass: 0 },
            submittedCounts: { tree: 0, shrub: 0, flower: 0, grass: 0 },
            getExactPopulationInstances: () => []
          },
          stones: { placementCount: 0 },
          mushrooms: { placementCount: 0 },
          lotus: { placementCount: 0 },
          exactPrefabs: { exactInstances: [] }
        } as any,
        surface: compiled.surfaceIntent,
        sourcePlan: publishedPlan
      }),
      setWorldInputEnabled: () => {},
      isActive: () => true
    });

    const signal = new AbortController().signal;
    const edit = sessionHost.application.beginEdit("composite-s1", signal);
    const runTool = async (name: string, input: unknown) => {
      const tool = edit.tools.find((t) => t.name === name)!;
      return tool.execute(tool.parseInput(input), { signal }) as Promise<any>;
    };

    try {
      heightSampleCalls = 0;
      const [ox, oz] = sessionHost.port.readWorldState()!.world.origin;
      const sx = publishedPlan.spawn.x + ox;
      const sz = publishedPlan.spawn.z + oz;
      const posTarget = (x: number, z: number) => ({
        anchor: { kind: "position", x, z },
        relation: { kind: "at" }
      });

      // 1. Create a flower-field and immediately recolor it
      const flowerRes = await runTool("vegetation.create", {
        plant: "flower",
        distribution: { kind: "area", radiusMetres: 10 },
        target: posTarget(sx + 6, sz + 6)
      });
      expect(flowerRes.status).toBe("applied");
      const flowerRecolor = await runTool("vegetation.update", {
        ref: flowerRes.assetRef,
        patch: { colorOverride: { foliageColorRgb: [240, 90, 150] } }
      });
      expect(flowerRecolor.status).toBe("applied");

      // 2. Create a single authored tree and immediately recolor it (retaining proceduralAssetId / bounds!)
      const singleTreeRes = await runTool("vegetation.create", {
        plant: "tree",
        distribution: { kind: "single" },
        target: posTarget(sx + 10, sz - 6)
      });
      expect(singleTreeRes.status).toBe("applied");
      const singleTreeRecolor = await runTool("vegetation.update", {
        ref: singleTreeRes.assetRef,
        patch: { colorOverride: { foliageColorRgb: [220, 160, 40] } }
      });
      expect(singleTreeRecolor.status).toBe("applied");

      // 3. Create a forest area brush on an open dry meadow clearing (away from existing tree canopy, roads & water)
      //    and remove 1 natural tree in the same draft
      const roadPts = publishedPlan.routes.flatMap((r) => [...(r.points ?? []), ...(r.outline ?? [])]);
      const waterPts = publishedPlan.waters.flatMap((w) => w.outline ?? []);
      const rockPts = publishedPlan.rocks.map((rk) => rk.center);
      let meadowX = publishedPlan.spawn.x + 40;
      let meadowZ = publishedPlan.spawn.z + 40;
      outer: for (let gx = 160; gx <= 864; gx += 24) {
        for (let gz = 160; gz <= 864; gz += 24) {
          if (hmap.sample({ x: gx, z: gz }) < 5) continue;
          if (roadPts.some((p) => Math.hypot(gx - p.x, gz - p.z) < 28)) continue;
          if (waterPts.some((p) => Math.hypot(gx - p.x, gz - p.z) < 28)) continue;
          if (rockPts.some((p) => Math.hypot(gx - p.x, gz - p.z) < 24)) continue;
          if (planner.trees.some((t) => Math.hypot(gx - t.position[0], gz - t.position[2]) < 16)) continue;
          meadowX = gx;
          meadowZ = gz;
          break outer;
        }
      }
      const forestRes = await runTool("vegetation.create", {
        plant: "tree",
        distribution: { kind: "area", radiusMetres: 24 },
        target: posTarget(meadowX + ox, meadowZ + oz)
      });
      expect(forestRes.status).toBe("applied");
      expect(forestRes.created.realizedPlantCount).toBeGreaterThan(0);
      const removedNatural = planner.trees.find((t) => t.layerId === "乔木") ?? planner.trees[0]!;
      const removedNaturalKind = removedNatural.layerId === "乔木" ? "tree" : "shrub";
      const removeRes = await runTool("vegetation.delete", {
        refs: [{ id: removedNatural.id, domain: "vegetation", kind: removedNaturalKind, source: "natural" }]
      });
      expect(removeRes.status).toBe("applied");

      // 4. Query & inspect draft trees: single tree has full bounds, proceduralAssetId & headingDegrees,
      //    forest child members (population:<brushId>:...) exist with parent relation, and removed natural tree is gone!
      const inspectedSingle = await runTool("vegetation.inspect", {
        refs: [singleTreeRes.assetRef]
      });
      const singleItem = inspectedSingle.items[0];
      expect(singleItem).toBeDefined();
      expect(singleItem.bounds.maximum[1] - singleItem.bounds.minimum[1]).toBeGreaterThan(0.5);
      expect(typeof singleItem.properties.headingDegrees).toBe("number");
      expect(singleItem.properties.colorOverride.foliage.colorRgb).toEqual([220, 160, 40]);

      const childForestQuery = await runTool("vegetation.query", {
        kinds: ["tree"],
        sources: ["authored"],
        limit: 128
      });
      const childForestMember = childForestQuery.items.find(
        (item: any) =>
          item.ref.id !== singleTreeRes.assetRef.id &&
          String(item.ref.id).includes(forestRes.assetRef.id)
      );
      expect(childForestMember).toBeDefined();
      const inspectedChild = await runTool("vegetation.inspect", { refs: [childForestMember.ref] });
      expect(inspectedChild.items[0]?.relations?.parent?.id).toBe(forestRes.assetRef.id);

      const deletedQuery = await runTool("vegetation.query", {
        ids: [removedNatural.id],
        limit: 16
      });
      expect(deletedQuery.matchedCount).toBe(0);

      // Natural trees (`planner.trees.length` > 50, typically 500..3000) were NEVER re-sampled or re-solved!
      expect(heightSampleCalls).toBeLessThan(planner.trees.length);
    } finally {
      await edit.discard();
    }
  }, 60000);
});
