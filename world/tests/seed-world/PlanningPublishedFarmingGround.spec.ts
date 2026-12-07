import { initialBuildingDrafts } from "@galacean/engine-world-planning/masonry/BuildingInitialDraft.ts";
import { prepareBuildingCpu } from "@galacean/engine-building/building/parts/architecture/BuildingCpu.ts";
import { constructionGeometry } from "../../../packages/building/tests/fixtures/constructionGeometry";
import { describe, expect, it, vi } from "vitest";
import { acceptedPlanningFarmingGround } from "../../demos/seed-world/src/planning/spatial/farming/PlanningFarmingAcceptedGround";
import { createPlanningFarmingTerrainQuery } from "../../demos/seed-world/src/planning/spatial/farming/PlanningFarmingTerrain";
import {
  publishedPlanningFarmingGround,
  type PlanningBuildingOccupancyOwner,
  type PlanningFarmingTerrain
} from "../../demos/seed-world/src/planning/spatial/farming/PlanningPublishedFarmingGround";
import { Matrix, Vector3 } from "@galacean/engine";
import { BuildingOccupancyQuery } from "@galacean/engine-building/building/runtime/BuildingOccupancyQuery.ts";
import { ConstructionSurfaceQuery } from "@galacean/engine-building/building/runtime/ConstructionSurfaceQuery.ts";
import { PLANNING_FARMING_DEFAULTS } from "@galacean/engine-world-planning/spatial/farming/PlanningFarmingComponent.ts";
import type { IslandPlan } from "@galacean/engine-world-planning/semantic-study/IslandPlanModel.ts";

const rectangle = [
  { x: 0, z: 0 },
  { x: 20, z: 0 },
  { x: 20, z: 20 },
  { x: 0, z: 20 }
];
const plan: IslandPlan = {
  parameters: { width: 20, depth: 20, seed: 1, valleyWidth: 0, riverWidth: 0, mountainHeight: 0 },
  land: rectangle,
  islands: [],
  rocks: [],
  buildings: [],
  mountains: [],
  waters: [],
  routes: [],
  places: [],
  bridges: [],
  sights: [],
  regions: [],
  ridges: [],
  supports: [],
  slopes: [],
  spawn: { x: 0, z: 0 },
  prompt: "",
  raster: { heightSamples: 2, alphaSamples: 2, spacing: 20 },
  farming: {
    farmId: "farm",
    groundId: "ground",
    managementOutline: rectangle,
    poiId: null,
    planningRevision: 1,
    options: PLANNING_FARMING_DEFAULTS,
    placementCheck: { state: "ready", issues: [] },
    accessCheck: { state: "ready", issues: [] }
  }
};
const fields: PlanningFarmingTerrain = {
  sizeMetres: 20,
  worldOrigin: [0, 0],
  heightDecode: { offset: 0, scale: 1 },
  heightResolution: 2,
  heightSamples: new Uint16Array(4),
  surfaceResolution: 2,
  rockySlopeWeight: new Uint8Array(4),
  materialWeights: Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0])
};
const bounds = (x: number) => ({ minimumX: x - 0.5, maximumX: x + 0.5, minimumZ: 9.5, maximumZ: 10.5 });
const wall = (x: number) => BuildingOccupancyQuery.fromPreview([{
  owner: "house", material: "wall", uvs: [],
  positions: [x, 0, 9, x, 3, 9, x, 0, 11], indices: [0, 1, 2]
}]);

describe("published farming ground host facts", () => {
  it("checks rendered standalone rocks that are outside the layout group array", () => {
    const rockPlan = {
      ...plan,
      landscapes: [
        {
          id: "rock",
          ownerId: "poi",
          kind: "rock",
          center: { x: 10, z: 10 },
          width: 2,
          depth: 2,
          height: 3,
          yaw: 0,
          baseHeight: 0
        }
      ]
    } as IslandPlan;
    const view = publishedPlanningFarmingGround(rockPlan, fields, 1, () => false);
    expect(view.inspectBounds("ground", bounds(10)).blocked).toBe(true);
    expect(view.inspectBounds("ground", bounds(3)).blocked).toBe(false);
  });
  it("uses accepted building occupancy and keeps an old ground capture independent of later surface replacement", () => {
    let current = wall(8);
    const owner: PlanningBuildingOccupancyOwner = {
      get bounds() {
        return current.bounds;
      },
      captureOccupancyQuery() {
        const captured = current;
        return Object.freeze({ intersectBounds: captured.intersectBounds.bind(captured) });
      }
    };
    const old = publishedPlanningFarmingGround(plan, fields, 1, () => false, undefined, owner);
    expect(old.inspectBounds("ground", bounds(8)).blocked).toBe(true);
    current = wall(12);
    const next = publishedPlanningFarmingGround(plan, fields, 2, () => false, undefined, owner);
    expect(next.inspectBounds("ground", bounds(8)).blocked).toBe(false);
    expect(next.inspectBounds("ground", bounds(12)).blocked).toBe(true);
    expect(old.inspectBounds("ground", bounds(8)).blocked).toBe(true);
    expect(old.inspectBounds("ground", bounds(12)).blocked).toBe(false);
  });
});

it("uses current building occupancy without retaining a ghost planning OBB after replacement or deletion", () => {
  const planned = {
    ...plan,
    buildings: [
      {
        id: "house",
        regionId: "poi",
        center: { x: 10, z: 10 },
        width: 6,
        depth: 6,
        height: 6,
        yaw: 0,
        baseHeight: 0,
        outline: []
      }
    ]
  } as IslandPlan;
  const actual = wall(12);
  const owner = { bounds: actual.bounds, captureOccupancyQuery: () => actual };
  const view = publishedPlanningFarmingGround(planned, fields, 1, () => false, undefined, owner);
  expect(view.inspectBounds("ground", bounds(12)).blocked).toBe(true);
  expect(view.inspectBounds("ground", bounds(8)).blocked).toBe(false);
  const deleted = publishedPlanningFarmingGround(planned, fields, 2, () => false, undefined, {
    bounds: [],
    captureOccupancyQuery: () => BuildingOccupancyQuery.fromSnapshot([])
  });
  expect(deleted.inspectBounds("ground", bounds(12)).blocked).toBe(false);
});

it("refreshes farming against published building occupancy, excludes ghost OBBs and preserves captures", async () => {
  const source: IslandPlan = {
    ...plan,
    buildings: [
      {
        id: "house",
        regionId: "poi",
        center: { x: 10, z: 10 },
        width: 4,
        depth: 4,
        height: 6,
        yaw: 0,
        baseHeight: 0,
        outline: []
      }
    ]
  };
  const group = initialBuildingDrafts(source, constructionGeometry)[0];
  const capture = async () => {
    const geometry = await prepareBuildingCpu(
      group.draft,
      { samples: new Uint16Array(4), resolution: 2, origin: [0, 0], size: 20, decode: { offset: 0, scale: 1 } },
      constructionGeometry,
      { frame: { position: group.position, rotationY: 0 } }
    );
    const matrix = new Matrix();
    Matrix.translation(new Vector3(...group.position), matrix);
    const query = BuildingOccupancyQuery.fromSnapshot(geometry.occupancy).transformed(matrix);
    expect(geometry.preview.structuralParts).toBeUndefined();
    expect(geometry).not.toHaveProperty("structure");
    return { bounds: query.bounds, captureOccupancyQuery: () => query };
  };
  const before = publishedPlanningFarmingGround(source, fields, 1, () => false, undefined, await capture());
  expect(before.inspectBounds("ground", bounds(10)).blocked).toBe(true);
  // The author removes the roof: its slopes and what stands on them.
  const roofs = new Set(group.draft.parts.filter((p) => p.type === "roof" || p.type === "spire").map((p) => p.id));
  group.draft.parts = group.draft.parts.filter((p) => !roofs.has(p.id));
  group.draft.connections = (group.draft.connections ?? []).filter(
    (c) =>
      !(c.kind === "attach"
        ? roofs.has(c.guest) || c.hosts.some((h) => roofs.has(h.part))
        : c.parts.some((k) => roofs.has(k)))
  );
  const after = publishedPlanningFarmingGround(source, fields, 2, () => false, undefined, await capture());
  // A wall envelope continues to reserve the building footprint after roof removal.
  expect(after.inspectBounds("ground", bounds(10)).blocked).toBe(true);
  expect(before.inspectBounds("ground", bounds(10)).blocked).toBe(true);
  const deleted = publishedPlanningFarmingGround(source, fields, 3, () => false, undefined, {
    bounds: [],
    captureOccupancyQuery: () => BuildingOccupancyQuery.fromSnapshot([])
  });
  expect(deleted.inspectBounds("ground", bounds(10)).blocked).toBe(false);
  expect(before.inspectBounds("ground", bounds(10)).blocked).toBe(true);
});

it("clips translated triangles exactly, keeps broad-phase empty corners clear and detaches query inputs", () => {
  const part = {
    owner: "roof",
    material: "wall" as const,
    uvs: [],
    positions: [0, 0, 0, 4, 0, 0, 0, 0, 4],
    indices: [0, 1, 2]
  };
  const query = new ConstructionSurfaceQuery([part], [10, 3, 20], (id) => id);
  expect(query.bounds).toEqual([{ min: [10, 3, 20], max: [14, 3, 24] }]);
  // No triangle vertex lies in this box, but the triangle covers its roof plane.
  expect(query.intersectBounds([10.5, 0, 20.5], [11, 4, 21])).toEqual({ building: "roof", subject: "roof" });
  expect(query.intersectBounds([13, 0, 23], [14, 4, 24])).toBeNull();
  expect(query.intersectBounds([10, 3, 20], [10, 3, 20])).not.toBeNull();
  expect(query.intersectBounds([10, 4, 20], [14, 5, 24])).toBeNull();
  expect(() => query.intersectBounds([11, 0, 20], [10, 4, 24])).toThrow(/ordered/i);
  part.positions.fill(100);
  part.indices.fill(0);
  const detached = query.bounds;
  detached[0].max[1] = 100;
  expect(query.bounds[0].max[1]).toBe(3);
  expect(query.intersectBounds([10.5, 0, 20.5], [11, 4, 21])).not.toBeNull();
});

it("queries published terrain arrays without slicing and passes terrain to accepted ground raycast", () => {
  const sloped: PlanningFarmingTerrain = {
    sizeMetres: 20,
    worldOrigin: [0, 0],
    heightDecode: { offset: 0, scale: 1 },
    heightResolution: 2,
    heightSamples: new Uint16Array(4),
    surfaceHeights: new Float32Array([0, 4, 0, 4]),
    surfaceResolution: 2,
    rockySlopeWeight: new Uint8Array([255, 255, 255, 255]),
    materialWeights: new Uint8Array(16)
  };
  const slices = [
    vi.spyOn(sloped.heightSamples, "slice"),
    vi.spyOn(sloped.surfaceHeights!, "slice"),
    vi.spyOn(sloped.rockySlopeWeight, "slice"),
    vi.spyOn(sloped.materialWeights, "slice")
  ];
  const terrain = createPlanningFarmingTerrainQuery(sloped);
  expect(terrain.sample(10, 10)?.position[1]).toBeCloseTo(2, 5);
  expect(terrain.sampleHeight(10, 10)).toBeCloseTo(2, 5);
  expect(terrain.sampleHeight(3.7, 12.4)).toBeCloseTo(terrain.sample(3.7, 12.4)!.position[1], 6);
  expect(terrain.sampleHeight(-1, 5)).toBeNull();
  for (const spy of slices) expect(spy).not.toHaveBeenCalled();

  const legacy = { ...sloped, surfaceHeights: undefined };
  const legacyTerrain = createPlanningFarmingTerrainQuery(legacy);
  expect(legacyTerrain.sampleHeight(3.7, 12.4)).toBeCloseTo(legacyTerrain.sample(3.7, 12.4)!.position[1], 6);
  expect(legacyTerrain.sampleHeight(25, 5)).toBeNull();

  const view = acceptedPlanningFarmingGround(
    sloped,
    1,
    "ground",
    {
      grid: { originX: 0, originZ: 0, cellSize: 2, rows: 2, columns: 2 },
      plots: [],
      storage: { layout: { groundId: "ground", containers: [] }, containers: [] }
    },
    () => undefined,
    () => {
      throw new Error("physical ground should not be queried by raycast");
    },
    { containers: [], crops: {} }
  );
  for (const spy of slices) expect(spy).not.toHaveBeenCalled();
  const hit = view.raycast({ origin: [10, 5, 10], direction: [0, -1, 0] }, 10);
  expect(hit).not.toBeNull();
  expect(hit!.surface).toBe("rock");
  expect(hit!.position[1]).toBeCloseTo(2, 4);
  expect(hit!.normal[0]).toBeLessThan(0);
});

it("raycast steps through terrain.sampleHeight and only resolves full GroundSample on hit", async () => {
  const { createPlanningFarmingGroundView } = await import(
    "@galacean/engine-world-planning/spatial/farming/PlanningFarmingGround"
  );
  const sampleSpy = vi.fn((x: number, z: number) => ({
    position: [x, 1, z] as const,
    normal: [0, 1, 0] as const,
    surface: "soil" as const
  }));
  const sampleHeightSpy = vi.fn((_x: number, _z: number) => 1);
  const view = createPlanningFarmingGroundView({
    revision: 1,
    groundId: "ground",
    domains: [[{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 20 }, { x: 0, z: 20 }]],
    height: () => 1,
    underwater: () => false,
    blocked: () => false,
    terrain: {
      sample: sampleSpy,
      sampleHeight: sampleHeightSpy,
      inspectBounds: () => ({
        covered: true,
        maximumSlopeDegrees: 0,
        surfaces: ["soil"],
        minimumHeight: 1,
        maximumHeight: 1
      })
    }
  });

  const miss = view.raycast({ origin: [10, 5, 10], direction: [0, 1, 0] }, 8);
  expect(miss).toBeNull();
  expect(sampleHeightSpy).toHaveBeenCalled();
  expect(sampleSpy).not.toHaveBeenCalled();

  sampleHeightSpy.mockClear();
  sampleSpy.mockClear();
  const hit = view.raycast({ origin: [10, 5, 10], direction: [0, -1, 0] }, 8);
  expect(hit).not.toBeNull();
  expect(hit!.position[1]).toBe(1);
  expect(sampleHeightSpy.mock.calls.length).toBeGreaterThan(5);
  expect(sampleSpy).toHaveBeenCalledTimes(1);
});

it("height-only raycast keeps marching past boundary samples whose finite-difference neighbours are null", async () => {
  const { createPlanningFarmingGroundView } = await import(
    "@galacean/engine-world-planning/spatial/farming/PlanningFarmingGround"
  );
  // Valid height only when x >= 2; finite-difference neighbour check makes sample() null for x < 2.25.
  const view = createPlanningFarmingGroundView({
    revision: 1,
    groundId: "ground",
    domains: [[{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }]],
    sampleStepM: 0.5,
    height: (x) => (x >= 2 ? 1 : null),
    underwater: () => false,
    blocked: () => false
  });

  // At x = 2.0, center height is 1 but (2.0 - 0.25) is null, so it must not falsely bracket a hit at x = 2.0
  // and must continue marching to hit inside the valid finite-difference interior (x >= 2.25).
  const hit = view.raycast({ origin: [1.5, 1.5, 5], direction: [1, -0.5, 0] }, 6);
  expect(hit).not.toBeNull();
  expect(hit!.position[0]).toBeGreaterThanOrEqual(2.25);
  expect(hit!.position[1]).toBe(1);
});

it("keeps the retained farm activation current across local terrain publications", async () => {
  const { PlanningFarmingRuntime } = await import(
    "../../demos/seed-world/src/planning/spatial/farming/PlanningFarmingRuntime"
  );
  const world = {};
  const masonry = {};
  const initial = { world, masonry, plan, data: { fields }, revision: 1 };
  let accepted = initial;
  const controller = new AbortController();
  const refreshTerrain = vi.fn();
  const runtime = Object.assign(Object.create(PlanningFarmingRuntime.prototype), {
    current: initial,
    masonry,
    options: { readCurrent: () => accepted },
    area: {},
    land: { refreshTerrain }
  });
  const isCurrent = () => runtime.isCurrent(controller.signal);
  expect(isCurrent()).toBe(true);

  accepted = { ...initial, revision: 2 };
  // A live tween delays the farm's terrain refresh until its final frame.
  expect(isCurrent()).toBe(true);
  runtime.refreshTerrain(accepted);
  expect(refreshTerrain).toHaveBeenCalledWith(fields);
  expect(isCurrent()).toBe(true);

  accepted = { ...initial, world: {}, revision: 3 };
  expect(isCurrent()).toBe(false);
  accepted = initial;
  controller.abort();
  expect(isCurrent()).toBe(false);
});

it("initializes a newly eligible farm when the terrain tween finishes after a scene rebind", async () => {
  const { PlanningFarmingRuntime } = await import(
    "../../demos/seed-world/src/planning/spatial/farming/PlanningFarmingRuntime"
  );
  const initial = {
    world: {},
    masonry: {},
    revision: 1,
    data: { fields },
    plan: {
      ...plan,
      farming: {
        ...plan.farming!,
        placementCheck: { state: "blocked", issues: [] },
        accessCheck: { state: "blocked", issues: [] }
      }
    }
  };
  const edited = { ...initial, plan, revision: 2 };
  let accepted = initial;
  const initialize = vi.fn(async () => {});
  const runtime = Object.assign(Object.create(PlanningFarmingRuntime.prototype), {
    options: { readCurrent: () => accepted },
    system: { diagnostics: { get: () => ({ farms: [] }), publish: vi.fn() } },
    waterSupply: { cancel: vi.fn() },
    task: Promise.resolve(),
    initialize
  });
  runtime.publish(initial);
  await runtime.task;
  initialize.mockClear();

  accepted = edited;
  runtime.rebindPublishedScene(edited);
  expect(runtime.current).toBe(edited);
  expect(initialize).not.toHaveBeenCalled();

  runtime.refreshTerrain(edited);
  await runtime.task;
  expect(initialize).toHaveBeenCalledExactlyOnceWith(edited, expect.any(AbortSignal));

  runtime.refreshTerrain(edited);
  await runtime.task;
  expect(initialize).toHaveBeenCalledTimes(1);
});
