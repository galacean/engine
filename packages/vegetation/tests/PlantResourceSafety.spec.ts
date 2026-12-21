import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AssetType,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  IndexFormat,
  ModelMesh,
  PBRMaterial,
  SetDataOptions,
  Texture2D,
  Vector3,
  VertexElement,
  VertexElementFormat,
  type Engine,
  type JSONAsset
} from "@galacean/engine";
import { HeadlessEngine } from "../../rhi-null/src/HeadlessEngine";
import { loadPlantJSON, loadPlantParameters } from "../src/asset-assembly/ProceduralPlantResources";
import { uploadTreeAssemblyInstanceRange } from "../src/asset-assembly/TreeAssemblyInstancedMesh";
import { encodePlantParameters } from "../src/asset-assembly/PlantParameterEncoding";
import * as ProceduralShrubSource from "../src/asset-assembly/ProceduralShrubSource";
import * as TreeSpeciesCandidates from "../src/asset-assembly/TreeSpeciesCandidates";
import * as ProceduralTreeGenerator from "../src/asset-assembly/ProceduralTreeGenerator";
import { PLANT_SPECIES_CATALOG } from "../src/asset-assembly/PlantSpeciesCatalog";
import { PlantSpeciesSources } from "../src/asset-assembly/PlantSpeciesSources";

afterEach(() => {
  vi.restoreAllMocks();
});

it("restores untouched plant records before clearing the content-lost flag during a partial edit", () => {
  const staging = new Float32Array([1, 2, 3, 4, 5, 6]);
  const restored = new Float32Array(staging.length);
  const setData = vi.fn((data: Float32Array, byteOffset = 0, offset = 0, count = data.length) => {
    restored.set(data.subarray(offset, offset + count), byteOffset / Float32Array.BYTES_PER_ELEMENT);
    buffer.isContentLost = false;
  });
  const buffer = { isContentLost: true, setData };
  const storage = { staging, recordFloats: 2, instanceBuffer: buffer as unknown as Buffer };

  uploadTreeAssemblyInstanceRange(storage, 1, 1);

  expect(restored).toEqual(staging);
  expect(setData).toHaveBeenCalledWith(staging);
  staging[2] = 30;
  uploadTreeAssemblyInstanceRange(storage, 1, 1);
  expect(restored).toEqual(staging);
  expect(setData).toHaveBeenLastCalledWith(staging, 8, 2, 2, SetDataOptions.None);
});

describe("ProceduralPlantResources WeakMap caching (P1-12)", () => {
  it("delegates to ResourceManager without private _getRemoteUrl and auto-invalidates when JSONAsset changes", async () => {
    let currentAsset = { data: { version: 1, items: [{ id: "a" }] } } as unknown as JSONAsset;
    const load = vi.fn(async () => currentAsset);
    const getRemoteUrl = vi.fn(() => {
      throw new Error("_getRemoteUrl must not be accessed");
    });
    const fakeEngine = {
      resourceManager: {
        load,
        _getRemoteUrl: getRemoteUrl
      }
    } as unknown as Engine;

    const first = await loadPlantJSON<{ version: number; items: { id: string }[] }>(
      fakeEngine,
      "World/Vegetation/plant-species.json"
    );
    const second = await loadPlantJSON<{ version: number; items: { id: string }[] }>(
      fakeEngine,
      "World/Vegetation/plant-species.json"
    );
    expect(getRemoteUrl).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenNthCalledWith(1, { type: AssetType.JSON, url: "World/Vegetation/plant-species.json" });
    // Same live JSONAsset returns the same WeakMap-cached resolved object.
    expect(second).toBe(first);
    expect(first.version).toBe(1);

    // Simulating destroy() / replaceCachedResource() / blob swap: ResourceManager returns a new JSONAsset.
    currentAsset = { data: { version: 2, items: [{ id: "b" }] } } as unknown as JSONAsset;
    const third = await loadPlantJSON<{ version: number; items: { id: string }[] }>(
      fakeEngine,
      "World/Vegetation/plant-species.json"
    );
    expect(third).not.toBe(first);
    expect(third.version).toBe(2);

    // Same contract for loadPlantParameters: WeakMap<JSONAsset, WeakRef<object>> auto-invalidates on new JSONAsset.
    let paramAsset = { data: encodePlantParameters({ id: "tree-1", value: 42 }) } as unknown as JSONAsset;
    const paramLoad = vi.fn(async () => paramAsset);
    const paramEngine = { resourceManager: { load: paramLoad } } as unknown as Engine;
    const validate = vi.fn();
    const p1 = await loadPlantParameters<{ id: string; value: number }>(paramEngine, "tree.json", validate);
    const p2 = await loadPlantParameters<{ id: string; value: number }>(paramEngine, "tree.json", validate);
    expect(p2).toBe(p1);
    expect(p1).toEqual({ id: "tree-1", value: 42 });
    expect(validate).toHaveBeenCalledTimes(2);

    paramAsset = { data: encodePlantParameters({ id: "tree-1", value: 99 }) } as unknown as JSONAsset;
    const p3 = await loadPlantParameters<{ id: string; value: number }>(paramEngine, "tree.json", validate);
    expect(p3).not.toBe(p1);
    expect(p3.value).toBe(99);
  });
});

describe("PlantSpeciesSources partial shrub load cleanup (P1-13)", () => {
  it("destroys every fulfilled shrub ModelMesh without leaking when a sibling shrub load rejects", async () => {
    const shrubId = PLANT_SPECIES_CATALOG.shrubRecipes[0].id;
    const catalog = {
      assets: [],
      treeRecipes: [],
      shrubRecipes: [
        { id: shrubId, displayName: "Shrub A", materialFiles: { leaves: "a.mat" }, textures: [] },
        { id: shrubId, displayName: "Shrub B", materialFiles: { leaves: "b.mat" }, textures: [] }
      ]
    };
    const fakeEngine = {
      resourceManager: {
        load: vi.fn(async () => ({ data: catalog }))
      }
    } as unknown as Engine;
    const rootDestroy = vi.fn();
    const fakeRoot = {
      engine: fakeEngine,
      isActive: true,
      destroy: rootDestroy,
      createChild: vi.fn()
    };
    const fakeOwner = {
      engine: fakeEngine,
      createChild: vi.fn(() => fakeRoot)
    };

    const meshA0 = { destroy: vi.fn() } as unknown as ModelMesh;
    const meshA1 = { destroy: vi.fn() } as unknown as ModelMesh;
    const loadShrubSpy = vi
      .spyOn(ProceduralShrubSource, "loadCatalogShrubSource")
      .mockImplementation(async (_engine, descriptor) => {
        if (descriptor.displayName === "Shrub A") {
          return {
            lods: [
              { renderers: [{ mesh: meshA0 }, { mesh: meshA0 }] },
              { renderers: [{ mesh: meshA1 }] }
            ],
            lodGroup: { screenRelativeTransitionHeights: [0.5, 0.2] },
            geometryBounds: { min: [0, 0, 0], max: [1, 1, 1] }
          } as unknown as Awaited<ReturnType<typeof ProceduralShrubSource.loadCatalogShrubSource>>;
        }
        throw new Error("simulated shrub B load failure");
      });

    await expect(
      PlantSpeciesSources.load(
        fakeOwner as unknown as Parameters<typeof PlantSpeciesSources.load>[0],
        [0, 2, 3],
        new Set([shrubId])
      )
    ).rejects.toThrow("simulated shrub B load failure");

    expect(loadShrubSpy).toHaveBeenCalledTimes(2);
    // Every fulfilled shrub mesh must be destroyed exactly once (zero leaked GPU meshes).
    expect(meshA0.destroy).toHaveBeenCalledTimes(1);
    expect(meshA1.destroy).toHaveBeenCalledTimes(1);
    expect(rootDestroy).toHaveBeenCalledTimes(1);
  });
});

function createMultiVboModelMesh(engine: Engine, label: string) {
  const mesh = new ModelMesh(engine, label);
  const vb1 = new Buffer(engine, BufferBindFlag.VertexBuffer, new Float32Array(6), BufferUsage.Static);
  const vb2 = new Buffer(engine, BufferBindFlag.VertexBuffer, new Float32Array(6), BufferUsage.Static);
  mesh.setVertexElements([
    new VertexElement("TEXCOORD_0", 0, VertexElementFormat.Vector2, 1),
    new VertexElement("TEXCOORD_1", 0, VertexElementFormat.Vector2, 2)
  ]);
  mesh.setVertexBufferBinding(vb1, 8, 1);
  mesh.setVertexBufferBinding(vb2, 8, 2);
  mesh.setPositions([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
  mesh.setIndices(new Uint16Array([0, 1, 2]));
  mesh.addSubMesh(0, 3);
  mesh.uploadData(true);
  const vb0 = mesh.vertexBufferBindings[0]!.buffer;
  const ib = (mesh as unknown as { _primitive: { indexBufferBinding: { buffer: Buffer } } })._primitive
    .indexBufferBinding.buffer;
  mesh.bounds.min.set(-1, 0, -1);
  mesh.bounds.max.set(1, 5, 1);
  return { mesh, buffers: [vb0, vb1, vb2, ib] };
}

describe("PlantSpeciesSources in-frame force-destroy & concurrent queue safety (B-2 & B-4)", () => {
  it("force-destroys all external VBOs, IB, cloned materials, and leaf textures during _frameInProcess=true while keeping source textures ref-clean", async () => {
    const engine = await HeadlessEngine.create();
    (engine.canvas as unknown as { _webCanvas: unknown })._webCanvas = {
      getContext: () => ({ MAX_TEXTURE_SIZE: 0x0d33, getParameter: () => 4096 })
    };
    try {
      const root = engine.sceneManager.activeScene.createRootEntity("Owner");
      const treeId = PLANT_SPECIES_CATALOG.treeRecipes[0]!.id;
      const shrubId = PLANT_SPECIES_CATALOG.shrubRecipes[0]!.id;

      const sharedBarkTex = new Texture2D(engine, 2, 2);
      const sharedLeafTex = new Texture2D(engine, 2, 2);
      const sharedShrubTex = new Texture2D(engine, 2, 2);

      const sourceTrunkMat = new PBRMaterial(engine);
      sourceTrunkMat.baseTexture = sharedBarkTex;
      const sourceLeafMat = new PBRMaterial(engine);
      sourceLeafMat.baseTexture = sharedLeafTex;
      const sourceShrubMat = new PBRMaterial(engine);
      sourceShrubMat.baseTexture = sharedShrubTex;

      const baselineBarkRef = (sharedBarkTex as unknown as { _refCount: number })._refCount;
      const baselineLeafRef = (sharedLeafTex as unknown as { _refCount: number })._refCount;
      const baselineShrubRef = (sharedShrubTex as unknown as { _refCount: number })._refCount;

      const createdMeshes: ModelMesh[] = [];
      const createdBuffers: Buffer[] = [];

      vi.spyOn(engine.resourceManager, "load").mockImplementation((async () => ({
        data: {
          ...PLANT_SPECIES_CATALOG,
          shrubRecipes: [PLANT_SPECIES_CATALOG.shrubRecipes[0]!]
        }
      })) as any);

      vi.spyOn(TreeSpeciesCandidates, "loadTreeSpeciesCandidates").mockImplementation(async () => [
        {
          id: treeId,
          label: "Test Tree",
          trunkMaterial: sourceTrunkMat,
          leafMaterial: sourceLeafMat,
          leafMask: sharedLeafTex,
          lodGroup: { screenRelativeTransitionHeights: [0.4, 0.15] },
          proceduralRuntime: {
            leafCountTuning: {},
            distributionTuning: {},
            leafCardTuning: {},
            billboardTuning: {},
            foliageLodScales: [1, 1, 1, 1],
            triangleBudget: 1000,
            preserveLeafMaterialFeatures: false
          }
        } as any
      ]);

      vi.spyOn(ProceduralTreeGenerator, "createProceduralTreeMeshesForLods").mockImplementation((_eng, _rec, lods) =>
        lods.map((lodIdx) => {
          const trunk = createMultiVboModelMesh(engine, `trunk-${lodIdx}`);
          const crown = createMultiVboModelMesh(engine, `crown-${lodIdx}`);
          createdMeshes.push(trunk.mesh, crown.mesh);
          createdBuffers.push(...trunk.buffers, ...crown.buffers);
          return {
            trunk: trunk.mesh,
            crown: crown.mesh,
            generatedHeight: 8,
            leafNormalField: { origin: [0, 3, 0] as const, radialBlend: 0.5 },
            leafGpuFrameScale: [1, 1, 0, lodIdx] as const,
            leafGpuFrames: [
              {
                leafId: 0,
                pivot: [0, 2, 0] as const,
                right: [1, 0, 0] as const,
                up: [0, 1, 0] as const,
                normal: [0, 0, 1] as const,
                width: 0.3,
                height: 0.3,
                tangentHandedness: 1 as const,
                canopyNormalMomentByLod: [
                  [0, 1, 0],
                  [0, 1, 0],
                  [0, 1, 0],
                  [0, 1, 0]
                ] as const,
                canopyOpticalDepthByLod: [0.2, 0.2, 0.2, 0.2] as const
              }
            ]
          } as any;
        })
      );

      vi.spyOn(ProceduralShrubSource, "loadCatalogShrubSource").mockImplementation(async () => {
        const lod0 = createMultiVboModelMesh(engine, "shrub-lod0");
        const lod1 = createMultiVboModelMesh(engine, "shrub-lod1");
        createdMeshes.push(lod0.mesh, lod1.mesh);
        createdBuffers.push(...lod0.buffers, ...lod1.buffers);
        return {
          lods: [
            { renderers: [{ mesh: lod0.mesh, material: sourceShrubMat }] },
            { renderers: [{ mesh: lod1.mesh, material: sourceShrubMat }] }
          ],
          lodGroup: { screenRelativeTransitionHeights: [0.35, 0.1] },
          geometryBounds: { min: [-0.5, 0, -0.5], max: [0.5, 1.2, 0.5] }
        } as any;
      });

      const sources = await PlantSpeciesSources.load(root, [0, 2, 3], new Set([treeId, shrubId]));
      const internalFrames = (sources as unknown as { frames: { texture: Texture2D }[] }).frames.map((f) => f.texture);
      const internalMaterials = [...(sources as unknown as { materials: Set<PBRMaterial> }).materials];
      expect(createdMeshes.length).toBe(8);
      expect(createdBuffers.length).toBe(32);
      expect(internalFrames.length).toBe(1);
      expect(internalMaterials.length).toBe(3);

      // Simulate active engine frame so Entity.destroy() & EngineObject.destroy() enter deferred _pendingDestroyObjects!
      const engineFrame = engine as unknown as {
        _frameInProcess: boolean;
        _processPendingDestroyObjects(): void;
      };
      engineFrame._frameInProcess = true;
      sources.destroy();

      // While the frame is still in progress, force-destroy(true) + renderer detachment MUST queue every mesh,
      // external VBO [0..2], IB, cloned material, and leaf GPU texture into pendingDestroy (whereas without force=true
      // and detachment, _refCount > 0 caused destroy() to silently return false with pendingDestroy === false!).
      for (const mesh of createdMeshes) expect(mesh.pendingDestroy || mesh.destroyed).toBe(true);
      for (const buf of createdBuffers) expect(buf.pendingDestroy || buf.destroyed).toBe(true);
      for (const mat of internalMaterials) expect(mat.pendingDestroy || mat.destroyed).toBe(true);
      for (const tex of internalFrames) expect(tex.pendingDestroy || tex.destroyed).toBe(true);

      // Flush end-of-frame pending destroys: every owned GPU resource MUST now be 100% destroyed
      engineFrame._frameInProcess = false;
      engineFrame._processPendingDestroyObjects();

      for (const mesh of createdMeshes) expect(mesh.destroyed).toBe(true);
      for (const buf of createdBuffers) expect(buf.destroyed).toBe(true);
      for (const mat of internalMaterials) expect(mat.destroyed).toBe(true);
      for (const tex of internalFrames) expect(tex.destroyed).toBe(true);

      // Source materials and shared textures must remain alive with exact baseline _refCount!
      expect(sourceTrunkMat.destroyed).toBe(false);
      expect(sourceLeafMat.destroyed).toBe(false);
      expect(sourceShrubMat.destroyed).toBe(false);
      expect(sharedBarkTex.destroyed).toBe(false);
      expect(sharedLeafTex.destroyed).toBe(false);
      expect(sharedShrubTex.destroyed).toBe(false);
      expect((sharedBarkTex as unknown as { _refCount: number })._refCount).toBe(baselineBarkRef);
      expect((sharedLeafTex as unknown as { _refCount: number })._refCount).toBe(baselineLeafRef);
      expect((sharedShrubTex as unknown as { _refCount: number })._refCount).toBe(baselineShrubRef);

      // Also verify mid-frame AbortSignal abort cleans up staged tree VBOs/meshes under _frameInProcess=true
      engineFrame._frameInProcess = true;
      const stagedAbortMeshes: ModelMesh[] = [];
      const stagedAbortBuffers: Buffer[] = [];
      const abortCtrl = new AbortController();
      vi.spyOn(ProceduralTreeGenerator, "createProceduralTreeMeshesForLods").mockImplementationOnce((_eng, _rec, lods) =>
        lods.map((lodIdx) => {
          const trunk = createMultiVboModelMesh(engine, `abort-trunk-${lodIdx}`);
          const crown = createMultiVboModelMesh(engine, `abort-crown-${lodIdx}`);
          stagedAbortMeshes.push(trunk.mesh, crown.mesh);
          stagedAbortBuffers.push(...trunk.buffers, ...crown.buffers);
          return { trunk: trunk.mesh, crown: crown.mesh } as any;
        })
      );
      let yieldCallCount = 0;
      const abortingBudget = {
        async yieldIfNeeded(sig?: AbortSignal) {
          yieldCallCount++;
          if (yieldCallCount === 2) {
            abortCtrl.abort();
          }
          sig?.throwIfAborted();
        }
      };
      await expect(
        PlantSpeciesSources.load(root, [0, 2, 3], new Set([treeId]), {
          signal: abortCtrl.signal,
          frameBudget: abortingBudget
        })
      ).rejects.toThrow();
      expect(stagedAbortMeshes.length).toBe(6);
      for (const m of stagedAbortMeshes) expect(m.pendingDestroy || m.destroyed).toBe(true);
      for (const b of stagedAbortBuffers) expect(b.pendingDestroy || b.destroyed).toBe(true);
      engineFrame._frameInProcess = false;
      engineFrame._processPendingDestroyObjects();
      for (const m of stagedAbortMeshes) expect(m.destroyed).toBe(true);
      for (const b of stagedAbortBuffers) expect(b.destroyed).toBe(true);
    } finally {
      (engine as unknown as { _frameInProcess: boolean })._frameInProcess = false;
      engine.destroy();
    }
  });

  it("serializes concurrent ensureAssets calls without duplicate uploads, isolates caller AbortSignals, and exits immediately if aborted while queued", async () => {
    const engine = await HeadlessEngine.create();
    (engine.canvas as unknown as { _webCanvas: unknown })._webCanvas = {
      getContext: () => ({ MAX_TEXTURE_SIZE: 0x0d33, getParameter: () => 4096 })
    };
    try {
      const root = engine.sceneManager.activeScene.createRootEntity("QueueOwner");
      const shrubId = PLANT_SPECIES_CATALOG.shrubRecipes[0]!.id;
      const sourceShrubMat = new PBRMaterial(engine);

      vi.spyOn(engine.resourceManager, "load").mockImplementation((async () => ({
        data: {
          ...PLANT_SPECIES_CATALOG,
          shrubRecipes: [PLANT_SPECIES_CATALOG.shrubRecipes[0]!]
        }
      })) as any);

      let releaseFirstLoad!: () => void;
      let loadShrubCount = 0;
      vi.spyOn(ProceduralShrubSource, "loadCatalogShrubSource").mockImplementation(async () => {
        loadShrubCount++;
        if (loadShrubCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstLoad = resolve;
          });
        }
        const lod0 = createMultiVboModelMesh(engine, `q-shrub-0-${loadShrubCount}`);
        return {
          lods: [{ renderers: [{ mesh: lod0.mesh, material: sourceShrubMat }] }],
          lodGroup: { screenRelativeTransitionHeights: [0.3] },
          geometryBounds: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }
        } as any;
      });

      const sources = await PlantSpeciesSources.load(root, [0, 2, 3], new Set());

      // 1. Call 1 starts and blocks; Call 2 (queued) aborts while waiting -> Call 2 rejects immediately;
      //    Call 3 (queued with healthy signal) deduplicates after Call 1 finishes (loadShrubCount === 1)!
      const sig1 = new AbortController();
      const sigQueuedAbort = new AbortController();
      const sig3 = new AbortController();

      const p1 = sources.ensureAssets(new Set([shrubId]), { signal: sig1.signal });
      await new Promise((r) => setTimeout(r, 5));
      const pQueuedAbort = sources.ensureAssets(new Set([shrubId]), { signal: sigQueuedAbort.signal });
      const p3 = sources.ensureAssets(new Set([shrubId]), { signal: sig3.signal });

      sigQueuedAbort.abort();
      await expect(pQueuedAbort).rejects.toThrow();

      releaseFirstLoad();
      await Promise.all([p1, p3]);
      expect(loadShrubCount).toBe(1);
      expect(sources.levels[0]!.has(shrubId)).toBe(true);
      sources.destroy();

      // 2. When Call A aborts mid-load, queued Call B with its own healthy signal is NOT poisoned and completes cleanly!
      const sources2 = await PlantSpeciesSources.load(root, [0, 2, 3], new Set());
      let releaseCallA!: () => void;
      loadShrubCount = 0;
      vi.spyOn(ProceduralShrubSource, "loadCatalogShrubSource").mockImplementation(async () => {
        loadShrubCount++;
        if (loadShrubCount === 1) {
          await new Promise<void>((resolve) => {
            releaseCallA = resolve;
          });
        }
        const lod0 = createMultiVboModelMesh(engine, `q2-shrub-${loadShrubCount}`);
        return {
          lods: [{ renderers: [{ mesh: lod0.mesh, material: sourceShrubMat }] }],
          lodGroup: { screenRelativeTransitionHeights: [0.3] },
          geometryBounds: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }
        } as any;
      });

      const abortA = new AbortController();
      const healthyB = new AbortController();
      const callA = sources2.ensureAssets(new Set([shrubId]), { signal: abortA.signal });
      const callB = sources2.ensureAssets(new Set([shrubId]), { signal: healthyB.signal });
      await new Promise((r) => setTimeout(r, 5));
      abortA.abort();
      releaseCallA();

      await expect(callA).rejects.toThrow();
      await expect(callB).resolves.toBeUndefined();
      expect(loadShrubCount).toBe(2);
      expect(sources2.levels[0]!.has(shrubId)).toBe(true);
      sources2.destroy();
    } finally {
      engine.destroy();
    }
  });
});
