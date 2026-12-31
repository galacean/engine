import { expect, it } from "vitest";
import { Camera, WebGLEngine } from "@galacean/engine";
import { reversibleTerrainSteps } from "@galacean/engine-terrain/terrain/clipmap/TerrainPreparedUpdate";
import { PlanningNaturalVegetationRuntime } from "../src/spatial/runtime/PlanningNaturalVegetationRuntime";

type Inputs = Parameters<typeof PlanningNaturalVegetationRuntime.create>;

async function vegetation() {
  const engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  const scene = engine.sceneManager.activeScene;
  const camera = scene.createRootEntity("camera").addComponent(Camera);
  const owner = scene.createRootEntity("island");
  const move = (x: number) => camera.entity.transform.setPosition(x, 5, 100);
  const plan = {
    parameters: { width: 1024, depth: 1024, seed: 1 },
    land: [],
    islands: [],
    regions: [],
    waters: [],
    routes: [],
    buildings: [],
    rocks: [],
    flowerRegions: [],
    authoredResources: []
  } as unknown as Inputs[5];
  const height = { sample: () => 2 } as Inputs[6];
  const fields = {
    sizeMetres: 1024,
    worldOrigin: [0, 0],
    surfaceResolution: 8,
    waterMask: new Uint8Array(64),
    heightResolution: 2,
    heightSamples: new Uint16Array(4),
    heightDecode: { offset: 0, scale: 10 }
  } as Inputs[7];
  const population = {
    treeInstances: [],
    detailDensityFields: [{ category: "grass", samples: new Uint8Array(64) }]
  } as unknown as Inputs[8];
  // Cell 3/1 starts at x=192. Crossing x=132 brings it into the 60 m detail radius.
  move(131.5);
  const signal = new AbortController().signal;
  const runtime = await PlanningNaturalVegetationRuntime.create(
    owner,
    owner,
    owner,
    camera,
    { stonePlacements: [] } as unknown as Inputs[4],
    plan,
    height,
    fields,
    population,
    { settings: {} as Inputs[9]["settings"], signal }
  );
  const prepare = (abort = signal, keepPlan = false) =>
    runtime.prepareWaterImpact(
      keepPlan ? plan : { ...plan },
      height,
      { ...fields },
      population,
      { minimumX: 196, maximumX: 203, minimumZ: 90, maximumZ: 110 },
      abort
    );
  const active = (key = "3/1") =>
    runtime.shaderWarmupRoots[1].children.filter((e) => e.name === "Natural cell " + key && e.isActive);
  const drain = () => runtime.preparePresentation();
  const dispose = () => {
    runtime.dispose();
    engine.destroy();
  };
  return { move, prepare, active, drain, dispose };
}

it.each(["staged", "outside stage"] as const)(
  "reconciles late %s cells at water commit and rollback",
  async (phase) => {
    const { move, prepare, active, drain, dispose } = await vegetation();
    try {
      const unaffected = active("2/1")[0];
      expect(active()).toHaveLength(0);
      if (phase === "staged") move(132.5);
      const edit = await prepare();
      move(132.5);
      await drain();
      expect(active()).toHaveLength(1);
      const old = active()[0];
      const transaction = reversibleTerrainSteps([
        edit,
        {
          commit() {
            expect(old.isActive).toBe(false);
            expect(active()).toHaveLength(phase === "staged" ? 1 : 0);
            throw new Error("later publication failed");
          },
          rollback() {}
        }
      ]);
      expect(() => transaction.commit()).toThrow("later publication failed");
      expect(active()).toHaveLength(1);
      expect(active()[0] === old).toBe(true);
      edit.commit();
      edit.finalize();
      expect(old.destroyed || old.pendingDestroy).toBe(true);
      await drain();
      expect(active()).toHaveLength(1);
      expect(active()[0] === old).toBe(false);
      expect(active("2/1")[0] === unaffected).toBe(true);
    } finally {
      dispose();
    }
  }
);

it.each([false, true])("does not resurrect an evicted water cell (reloaded=%s)", async (reload) => {
  const { move, prepare, active, drain, dispose } = await vegetation();
  try {
    move(132.5);
    await drain();
    const old = active()[0];
    const edit = await prepare();
    move(450);
    await drain();
    expect(old.destroyed || old.pendingDestroy).toBe(true);
    if (reload) {
      move(132.5);
      await drain();
    }
    const current = active()[0];
    edit.commit();
    expect(active()).toHaveLength(reload ? 1 : 0);
    edit.rollback();
    edit.discard();
    expect(active()).toHaveLength(reload ? 1 : 0);
    expect(active()[0] === current).toBe(true);
  } finally {
    dispose();
  }
});

it("rejects cancelled water edits and superseded planners without disturbing published cells", async () => {
  const { move, prepare, active, drain, dispose } = await vegetation();
  try {
    move(132.5);
    await drain();
    const old = active()[0];
    const controller = new AbortController();
    const cancelled = await prepare(controller.signal);
    controller.abort(new Error("cancel water"));
    expect(() => cancelled.commit()).toThrow("cancel water");
    cancelled.discard();
    expect(active()[0] === old).toBe(true);
    const stale = await prepare();
    // The planning document can be reused even though a different planner has won publication.
    const winner = await prepare(undefined, true);
    winner.commit();
    winner.finalize();
    const published = active()[0];
    expect(() => stale.commit()).toThrow("Stale water vegetation");
    stale.discard();
    expect(active()).toHaveLength(1);
    expect(active()[0] === published).toBe(true);
  } finally {
    dispose();
  }
});
