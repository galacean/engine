import { describe, expect, it, vi } from "vitest";
import { Camera, Entity, PrefabResource, Shader, ShaderFactory, Vector3 } from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { HeadlessEngine } from "../../rhi-null/src/HeadlessEngine";
import {
  BuildingManager,
  type BuildingDetailPrecompileOptions
} from "../src/building/parts/architecture/BuildingManager";
import {
  BuildingRuntime,
  buildingInstanceKey,
  masonryShaderFeatures
} from "../src/building/parts/architecture/BuildingRuntime";
import { BuildingOccupancyQuery } from "../src/building/runtime/BuildingOccupancyQuery";
import { createBuildingDistanceView } from "../src/building/runtime/BuildingDistanceView";
import { BuildingGlobalProxy } from "../src/building/runtime/BuildingGlobalProxy";
import { buildingGroupKey } from "../src/building/runtime/BuildingObjectIdentity";
import { ConstructionEntrance } from "../src/building/runtime/ConstructionEntrance";
import { constructionPlasterGLSL } from "../src/building/runtime/ConstructionPlasterShader";
import { registerConstructionSceneLighting } from "../src/building/runtime/ConstructionSceneLighting";
import type { ConstructionPreview } from "../src/building/runtime/ConstructionPreview";
import { MasonryLodProbe } from "../src/building/runtime/MasonryLodPolicy";
import { MasonryLodTransition } from "../src/building/runtime/MasonryLodTransition";
import { MasonryResidency } from "../src/building/runtime/MasonryResidency";
import globalProxyShadowCasterGlsl from "../src/building/runtime/MasonryGlobalProxyShadowCaster.glsl?raw";
import lodDither from "../src/building/runtime/MasonryLodDither.glsl?raw";
import { European } from "../src/building/application/European";

function makeTerrain(revision = 1) {
  return {
    revision,
    grid: {
      samples: new Uint16Array(4),
      resolution: 2,
      origin: [-10, -10] as [number, number],
      size: 20,
      decode: { offset: 0, scale: 1 }
    }
  } as any;
}

function makeMockFrame(scene: any, x = 0, z = 0) {
  const wm = new Float64Array(16);
  wm[0] = 1;
  wm[5] = 1;
  wm[10] = 1;
  wm[15] = 1;
  wm[12] = x;
  wm[14] = z;
  return {
    scene,
    destroyed: false,
    transform: { worldMatrix: { elements: wm } }
  } as any;
}

describe("BuildingRuntime boot optimizations", () => {
  it("cancels the pending frame callback when the detail yield falls back to its timer", async () => {
    vi.useFakeTimers();
    const cancelFrame = vi.fn();
    vi.stubGlobal("requestAnimationFrame", () => 42);
    vi.stubGlobal("cancelAnimationFrame", cancelFrame);
    try {
      const yieldDetailFrame = (
        BuildingRuntime.prototype as unknown as { yieldDetailFrame(): Promise<void> }
      ).yieldDetailFrame;
      const pending = yieldDetailFrame.call({ flushDepth: 0 });

      await vi.advanceTimersByTimeAsync(32);

      await pending;
      expect(cancelFrame).toHaveBeenCalledExactlyOnceWith(42);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("skips redundant flush() on initial empty prepareTerrain and sets applied on commit/rollback", async () => {
    const scene = { id: "boot-scene" };
    const frame = makeMockFrame(scene);
    const body = { id: "g0" };
    const terrain = makeTerrain(1);
    let flushCalls = 0;

    const runtime: any = {
      closed: false,
      shown: false,
      inputUpdates: 0,
      revision: 3,
      applied: -1,
      surfaceRevision: 0,
      generationSerial: 0,
      probeRevision: -1,
      frameRevision: -1,
      frameGroups: new Map(),
      frameMembers: new Map(),
      inputCacheRevision: -1,
      inputCacheTerrain: undefined,
      inputCache: new Map(),
      dirtyTransformMembers: new Set(),
      publishedTerrain: terrain,
      views: new Map(),
      entries: [],
      members: new Map([[body, { flag: false }]]),
      activeBuilds: new Set(),
      compiler: { workerLimit: 2 },
      residency: { desired: new Set(), selectionDirty: false, invalidate() {} },
      entity: { scene, destroyed: false },
      async flush() {
        flushCalls++;
      },
      readTransforms() {},
      frames: (BuildingRuntime.prototype as any).frames,
      input: (BuildingRuntime.prototype as any).input,
      acceptEntrance() {},
      refreshProbe() {},
      queriesFor: () => [],
      captureQueries: () => ({}),
      updateResidency() {},
      updateLights() {},
      prepareView: async (targetFrame: any, input: any) => ({
        kind: "profile",
        frame: targetFrame,
        signature: input.signature,
        bodies: input.bodies,
        lights: [],
        view: { root: { isActive: false, destroyed: false }, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, destroy() {} },
        cpu: { valid: true, dispose() {} },
        occupancy: { hasSameGeometry: () => false }
      }),
      host: {
        validate() {},
        isBody: () => true,
        frame: () => frame,
        collect: (f: any, bodies: any[], scopedMembers: Iterable<any>) => ({
          signature: `sig-${f === frame ? "0" : "x"}`,
          bodies,
          scopedCount: [...scopedMembers].length,
          execution: "worker",
          draft: { groups: [], parts: [] },
          placement: { position: [0, 0, 0], rotationY: 0 }
        })
      }
    };

    const candidate = await BuildingRuntime.prototype.prepareTerrain.call(runtime, terrain);
    expect(flushCalls).toBe(0);
    expect(runtime.applied).toBe(-1);

    candidate.commit();
    expect(runtime.applied).toBe(3);

    candidate.rollback();
    expect(runtime.applied).toBe(-1);

    candidate.commit();
    candidate.finalize();
    expect(runtime.applied).toBe(3);
  });

  it("fans out drain() across multiple frames concurrently and passes frame-scoped members to host.collect", async () => {
    const scene = { id: "drain-scene" };
    const frames = [makeMockFrame(scene, 0, 0), makeMockFrame(scene, 20, 0), makeMockFrame(scene, 40, 0), makeMockFrame(scene, 60, 0)];
    const members = new Map<any, any>();
    const ownerByMember = new Map<any, any>();
    for (let i = 0; i < frames.length; i++) {
      const group = { kind: "group", frameIndex: i };
      const partA = { kind: "part", frameIndex: i, idx: 0 };
      const partB = { kind: "part", frameIndex: i, idx: 1 };
      for (const m of [group, partA, partB]) {
        members.set(m, { flag: false });
        ownerByMember.set(m, frames[i]);
      }
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const seenScopedCounts: number[] = [];

    const runtime: any = {
      closed: false,
      shown: true,
      inputUpdates: 0,
      revision: 1,
      applied: -1,
      surfaceRevision: 0,
      generationSerial: 0,
      frameRevision: -1,
      frameGroups: new Map(),
      frameMembers: new Map(),
      inputCacheRevision: -1,
      inputCacheTerrain: undefined,
      inputCache: new Map(),
      dirtyTransformMembers: new Set(),
      views: new Map(),
      entries: [],
      members,
      activeBuilds: new Set(),
      compiler: { workerLimit: 2 },
      residency: { desired: new Set(), selectionDirty: false, invalidate() {} },
      entrance: { states: new Map(), remove() {} },
      entity: { scene, destroyed: false },
      readTransforms() {},
      validateBuild() {},
      frames: (BuildingRuntime.prototype as any).frames,
      input: (BuildingRuntime.prototype as any).input,
      acceptEntrance() {},
      refreshProbe() {},
      retire() {},
      prepareView: async (targetFrame: any, input: any) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight--;
        return {
          kind: "profile",
          frame: targetFrame,
          signature: input.signature,
          bodies: input.bodies,
          lights: [],
          view: { root: { isActive: false, destroyed: false }, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, destroy() {} },
          cpu: { valid: true, dispose() {} },
          occupancy: { hasSameGeometry: () => false }
        };
      },
      host: {
        validate() {},
        isBody: (m: any) => m.kind === "group",
        groupIdentity: (m: any) => `group-${m.frameIndex}`,
        frame: (m: any) => ownerByMember.get(m),
        collect: (f: any, bodies: any[], scopedMembers: Iterable<any>) => {
          const list = [...scopedMembers];
          seenScopedCounts.push(list.length);
          expect(list.every((m) => ownerByMember.get(m) === f)).toBe(true);
          return {
            signature: `sig-${bodies[0].frameIndex}`,
            bodies,
            execution: "worker",
            draft: { groups: [], parts: [] },
            placement: { position: [0, 0, 0], rotationY: 0 }
          };
        }
      }
    };

    await (BuildingRuntime.prototype as any).drain.call(runtime);
    expect(runtime.applied).toBe(1);
    expect(runtime.views.size).toBe(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(maxInFlight).toBeLessThanOrEqual(3); // workerLimit (2) + 1
    // Each of the 4 frames should receive only its own 3 members (not all 12 scene members).
    expect(seenScopedCounts).toEqual([3, 3, 3, 3]);
  });

  it("fingerprints strictly by shader features and caps prepareShaderWarmupForViews to <= 3 buildings", async () => {
    const brickGableHouse = {
      draft: {
        groups: [{ id: "g1", shared: { house: { roof: { height: 0.9, ridge_length: 1 } } } }],
        parts: [
          { group: "g1", type: "wall", unit: { source: "brick" } },
          { group: "g1", type: "roof", unit: { source: "roof_tile" } },
          { group: "g1", type: "plaster" },
          { group: "g1", type: "window" },
          { group: "g1", type: "door" }
        ]
      }
    };
    const brickGableWithDormerAndFloorBand = {
      draft: {
        groups: [{ id: "g2", shared: { house: { roof: { height: 0.9, ridge_length: 1 } } } }],
        parts: [
          { group: "g2", type: "wall", unit: { source: "brick" } },
          { group: "g2", type: "roof", unit: { source: "roof_tile" } },
          { group: "g2", type: "dormer" },
          { group: "g2", type: "floorBand", unit: { source: "brick" } },
          { group: "g2", type: "foundation", unit: { source: "brick" } },
          { group: "g2", type: "plaster" },
          { group: "g2", type: "window" },
          { group: "g2", type: "lantern" }
        ]
      }
    };
    const woodHouseWithArch = {
      draft: {
        groups: [{ id: "g3", shared: { house: { roof: { height: 0.85, ridge_length: 1 } } } }],
        parts: [
          { group: "g3", type: "wall", unit: { source: "wooden_plank" } },
          { group: "g3", type: "roof", unit: { source: "roof_tile" } },
          { group: "g3", type: "woodArch" },
          { group: "g3", type: "steps", unit: { source: "brick" } }
        ]
      }
    };

    const f1 = masonryShaderFeatures(brickGableHouse as any);
    const f2 = masonryShaderFeatures(brickGableWithDormerAndFloorBand as any);
    const f3 = masonryShaderFeatures(woodHouseWithArch as any);

    // Dormer/floorBand/foundation only add unit:brick (shared brick shader), never Cartesian part.type explosion.
    expect(f1).toEqual(new Set(["wall:brick|joint=1", "roof:roof_tile", "plaster", "window", "decoration"]));
    expect([...f2].filter((k) => !f1.has(k))).toEqual(["unit:brick"]);
    expect(f3.has("wall:wooden_plank|joint=1")).toBe(true);
    expect(f3.has("wood-arch")).toBe(true);
    expect(f3.has("stone-floor")).toBe(true);

    // Verify prepareShaderWarmupForViews caps selection to <= 3 even across 8 distinct buildings.
    const scene = { id: "warmup-scene" };
    const warmedFrames: any[] = [];
    const makeEntry = (idx: number, x: number, draft: any) => {
      const frame = makeMockFrame(scene, x, 0);
      return {
        entry: {
          kind: "profile",
          frame,
          lights: [],
          lod: 2,
          view: {
            bounds: { min: [-2, 0, -2], max: [2, 4, 2] },
            root: { getComponentsIncludeChildren: () => [] },
            warmupDetailedVisual: vi.fn(async () => {
              warmedFrames.push(idx);
            }),
            releaseDetailedVisual: vi.fn()
          },
          cpu: {
            valid: true,
            compile: async () => {
              throw new Error("stop-after-selection");
            },
            dispose() {}
          }
        },
        input: {
          assets: { _addReferCount() {} },
          draft,
          bindings: new Map(),
          terrain: undefined
        }
      };
    };

    const specs = [
      makeEntry(0, 10, brickGableHouse.draft),
      makeEntry(1, 20, brickGableWithDormerAndFloorBand.draft),
      makeEntry(2, 30, woodHouseWithArch.draft),
      makeEntry(3, 40, {
        groups: [{ id: "g4", shared: { house: { circle: true, roof: { height: 2, ridge_length: 0 } } } }],
        parts: [
          { group: "g4", type: "wall", unit: { source: "brick" } },
          { group: "g4", type: "roof", unit: { source: "brick" } }
        ]
      }),
      makeEntry(4, 50, {
        groups: [{ id: "g5", shared: { house: { circle: true, roof: { height: 2, ridge_length: 0 } } } }],
        parts: [
          { group: "g5", type: "wall", unit: { source: "wooden_plank" } },
          { group: "g5", type: "roof", unit: { source: "wooden_plank" } }
        ]
      })
    ];
    const inputByFrame = new Map(specs.map((s) => [s.entry.frame, s.input]));

    const runtime: any = {
      closed: false,
      entity: {
        scene,
        createChild: () => ({ isActive: false, destroyed: false, destroy() {} })
      },
      views: new Map(),
      entries: [],
      host: {
        camera: { entity: { transform: { worldPosition: { x: 0, y: 0, z: 0 } } } }
      },
      input: (frame: any) => inputByFrame.get(frame)
    };

    await expect(
      (BuildingRuntime.prototype as any).prepareShaderWarmupForViews.call(
        runtime,
        specs.map((s) => s.entry),
        specs.map((s) => s.entry)
      )
    ).rejects.toThrow("stop-after-selection");

    // Must never select more than 3 buildings, must always include closest (0), and greedily pick highest new-feature cover (2).
    expect(warmedFrames.length).toBeLessThanOrEqual(3);
    expect(warmedFrames).toContain(0);
    expect(warmedFrames).toContain(2);
  });

  it("fingerprints stone-hat prefabs and wall-stone frames from real European.buildHouses drafts", () => {
    const gothicWindowWall = European.buildHouses({
      id: "gothicWin",
      seed: 11,
      height: 5,
      rectangle: { center: [0, 0], size: [8, 6], rotation: 0 },
      roof: { height: 0.9, ridge_length: 1, profile: 0.6 },
      attachments: [
        {
          id: "wg",
          kind: "window",
          type: "window-gothic",
          frameMaterial: "wall",
          u: 0.15,
          bottom: 1.2,
          width: 1.2,
          height: 1.8
        }
      ]
    });
    const featuresGothicWin = masonryShaderFeatures({ draft: gothicWindowWall });
    expect(featuresGothicWin.has("decoration-stone")).toBe(true);
    expect(featuresGothicWin.has("decoration-stone-frame")).toBe(true);

    const gothicDoorWood = European.buildHouses({
      id: "gothicDoor",
      seed: 12,
      height: 5,
      rectangle: { center: [0, 0], size: [8, 6], rotation: 0 },
      roof: { height: 0.9, ridge_length: 1, profile: 0.6 },
      attachments: [{ id: "dg", kind: "door", type: "door-gothic", u: 0.15, bottom: 0, width: 1.2, height: 2.2 }]
    });
    const featuresGothicDoor = masonryShaderFeatures({ draft: gothicDoorWood });
    expect(featuresGothicDoor.has("decoration-stone")).toBe(true);
    expect(featuresGothicDoor.has("decoration-stone-frame")).toBe(false);

    const dormerWallFrame = European.buildHouses({
      id: "gothicDormer",
      seed: 13,
      height: 5,
      rectangle: { center: [0, 0], size: [10, 8], rotation: 0 },
      roof: { height: 0.9, ridge_length: 1, profile: 0.6 },
      attachments: [
        { id: "dm", kind: "window", host: "roof", type: "dormer-gothic", frameMaterial: "wall", uv: [0.5, 0.35] },
        {
          id: "eh",
          kind: "window",
          type: "dormer-gothic-half",
          u: 0.15,
          bottom: 3.4,
          width: 1.2,
          height: 1.6
        }
      ]
    });
    const featuresDormer = masonryShaderFeatures({ draft: dormerWallFrame });
    expect(featuresDormer.has("decoration-stone")).toBe(true);
    expect(featuresDormer.has("decoration-stone-frame")).toBe(true);

    // Also test a roof-only dormer-gothic with frameMaterial: "wall" (without eaveDormer) produces decoration-stone-frame.
    const roofOnlyDormer = European.buildHouses({
      id: "roofOnlyDormer",
      seed: 14,
      height: 5,
      rectangle: { center: [0, 0], size: [10, 8], rotation: 0 },
      roof: { height: 0.9, ridge_length: 1, profile: 0.6 },
      attachments: [{ id: "dm", kind: "window", host: "roof", type: "dormer-gothic", frameMaterial: "wall", uv: [0.5, 0.35] }]
    });
    const featuresRoofOnly = masonryShaderFeatures({ draft: roofOnlyDormer });
    expect(featuresRoofOnly.has("decoration-stone-frame")).toBe(true);
  });

  it("destroys late-resolving prepareView outputs without leaking when aborted/destroyed mid-prepareTerrain", async () => {
    const scene = { id: "race-scene" };
    const frameA = makeMockFrame(scene, 0, 0);
    const frameB = makeMockFrame(scene, 25, 0);
    const bodyA = { id: "gA", frame: frameA };
    const bodyB = { id: "gB", frame: frameB };
    const terrain = makeTerrain(1);
    const abortController = new AbortController();

    let resolveB!: () => void;
    const gateB = new Promise<void>((resolve) => {
      resolveB = resolve;
    });
    let destroyedA = 0;
    let destroyedB = 0;
    let disposedCpuA = 0;
    let disposedCpuB = 0;

    const runtime: any = {
      closed: false,
      shown: false,
      inputUpdates: 0,
      revision: 1,
      applied: -1,
      surfaceRevision: 0,
      generationSerial: 0,
      probeRevision: -1,
      frameRevision: -1,
      frameGroups: new Map(),
      frameMembers: new Map(),
      inputCacheRevision: -1,
      inputCacheTerrain: undefined,
      inputCache: new Map(),
      dirtyTransformMembers: new Set(),
      publishedTerrain: terrain,
      views: new Map(),
      entries: [],
      members: new Map([
        [bodyA, { flag: false }],
        [bodyB, { flag: false }]
      ]),
      activeBuilds: new Set(),
      compiler: { workerLimit: 2 },
      residency: { desired: new Set(), selectionDirty: false, invalidate() {} },
      entity: { scene, destroyed: false },
      async flush() {},
      readTransforms() {},
      frames: (BuildingRuntime.prototype as any).frames,
      input: (BuildingRuntime.prototype as any).input,
      acceptEntrance() {},
      refreshProbe() {},
      queriesFor: () => [],
      captureQueries: () => ({}),
      updateResidency() {},
      updateLights() {},
      prepareView: async (targetFrame: any, input: any) => {
        if (targetFrame === frameB) {
          await gateB;
          return {
            kind: "profile",
            frame: targetFrame,
            signature: input.signature,
            bodies: input.bodies,
            lights: [],
            view: {
              root: { isActive: false, destroyed: false },
              bounds: { min: [0, 0, 0], max: [1, 1, 1] },
              destroy: () => {
                destroyedB++;
              }
            },
            cpu: {
              valid: true,
              dispose: () => {
                disposedCpuB++;
              }
            },
            occupancy: { hasSameGeometry: () => false }
          };
        }
        return {
          kind: "profile",
          frame: targetFrame,
          signature: input.signature,
          bodies: input.bodies,
          lights: [],
          view: {
            root: { isActive: false, destroyed: false },
            bounds: { min: [0, 0, 0], max: [1, 1, 1] },
            destroy: () => {
              destroyedA++;
            }
          },
          cpu: {
            valid: true,
            dispose: () => {
              disposedCpuA++;
            }
          },
          occupancy: { hasSameGeometry: () => false }
        };
      },
      host: {
        validate() {},
        isBody: () => true,
        frame: (m: any) => m.frame,
        collect: (_f: any, bodies: any[]) => ({
          signature: `sig-${bodies[0].id}`,
          bodies,
          execution: "worker",
          draft: { groups: [], parts: [] },
          placement: { position: [0, 0, 0], rotationY: 0 }
        })
      }
    };

    const pending = BuildingRuntime.prototype.prepareTerrain.call(runtime, terrain, abortController.signal);
    // Let frameA resolve and push into `prepared` while frameB is still in flight.
    await new Promise((r) => setTimeout(r, 10));
    // Abort triggers discard() synchronously -> destroys frameA and sets finished=true.
    abortController.abort(new DOMException("Aborted", "AbortError"));
    expect(destroyedA).toBe(1);
    expect(disposedCpuA).toBe(1);

    // Now frameB finishes late after discard(); must be destroyed immediately, never leaked.
    resolveB();
    await expect(pending).rejects.toThrow();
    expect(destroyedB).toBe(1);
    expect(disposedCpuB).toBe(1);
  });

  it("yields via rAF (with 24ms fallback) and precompiles hidden staged views during flush() when canYieldAndPrecompileDuringFlush is true", async () => {
    vi.useFakeTimers();
    const requestFrame = vi.fn(() => 77);
    const cancelFrame = vi.fn();
    vi.stubGlobal("requestAnimationFrame", requestFrame);
    vi.stubGlobal("cancelAnimationFrame", cancelFrame);
    try {
      const yieldDetailFrame = (
        BuildingRuntime.prototype as unknown as { yieldDetailFrame(): Promise<void> }
      ).yieldDetailFrame;

      // Default startup / headless behavior: flushDepth > 0 uses setTimeout(0) without touching rAF.
      const startupPending = yieldDetailFrame.call({ flushDepth: 1 });
      await vi.advanceTimersByTimeAsync(1);
      await startupPending;
      expect(requestFrame).not.toHaveBeenCalled();

      // Post-ready live flush behavior: canYieldAndPrecompileDuringFlush() === true uses rAF with 24ms fallback.
      const runtimePending = yieldDetailFrame.call({
        flushDepth: 1,
        canYieldAndPrecompileDuringFlush: () => true
      });
      expect(requestFrame).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(24);
      await runtimePending;
      expect(cancelFrame).toHaveBeenCalledExactlyOnceWith(77);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }

    // Verify drain() holds newly prepared views inactive (isActive = false) until precompileDetailRenderers finishes.
    const scene = { id: "runtime-flush-scene" };
    const frame = makeMockFrame(scene, 0, 0);
    const group = { kind: "group", frameIndex: 0 };
    const viewRoot = { isActive: false, destroyed: false };
    let resolvePrecompile!: () => void;
    let precompileRootActiveDuringWarmup: boolean | undefined;
    const precompileDetailRenderers = vi.fn(
      (root: any) =>
        new Promise<void>((resolve) => {
          precompileRootActiveDuringWarmup = root.isActive;
          resolvePrecompile = resolve;
        })
    );

    const runtime: any = {
      closed: false,
      shown: true,
      flushDepth: 1,
      canYieldAndPrecompileDuringFlush: () => true,
      inputUpdates: 0,
      revision: 1,
      applied: -1,
      surfaceRevision: 0,
      generationSerial: 0,
      frameRevision: -1,
      frameGroups: new Map(),
      frameMembers: new Map(),
      inputCacheRevision: -1,
      inputCacheTerrain: undefined,
      inputCache: new Map(),
      dirtyTransformMembers: new Set(),
      lightDescriptors: [],
      views: new Map(),
      entries: [],
      members: new Map([[group, { flag: false }]]),
      activeBuilds: new Set(),
      compiler: { workerLimit: 1 },
      residency: { desired: new Set(), selectionDirty: false, invalidate() {} },
      entrance: { states: new Map(), remove() {} },
      entity: { scene, destroyed: false },
      readTransforms() {},
      validateBuild() {},
      frames: (BuildingRuntime.prototype as any).frames,
      input: (BuildingRuntime.prototype as any).input,
      acceptEntrance() {},
      refreshProbe() {},
      retire() {},
      prepareView: async (targetFrame: any, input: any) => ({
        kind: "profile",
        frame: targetFrame,
        signature: input.signature,
        bodies: input.bodies,
        lights: [],
        view: { root: viewRoot, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, destroy() {} },
        cpu: { valid: true, dispose() {} },
        occupancy: { hasSameGeometry: () => false }
      }),
      host: {
        validate() {},
        isBody: () => true,
        groupIdentity: () => "group-0",
        frame: () => frame,
        precompileDetailRenderers,
        collect: (_f: any, bodies: any[]) => ({
          signature: "sig-0",
          bodies,
          execution: "worker",
          draft: { groups: [], parts: [] },
          placement: { position: [0, 0, 0], rotationY: 0 }
        })
      }
    };

    const drainTask = (BuildingRuntime.prototype as any).drain.call(runtime);
    await vi.waitFor(() => {
      expect(precompileDetailRenderers).toHaveBeenCalledOnce();
    });
    expect(precompileRootActiveDuringWarmup).toBe(false);
    expect(viewRoot.isActive).toBe(false);

    resolvePrecompile();
    await drainTask;
    expect(viewRoot.isActive).toBe(true);
    expect(runtime.applied).toBe(1);
  });

  it("slices BuildingGlobalProxy.endSceneBatchAsync across frames within budgetMs and prevents onLateUpdate hijacking mid-yield", async () => {
    const scene = { destroyed: false } as any;
    const rebuilt: string[] = [];
    let simulatedNow = 100;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => simulatedNow);

    const makeBucket = (id: string, costMs: number) => ({
      id,
      costMs,
      slots: [],
      dirty: true,
      colorDirtySlots: new Set()
    });
    const b0 = makeBucket("b0", 5);
    const b1 = makeBucket("b1", 5);
    const b2 = makeBucket("b2", 1);

    const proxy = Object.assign(Object.create(BuildingGlobalProxy.prototype), {
      scene,
      root: { destroyed: false },
      destroyed: false,
      batchDepth: 0,
      asyncFlushDepth: 0,
      flushScheduled: false,
      slotsById: new Map(),
      buckets: [b0, b1, b2],
      syncSlotUniform() {},
      syncBucketVisibility() {},
      rebuildBucket(bucket: { id: string; costMs: number }) {
        rebuilt.push(bucket.id);
        simulatedNow += bucket.costMs;
      }
    }) as BuildingGlobalProxy;

    const existingSpy = vi
      .spyOn(BuildingGlobalProxy, "existing")
      .mockImplementation((s) => (s === scene ? proxy : undefined));
    try {
      BuildingGlobalProxy.beginSceneBatch(scene);
      const yieldSteps: string[][] = [];
      let resumeYield: (() => void) | undefined;
      const yieldFrame = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            yieldSteps.push([...rebuilt]);
            // Simulate GlobalProxyFlushScript.onLateUpdate firing during the yielded animation frame:
            // asyncFlushDepth > 0 MUST block flushOnLateUpdate from rebuilding remaining buckets synchronously!
            proxy.flushOnLateUpdate();
            resumeYield = resolve;
          })
      );

      const batchPromise = BuildingGlobalProxy.endSceneBatchAsync(scene, yieldFrame, 4);
      // b0 took 5ms (>= 4ms budget), so endSceneBatchAsync yields before b1 and flushOnLateUpdate did NOT hijack b1/b2.
      expect(rebuilt).toEqual(["b0"]);
      expect(yieldFrame).toHaveBeenCalledTimes(1);

      const step1 = resumeYield!;
      resumeYield = undefined;
      step1();
      await Promise.resolve();
      // b1 took 5ms (>= 4ms budget), so it yields again before b2.
      expect(rebuilt).toEqual(["b0", "b1"]);
      expect(yieldFrame).toHaveBeenCalledTimes(2);

      const step2 = resumeYield!;
      resumeYield = undefined;
      step2();
      await batchPromise;
      expect(rebuilt).toEqual(["b0", "b1", "b2"]);
      expect(yieldSteps).toEqual([["b0"], ["b0", "b1"]]);
    } finally {
      existingSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it("stages live drain() builds with real MasonryResidency & ConstructionEntrance across onUpdate ticks, forwards BuildingDetailPrecompileOptions via BuildingManager.bind, and cleanly aborts on preemption", async () => {
    registerConstructionSceneLighting();
    if (!ShaderFactory.includeMap["Masonry/GlobalProxyShadowCaster.glsl"]) {
      ShaderFactory.registerInclude("Masonry/GlobalProxyShadowCaster.glsl", globalProxyShadowCasterGlsl);
    }
    if (!ShaderFactory.includeMap["Masonry/LodDither.glsl"]) {
      ShaderFactory.registerInclude("Masonry/LodDither.glsl", lodDither);
    }
    if (!ShaderFactory.includeMap["Masonry/Plaster.glsl"]) {
      ShaderFactory.registerInclude("Masonry/Plaster.glsl", constructionPlasterGLSL);
    }
    const compiler = new ShaderCompiler();
    compiler._setIncludeMap(ShaderFactory.includeMap);
    const shaderCtor = Shader as unknown as { _shaderCompiler: ShaderCompiler | undefined };
    const previousCompiler = shaderCtor._shaderCompiler;
    shaderCtor._shaderCompiler = compiler;

    const engine = await HeadlessEngine.create();
    try {
      const scene = engine.sceneManager.activeScene!;
      const cameraEntity = scene.createRootEntity("cam");
      cameraEntity.transform.setPosition(0, 12, 120);
      cameraEntity.transform.lookAt(new Vector3(0, 0, 0));
      const camera = cameraEntity.addComponent(Camera);

      const manager = BuildingManager.forScene(scene);
      manager.assets = new PrefabResource(engine, "test-building-kit.prefab");
      manager.canYieldAndPrecompileDuringFlush = () => true;
      manager.visible = true;

      const precompileCalls: Array<{
        root: Entity;
        signal: AbortSignal;
        options?: BuildingDetailPrecompileOptions;
      }> = [];
      let resolvePrecompile: (() => void) | undefined;

      const precompileDetailRenderers = vi.fn(
        (
          root: Entity,
          signal: AbortSignal,
          _pointLights?: { readonly poolRoot?: Entity; readonly hasLights: boolean; readonly budget?: number },
          options?: BuildingDetailPrecompileOptions
        ) =>
          new Promise<void>((resolve) => {
            precompileCalls.push({ root, signal, options });
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              resolve();
            };
            resolvePrecompile = finish;
            if (signal.aborted) finish();
            else signal.addEventListener("abort", finish, { once: true });
          })
      );

      manager.bind({
        camera,
        precompileDetailRenderers
      });
      manager.publishEntrance();
      manager.startEntrance();

      // Verify real MasonryResidency and real ConstructionEntrance are wired (no stub residency!).
      expect((manager as any).residency).toBeInstanceOf(MasonryResidency);
      expect((manager as any).entrance).toBeInstanceOf(ConstructionEntrance);

      const preparedCandidates: any[] = [];
      vi.spyOn(manager as any, "prepareView").mockImplementation(
        async (targetFrame: Entity, input: any, check: () => void, signal: AbortSignal) => {
          check();
          const preview: ConstructionPreview = {
            bounds: { min: [0, 0, 0], max: [4, 3, 4] },
            parts: [
              {
                owner: "house",
                role: "brick",
                placement: "surface",
                color: [0.6, 0.5, 0.4],
                positions: [0, 0, 0, 4, 0, 0, 4, 3, 0, 0, 3, 0],
                normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
                indices: [0, 1, 2, 0, 2, 3],
                uvs: [0, 0, 1, 0, 1, 1, 0, 1]
              }
            ],
            stones: [],
            decorationParts: [],
            frames: [],
            woodArchFrames: [],
            woodArchPillars: [],
            archGroups: [],
            retainedWallUnits: []
          } as unknown as ConstructionPreview;

          const distance = await createBuildingDistanceView(
            engine,
            targetFrame,
            {
              colorOwners: [{ id: "house", seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }],
              paletteSlots: [{ seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }]
            },
            preview,
            undefined as any,
            camera,
            signal,
            { unifiedGlobalProxy: true }
          );
          distance.root.isActive = false;
          await distance.ready;
          check();

          const entranceInstanceKeys: string[] = [];
          for (const id of new Set<string>(input.groupIds.values())) {
            entranceInstanceKeys.push(buildingInstanceKey(targetFrame, buildingGroupKey(id)));
          }
          const candidate = {
            kind: "profile" as const,
            entranceStates: new Map(),
            frame: targetFrame,
            view: distance,
            signature: input.signature,
            lights: [],
            bodies: input.bodies,
            groupIds: input.groupIds,
            entranceInstanceKeys,
            occupancy: BuildingOccupancyQuery.fromSnapshot([]),
            cpu: { valid: true, dispose() {} },
            diagnostics: [],
            focus: new Map(),
            occupancyMatrix: new Float64Array(16).fill(NaN),
            lod: 2,
            transition: new MasonryLodTransition(),
            prefetch: false,
            probe: new MasonryLodProbe(distance.bounds, [0, 0, 0]),
            budgetLod: 2,
            lastUsed: performance.now(),
            priority: 0,
            visible: false,
            worldMatrix: new Float64Array(16).fill(NaN)
          };
          preparedCandidates.push(candidate);
          return candidate;
        }
      );

      // 1. New building creation: candidate stays hidden & unregistered across 2 real onUpdate ticks;
      // BuildingManager.bind forwards 4th parameter { extraRoots, extraMaterials }; entrance starts at 0 after resolve.
      const frame = manager.create(scene.createRootEntity("HouseRoot"), European.buildHouses({ id: "house" }));
      const flush1 = manager.flush();
      await vi.waitFor(() => {
        expect(precompileDetailRenderers).toHaveBeenCalledTimes(1);
      });

      const candidate1 = preparedCandidates[0]!;
      expect(precompileCalls[0]!.root).toBe(candidate1.view.root);
      expect(precompileCalls[0]!.options?.extraRoots?.length).toBeGreaterThan(0);
      expect(precompileCalls[0]!.options?.extraMaterials?.size).toBeGreaterThan(0);

      // Drive 2 real Engine ticks (real MasonryResidency + real ConstructionEntrance) while precompile is suspended.
      manager.onUpdate(1 / 60);
      manager.onUpdate(1 / 60);

      expect(candidate1.view.root.isActive).toBe(false);
      expect((manager as any).entries).not.toContain(candidate1);
      expect((manager as any).views.has(frame)).toBe(false);
      expect((manager as any).entrance.states.size).toBe(0);

      resolvePrecompile!();
      await flush1;

      expect(candidate1.view.root.isActive).toBe(true);
      expect((manager as any).entries).toContain(candidate1);
      const entranceKey = buildingInstanceKey(frame, buildingGroupKey("house"));
      expect((manager as any).entrance.states.get(entranceKey)?.progress).toBe(0);

      // First onUpdate clears newlyAccepted; second onUpdate advances progress > 0 from 0.
      manager.onUpdate(1 / 60);
      expect((manager as any).entrance.states.get(entranceKey)?.progress).toBe(0);
      manager.onUpdate(1 / 60);
      const advancedProgress = (manager as any).entrance.states.get(entranceKey)!.progress;
      expect(advancedProgress).toBeGreaterThan(0);
      expect(advancedProgress).toBeLessThan(1);

      // Settle entrance to 1 before editing existing building.
      manager.onUpdate(5.0);
      expect((manager as any).entrance.states.get(entranceKey)?.progress).toBe(1);

      // 2. Edit existing building (candidate1 -> candidate2): candidate1 stays visible with zero flicker during warmup,
      // then atomically retires when candidate2 activates.
      const wall = manager.get("house-wall-0", frame)!;
      manager.update(wall, { ...wall.definition!, unit: { "@shared": "brick", seed: 42 } });
      const flush2 = manager.flush();
      await vi.waitFor(() => {
        expect(precompileDetailRenderers).toHaveBeenCalledTimes(2);
      });

      const candidate2 = preparedCandidates[1]!;
      manager.onUpdate(1 / 60);
      manager.onUpdate(1 / 60);

      expect(candidate1.view.root.destroyed).toBe(false);
      expect(candidate1.view.root.isActive).toBe(true);
      expect(candidate2.view.root.isActive).toBe(false);
      expect((manager as any).views.get(frame)).toBe(candidate1);
      expect((manager as any).entries).toEqual([candidate1]);

      resolvePrecompile!();
      await flush2;

      expect(candidate1.view.root.destroyed).toBe(true);
      expect(candidate2.view.root.destroyed).toBe(false);
      expect(candidate2.view.root.isActive).toBe(true);
      expect((manager as any).views.get(frame)).toBe(candidate2);
      expect((manager as any).entries).toEqual([candidate2]);

      const proxy = BuildingGlobalProxy.existing(scene)!;
      expect((proxy as any).slotsById.size).toBe(1);

      // 3. Preemption during edit warmup (candidate2 -> candidate3 interrupted by beginInputUpdate()):
      // candidate3 is cleanly destroyed (no leaked GlobalProxy slot) and candidate2 remains intact & active.
      manager.update(wall, { ...wall.definition!, unit: { "@shared": "brick", seed: 99 } });
      const flush3 = manager.flush();
      await vi.waitFor(() => {
        expect(precompileDetailRenderers).toHaveBeenCalledTimes(3);
      });

      const candidate3 = preparedCandidates[2]!;
      expect(candidate3.view.root.isActive).toBe(false);
      expect((proxy as any).slotsById.size).toBe(2);

      const beginUpdatePromise = manager.beginInputUpdate();
      await expect(flush3).rejects.toMatchObject({ name: "AbortError" });
      await beginUpdatePromise;
      manager.endInputUpdate();

      expect(candidate3.view.root.destroyed).toBe(true);
      expect(candidate2.view.root.destroyed).toBe(false);
      expect(candidate2.view.root.isActive).toBe(true);
      expect((manager as any).views.get(frame)).toBe(candidate2);
      expect((manager as any).entries).toEqual([candidate2]);
      expect((proxy as any).slotsById.size).toBe(1);
    } finally {
      if (!engine.destroyed) engine.destroy();
      shaderCtor._shaderCompiler = previousCompiler;
    }
  });
});
