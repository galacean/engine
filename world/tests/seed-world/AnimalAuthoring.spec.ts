import { describe, expect, it, vi } from "vitest";
import { createSeedPlanningInputs } from "@galacean/engine-world-planning/spatial/PlanningInitialization";
import { readAnimalPopulationConfig, SEED_ANIMAL_TYPES, SEED_ANIMAL_SPECIES } from "@galacean/engine-world-planning/spatial/AnimalPopulationComponent";
import { AnimalAssetLibrary } from "@galacean/engine-animals/gameplay/animal/AnimalAssetLibrary";
import { GroundAnimalCrowd } from "@galacean/engine-animals/gameplay/animal/GroundAnimalCrowd";
import { PlanningAnimalProjectAuthoring } from "../../demos/seed-world/src/planning/spatial/runtime/PlanningAnimalAuthoring.ts";
import { RUNTIME_PROJECT_SAVE_VERSION } from "@galacean/engine-project/runtime-editor/project/runtime-project";
import { RuntimeProjectSession } from "@galacean/engine-runtime-editor/project/runtime-project-session";
import { PlanningAnimalRuntime } from "../../demos/seed-world/src/planning/spatial/runtime/PlanningAnimalRuntime.ts";
import { seedAnimalCatalog, seedAnimalRegistrations } from "../../demos/seed-world/src/planning/spatial/runtime/PlanningAnimalContent.ts";

function document(values: Record<string, unknown>) {
  const result = createSeedPlanningInputs(110513);
  result.entities.world.components.animals = { values };
  return result;
}

function project(initial = { project: { files: [] as {virtualPath: string; type: string; path: string}[] }, contents: {} as Record<string, string> }) {
  const state = {
    projectPackage: structuredClone(initial),
    durable: JSON.stringify(initial),
    ownRuntimeAsset(file: typeof initial.project.files[number], retention: string) {
      expect(retention).toBe("project");
      return {
        async update(change: (content: string | undefined) => {content: string; value: unknown}) {
          const result = change(state.projectPackage.contents[file.virtualPath]);
          if (!state.projectPackage.project.files.some(entry => entry.virtualPath === file.virtualPath)) state.projectPackage.project.files.push(file);
          state.projectPackage.contents[file.virtualPath] = result.content;
          return result.value;
        }, dispose() {}
      };
    },
    async flush() { state.durable = JSON.stringify(state.projectPackage); }
  };
  return state;
}

function runtime(store: PlanningAnimalProjectAuthoring) {
  const config = readAnimalPopulationConfig(document({ "species.min": 0, "species.max": 0, "birdCount.min": 0, "birdCount.max": 0 }));
  const host: any = Object.create(PlanningAnimalRuntime.prototype);
  Object.assign(host, {
    spawnTail: Promise.resolve(), enabled: true, disposed: false,
    interactions: { authoring: store }, observer: () => ({ x: 50, z: 50 }),
    library: new AnimalAssetLibrary({} as any, seedAnimalCatalog, seedAnimalRegistrations, "https://example.test/animals/"),
    population: {
      plan: { parameters: { seed: 110513 } }, config, spawns: new Map(), actors: [],
      layout: { animals: [], requestedCount: 0, diagnostics: [] },
      habitat: { samplePosition: (point: { x: number; z: number }) => ({ ...point, y: 7 }), spawnCandidate: (point: unknown) => point }
    },
    // Renderer creation is separate from birth admission and persisted identity.
    addActor(p: any, birth: any, scale?: number) {
      const asset = this.library.resolve(birth);
      const actor = { birth, asset, scale: scale ?? asset.config.scale, x: birth.position.x, z: birth.position.z, footprint: { radius: 0.5 } };
      p.actors.push(actor);
      return actor;
    },
    admit: vi.fn()
  });
  return host;
}

describe("animal initialization ranges", () => {
  it("inherits a template home radius and restores an authored override from saved values", () => {
    const doc = document({});
    doc.entities.world.components.worldTemplate = { values: { id: "titan-wasteland" } };
    expect(readAnimalPopulationConfig(doc).homeRadius).toBe(32);
    doc.entities.world.components.animals.values.homeRadius = 18;
    expect(readAnimalPopulationConfig(JSON.parse(JSON.stringify(doc))).homeRadius).toBe(18);
    doc.entities.world.components.animals.values.homeRadius = 0;
    expect(readAnimalPopulationConfig(doc).homeRadius).toBe(32);
    delete doc.entities.world.components.worldTemplate;
    expect(readAnimalPopulationConfig(doc).homeRadius).toBeUndefined();
  });

  it("allows no birds while retaining terrestrial population and unchanged defaults", () => {
    const config = readAnimalPopulationConfig(document({ "birdCount.min": 0, "birdCount.max": 0 }));
    const birds = new Set(SEED_ANIMAL_TYPES.filter(type => type.canFly).map(type => type.typeId));
    expect(config.types.filter(type => birds.has(type.typeId)).every(type => type.max === 0)).toBe(true);
    expect(config.types.filter(type => !birds.has(type.typeId)).some(type => type.max > 0)).toBe(true);
    expect(readAnimalPopulationConfig(document({})).types.filter(type => birds.has(type.typeId)).reduce((sum, type) => sum + type.max, 0)).toBeGreaterThanOrEqual(10);
  });

  it("accepts zero-to-positive ranges and resolves insufficient candidates without rejection", () => {
    const values: Record<string, number> = { "species.min": 0, "species.max": 100, "birdCount.min": 0, "birdCount.max": 3, minimumEatingAnimals: 100 };
    for (const species of SEED_ANIMAL_SPECIES.filter(species => !species.canFly)) {
      values[`species.${species.speciesId}.min`] = 0;
      values[`species.${species.speciesId}.max`] = 1;
    }
    const config = readAnimalPopulationConfig(document(values));
    expect(config.types.every(type => Number.isSafeInteger(type.max) && type.max >= 0)).toBe(true);
  });

  it("can initialize an empty enabled world despite the default eating preference", () => {
    const values: Record<string, number> = { "birdCount.min": 0, "birdCount.max": 0 };
    for (const species of SEED_ANIMAL_SPECIES.filter(species => !species.canFly)) {
      values[`species.${species.speciesId}.min`] = values[`species.${species.speciesId}.max`] = 0;
    }
    const config = readAnimalPopulationConfig(document(values));
    expect(config.enabled).toBe(true);
    expect(config.types.every(type => type.max === 0)).toBe(true);
  });
});

describe("persistent explicit animal additions", () => {
  it("saves and restores identity and pose through the project envelope without applying initialization counts", async () => {
    const state = project(), store = new PlanningAnimalProjectAuthoring(state as any), host = runtime(store);
    const typeId = SEED_ANIMAL_TYPES.find(type => !type.canFly)!.typeId;
    const request = { requestId: "one-author-animal", typeId, position: { x: 30, z: 40 } };
    const receipt = await host.spawn(request);
    expect(receipt.status).toBe("accepted");
    expect(host.population.actors).toHaveLength(1);
    expect(host.population.config.types.every((type: any) => type.max === 0)).toBe(true);
    const restoredProject = project(JSON.parse(state.durable));
    const restoredStore = new PlanningAnimalProjectAuthoring(restoredProject as any), restored = runtime(restoredStore);
    restored.restoreAdditions(restored.population);
    restored.restoreAdditions(restored.population);
    expect(restored.population.actors).toHaveLength(1);
    expect(restored.population.actors[0].birth).toEqual(host.population.actors[0].birth);
    expect(restored.population.actors[0].scale).toBe(host.population.actors[0].scale);
    expect(restoredStore.read(110513)[0].instance.position).toEqual([30, 7, 40]);
    expect(restoredStore.read(110514)).toEqual([]);
    expect(await restored.spawn(request)).toEqual(receipt);
    expect(restored.population.actors).toHaveLength(1);
    expect((await restored.spawn({ ...request, position: { x: 90, z: 90 } })).reason).toBe("request_id_conflict");
  });

  it("does not publish an animal or retain its author record when the database checkpoint fails", async () => {
    const state = project();
    state.flush = vi.fn().mockRejectedValueOnce(new Error("DB unavailable")).mockImplementation(async () => { state.durable = JSON.stringify(state.projectPackage); });
    const store = new PlanningAnimalProjectAuthoring(state as any), host = runtime(store);
    const request = { requestId: "retry-after-failure", typeId: SEED_ANIMAL_TYPES.find(type => !type.canFly)!.typeId, position: { x: 30, z: 40 } };
    expect((await host.spawn(request)).reason).toBe("persistence_failed");
    expect(host.population.actors).toHaveLength(0);
    expect(store.read(110513)).toEqual([]);
    expect((await host.spawn(request)).status).toBe("accepted");
    expect(host.population.actors).toHaveLength(1);
  });


  it("hides additions while the checkpoint is pending, including after a same-seed population rebuild", async () => {
    const state = project(), store = new PlanningAnimalProjectAuthoring(state as any), host = runtime(store);
    let fail!: (reason: Error) => void;
    const pending = new Promise<void>((_, reject) => { fail = reject; });
    state.flush = vi.fn().mockReturnValueOnce(pending).mockImplementation(async () => { state.durable = JSON.stringify(state.projectPackage); });
    const request = { requestId: "pending-failure", typeId: SEED_ANIMAL_TYPES.find(type => !type.canFly)!.typeId, position: { x: 30, z: 40 } };
    const result = host.spawn(request);
    await vi.waitFor(() => expect(state.flush).toHaveBeenCalledTimes(1));
    expect(store.read(110513)).toEqual([]);
    host.population = runtime(store).population;
    host.restoreAdditions(host.population);
    expect(host.population.actors).toHaveLength(0);
    fail(new Error("checkpoint failed"));
    expect((await result).reason).toBe("persistence_failed");
    host.restoreAdditions(host.population);
    expect(host.population.actors).toHaveLength(0);
    expect(store.read(110513)).toEqual([]);
  });

  it("restores a successful pending addition into the current same-seed population", async () => {
    const state = project(), store = new PlanningAnimalProjectAuthoring(state as any), host = runtime(store);
    let complete!: () => void;
    state.flush = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const result = host.spawn({ requestId: "pending-success", typeId: SEED_ANIMAL_TYPES.find(type => !type.canFly)!.typeId, position: { x: 30, z: 40 } });
    await vi.waitFor(() => expect(state.flush).toHaveBeenCalledTimes(1));
    host.population = runtime(store).population;
    complete();
    expect((await result).status).toBe("accepted");
    expect(host.population.actors).toHaveLength(1);
  });

  it("does not redirect queued requests into another seed", async () => {
    const state = project(), store = new PlanningAnimalProjectAuthoring(state as any), host = runtime(store);
    let complete!: () => void;
    state.flush = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const input = { requestId: "seed-one", typeId: SEED_ANIMAL_TYPES.find(type => !type.canFly)!.typeId, position: { x: 30, z: 40 } };
    const first = host.spawn(input), queued = host.spawn({ ...input, requestId: "queued" });
    await vi.waitFor(() => expect(state.flush).toHaveBeenCalledTimes(1));
    host.population = runtime(store).population;
    host.population.plan.parameters.seed = 110514;
    complete();
    expect((await first).status).toBe("accepted");
    expect((await queued).reason).toBe("world_changed");
    expect(host.population.actors).toHaveLength(0);
    expect(store.read(110513)).toHaveLength(1);
    expect(store.read(110514)).toHaveLength(0);
  });

  it("uses real runtime-owned publication without creating history or losing state to a stale editor package", async () => {
    const scene = JSON.stringify({ version: "2.0", refs: [], entities: [], components: [], scene: { name: "Animal test", rootEntities: [] } });
    const pack = { version: RUNTIME_PROJECT_SAVE_VERSION, project: { scene: "Main.scene", files: [{ virtualPath: "Main.scene", type: "Scene", path: "runtime:scene", dependencies: [] }] }, contents: { "Main.scene": scene } };
    let checkpoint: unknown;
    const storage = { save: vi.fn(async (_id: string, saved: unknown) => { checkpoint = JSON.parse(JSON.stringify(saved)); }), close() {} };
    const session: RuntimeProjectSession = new (RuntimeProjectSession as any)("animal-test", structuredClone(pack), storage);
    const stale = structuredClone(pack), store = new PlanningAnimalProjectAuthoring(session), host = runtime(store);
    let storageError: unknown;
    const save = store.save.bind(store);
    store.save = async (...args) => { try { await save(...args); } catch (error) { storageError = error; throw error; } };
    try {
      const result = await host.spawn({ requestId: "history-free", typeId: SEED_ANIMAL_TYPES.find(type => !type.canFly)!.typeId, position: { x: 30, z: 40 } });
      expect(result.status, String(storageError)).toBe("accepted");
      expect(storage.save).toHaveBeenCalled();
      expect(session.history.query().undo).toHaveLength(0);
      const cold: RuntimeProjectSession = new (RuntimeProjectSession as any)("animal-cold", checkpoint, storage);
      const coldStore = new PlanningAnimalProjectAuthoring(cold), coldRuntime = runtime(coldStore);
      try {
        coldRuntime.restoreAdditions(coldRuntime.population);
        expect(coldRuntime.population.actors.map((actor: any) => actor.birth.id)).toEqual([result.id]);
        expect(cold.history.query().undo).toHaveLength(0);
      } finally { coldStore.dispose(); cold.dispose(); }
      await session.update(() => stale as any);
      expect(store.read(110513)).toHaveLength(1);
      expect(session.history.query().undo.every(entry => entry.paths.every(path => !path.startsWith("World/Animals/")))).toBe(true);
    } finally { store.dispose(); session.dispose(); }
  });

  it("serializes simultaneous idempotent requests without duplicate identities", async () => {
    const state = project(), store = new PlanningAnimalProjectAuthoring(state as any), host = runtime(store);
    const request = { requestId: "simultaneous", typeId: SEED_ANIMAL_TYPES.find(type => !type.canFly)!.typeId, position: { x: 30, z: 40 } };
    const [first, second] = await Promise.all([host.spawn(request), host.spawn(request)]);
    expect(first.status).toBe("accepted");
    expect(second).toEqual(first);
    expect(store.read(110513)).toHaveLength(1);
    expect(host.population.actors).toHaveLength(1);
  });

  it("deletes both generated and spawned animals persistently with idempotency and rollback on flush failure", async () => {
    const state = project(),
      store = new PlanningAnimalProjectAuthoring(state as any),
      host = runtime(store);
    const typeId = SEED_ANIMAL_TYPES.find((type) => !type.canFly)!.typeId;
    // Seed a deterministic generated animal alongside an authored animal.
    const generatedBirth = {
      id: `animal:${typeId}:0`,
      typeId,
      appearanceId: host.library.resolve({ typeId }).reference.appearanceId,
      position: { x: 10, y: 7, z: 10 },
      heading: 0,
      seed: 123
    };
    const generatedActor = host.addActor(host.population, generatedBirth);
    host.population.layout.animals.push(generatedBirth);
    const spawned = await host.spawn({ requestId: "spawn-to-delete", typeId, position: { x: 30, z: 40 } });
    expect(spawned.status).toBe("accepted");
    expect(host.population.actors).toHaveLength(2);

    // Rollback on flush failure leaves generated animal intact.
    const originalFlush = state.flush;
    state.flush = vi.fn().mockRejectedValueOnce(new Error("DB unavailable")).mockImplementation(originalFlush);
    expect((await host.deleteAnimal({ id: generatedActor.birth.id, requestId: "del-gen-1" })).reason).toBe(
      "persistence_failed"
    );
    expect(host.population.actors).toHaveLength(2);
    expect(store.readRemovals(110513)).toEqual([]);

    // Delete generated animal succeeds without disturbing the authored animal.
    const delGen = await host.deleteAnimal({ id: generatedActor.birth.id, requestId: "del-gen-1" });
    expect(delGen).toEqual({ id: generatedActor.birth.id, requestId: "del-gen-1", status: "accepted" });
    expect(host.population.actors.map((a: any) => a.birth.id)).toEqual([spawned.id]);
    // Idempotent retry + conflict + not_found checks.
    expect(await host.deleteAnimal({ id: generatedActor.birth.id, requestId: "del-gen-1" })).toEqual(delGen);
    expect((await host.deleteAnimal({ id: spawned.id!, requestId: "del-gen-1" })).reason).toBe("request_id_conflict");
    expect((await host.deleteAnimal({ id: generatedActor.birth.id, requestId: "del-gen-2" })).reason).toBe("not_found");

    // Delete spawned animal removes it from both runtime and additions.
    const delAuthored = await host.deleteAnimal({ id: spawned.id!, requestId: "del-auth-1" });
    expect(delAuthored.status).toBe("accepted");
    expect(host.population.actors).toHaveLength(0);
    expect(store.read(110513)).toEqual([]);

    // Reload from durable project state keeps both deleted and preserves delete idempotency.
    const restoredStore = new PlanningAnimalProjectAuthoring(project(JSON.parse(state.durable)) as any);
    const restored = runtime(restoredStore);
    const removedIds = new Set(restoredStore.readRemovals(110513).map((r) => r.id));
    expect(removedIds.has(generatedBirth.id)).toBe(true);
    expect(removedIds.has(spawned.id!)).toBe(true);
    restored.restoreAdditions(restored.population);
    expect(restored.population.actors).toHaveLength(0);
    expect(await restored.deleteAnimal({ id: generatedBirth.id, requestId: "del-gen-1" })).toEqual(delGen);
  });

  it("updates scale, appearance, position and heading persistently without rebuilding other actors", async () => {
    const state = project(),
      store = new PlanningAnimalProjectAuthoring(state as any),
      host = runtime(store);
    const multiAppearance = host.library.catalog.animals.find((a: any) => (a.appearances?.length ?? 0) >= 2)!;
    const typeId = multiAppearance.id;
    const [firstApp, secondApp] = multiAppearance.appearances!;
    const spawned = await host.spawn({
      requestId: "spawn-for-update",
      typeId,
      appearanceId: firstApp.id,
      position: { x: 20, z: 25 }
    });
    expect(spawned.status).toBe("accepted");
    const other = await host.spawn({
      requestId: "spawn-bystander",
      typeId,
      appearanceId: firstApp.id,
      position: { x: 60, z: 60 }
    });
    expect(other.status).toBe("accepted");

    // Reject unknown appearance before persisting.
    expect(
      (await host.updateAnimal({ id: spawned.id!, requestId: "upd-bad-app", appearanceId: "no-such-skin" })).reason
    ).toBe("unknown_appearance");
    expect(store.readOverrides(110513).size).toBe(0);

    // Reject position colliding with bystander.
    expect(
      (await host.updateAnimal({ id: spawned.id!, requestId: "upd-overlap", position: { x: 60, z: 60 } })).reason
    ).toBe("position_blocked");

    // Apply valid scale + appearance + position + heading update.
    const updated = await host.updateAnimal({
      id: spawned.id!,
      requestId: "upd-ok-1",
      appearanceId: secondApp.id,
      scale: 2.25,
      position: { x: 35, z: 45 },
      heading: 1.2
    });
    expect(updated).toMatchObject({
      id: spawned.id,
      requestId: "upd-ok-1",
      status: "accepted",
      typeId,
      appearanceId: secondApp.id,
      scale: 2.25,
      position: [35, 7, 45]
    });
    // Idempotent retry & conflict detection.
    expect(
      await host.updateAnimal({
        id: spawned.id!,
        requestId: "upd-ok-1",
        appearanceId: secondApp.id,
        scale: 2.25,
        position: { x: 35, z: 45 },
        heading: 1.2
      })
    ).toEqual(updated);
    expect((await host.updateAnimal({ id: spawned.id!, requestId: "upd-ok-1", scale: 3.0 })).reason).toBe(
      "request_id_conflict"
    );

    // Reload from durable project state restores updated appearance, scale and pose on target only.
    const restoredStore = new PlanningAnimalProjectAuthoring(project(JSON.parse(state.durable)) as any);
    const restored = runtime(restoredStore);
    restored.restoreAdditions(restored.population);
    const restoredTarget = restored.population.actors.find((a: any) => a.birth.id === spawned.id)!;
    const restoredOther = restored.population.actors.find((a: any) => a.birth.id === other.id)!;
    expect(restoredTarget.birth.appearanceId).toBe(secondApp.id);
    expect(restoredTarget.scale).toBe(2.25);
    expect(restoredTarget.birth.position).toEqual({ x: 35, y: 7, z: 45 });
    expect(restoredTarget.birth.heading).toBe(1.2);
    expect(restoredOther.birth.appearanceId).toBe(firstApp.id);
  });

  it("nudges overlapping fallback spawns clear of crowd footprints and rolls back failed activations without poisoning later spawns", async () => {
    const state = project(),
      store = new PlanningAnimalProjectAuthoring(state as any),
      crowd = new GroundAnimalCrowd();
    const config = readAnimalPopulationConfig(
      document({ "species.min": 0, "species.max": 0, "birdCount.min": 0, "birdCount.max": 0 })
    );
    const host: any = Object.create(PlanningAnimalRuntime.prototype);
    let failCreateOnce = false;
    let blockedX: number | undefined;
    const samplePosition = (point: { x: number; z: number }, _r: number, _o: unknown, _h: number, _m: string, mode?: string) =>
      mode === "summon" && !(point.x === blockedX && point.z === 40) ? { ...point, y: 7 } : undefined;
    Object.assign(host, {
      spawnTail: Promise.resolve(),
      enabled: true,
      disposed: false,
      errors: [],
      interactions: { authoring: store },
      observer: () => ({ x: 50, z: 50 }),
      library: new AnimalAssetLibrary({} as any, seedAnimalCatalog, seedAnimalRegistrations, "https://example.test/animals/"),
      population: {
        plan: { parameters: { seed: 110513, width: 200, depth: 200 } },
        config,
        spawns: new Map(),
        actors: [],
        crowd,
        navigation: { sampleHeightInterpolated: () => 7, sampleWaterHeight: () => undefined },
        layout: { animals: [], requestedCount: 0, diagnostics: [] },
        habitat: { samplePosition, spawnCandidate: (point: unknown) => point }
      },
      createAnimal: vi.fn(() => {
        if (failCreateOnce) {
          failCreateOnce = false;
          throw new Error("boom");
        }
      }),
      admit: vi.fn()
    });

    const first = await host.spawn({ requestId: "deer-1", typeId: "roe-deer-01", position: { x: 40, z: 40 } });
    expect(first.status).toBe("accepted");
    // Second deer at an overlapping offset (0.3m away) must nudge clear rather than fail or poison storage.
    blockedX = 40.3 + Math.max(0.5, host.population.actors[0].footprint.radius * 2.2);
    const second = await host.spawn({ requestId: "deer-2", typeId: "roe-deer-01", position: { x: 40.3, z: 40 } });
    expect(second.status).toBe("accepted");
    expect(host.population.actors).toHaveLength(2);
    const [a1, a2] = host.population.actors;
    expect(a2.z).not.toBe(40);
    expect(Math.hypot(a1.x - a2.x, a1.z - a2.z)).toBeGreaterThanOrEqual(a1.footprint.radius + a2.footprint.radius);

    // If activation fails inside createAnimal, reject with spawn_activation_failed and roll back without poisoning later spawns.
    const retry = { requestId: "deer-fail", typeId: "roe-deer-01", position: { x: 55, z: 55 } };
    for (let attempt = 0; attempt < 2; attempt++) {
      failCreateOnce = true;
      expect(await host.spawn(retry)).toMatchObject({ status: "rejected", reason: "spawn_activation_failed" });
      expect(store.read(110513)).toHaveLength(2);
      expect(store.readRemovals(110513)).toEqual([]);
      expect(host.population.actors).toHaveLength(2);
    }

    // A later spawn of another species succeeds cleanly.
    const fox = await host.spawn({ requestId: "fox-1", typeId: "fox-01", position: { x: 42, z: 40 } });
    expect(fox.status).toBe("accepted");
    expect(host.population.actors).toHaveLength(3);

    // Restoring overlapping legacy records nudges them clear without aborting population restore.
    const rawDoc = JSON.parse(state.projectPackage.contents["World/Animals/110513.json"]);
    rawDoc.additions.push({
      requestId: "legacy-overlap",
      requestKey: "legacy",
      behaviorSeed: 99,
      instance: {
        version: 1,
        id: "animal:authored:legacy-overlap",
        typeId: "roe-deer-01",
        appearanceId: first.appearanceId,
        position: [40, 7, 40],
        heading: 0,
        scale: a1.asset.config.scale
      }
    });
    state.projectPackage.contents["World/Animals/110513.json"] = JSON.stringify(rawDoc);
    const reloadedCrowd = new GroundAnimalCrowd();
    const reloaded: any = Object.create(PlanningAnimalRuntime.prototype);
    Object.assign(reloaded, {
      spawnTail: Promise.resolve(),
      enabled: true,
      disposed: false,
      errors: [],
      interactions: { authoring: new PlanningAnimalProjectAuthoring(state as any) },
      observer: () => ({ x: 50, z: 50 }),
      library: host.library,
      population: {
        plan: { parameters: { seed: 110513, width: 200, depth: 200 } },
        config,
        spawns: new Map(),
        actors: [],
        crowd: reloadedCrowd,
        navigation: { sampleHeightInterpolated: () => 7, sampleWaterHeight: () => undefined },
        layout: { animals: [], requestedCount: 0, diagnostics: [] },
        habitat: { samplePosition, spawnCandidate: (point: unknown) => point }
      },
      createAnimal: vi.fn(),
      admit: vi.fn()
    });
    reloaded.restoreAdditions(reloaded.population);
    expect(reloaded.population.actors).toHaveLength(4);
    expect(reloaded.errors).toEqual([]);
  });

  it("reports a failed compensation and resumes the original stored birth on retry", async () => {
    const state = project();
    const store = new PlanningAnimalProjectAuthoring(state as any);
    const host = runtime(store);
    host.errors = [];
    vi.spyOn(host, "addActor").mockImplementationOnce(() => { throw Error("activation failed"); });
    const flush = state.flush;
    vi.spyOn(state, "flush").mockImplementationOnce(flush).mockRejectedValueOnce(Error("checkpoint failed"));
    const input = { requestId: "deer-retry", typeId: "roe-deer-01", position: { x: 55, z: 55 } };
    const rejected = await host.spawn(input);
    expect(rejected).toMatchObject({ status: "rejected", reason: "spawn_rollback_failed", id: expect.any(String) });
    expect(store.read(110513).map((record) => record.instance.id)).toEqual([rejected.id]);
    expect(await host.spawn({ ...input, position: { x: 56, z: 55 } })).toMatchObject({ reason: "request_id_conflict" });
    expect(await host.spawn(input)).toMatchObject({ status: "accepted", id: rejected.id });
    expect(store.read(110513)).toHaveLength(1);
  });

  it("preserves an accepted birth across reload and retries when activation is temporarily unavailable", async () => {
    const state = project();
    const store = new PlanningAnimalProjectAuthoring(state as any);
    const input = { requestId: "saved-deer", typeId: "roe-deer-01", position: { x: 55, z: 55 } };
    const original = await runtime(store).spawn(input);
    expect(original.status).toBe("accepted");

    const reopenedStore = new PlanningAnimalProjectAuthoring(project(JSON.parse(state.durable)) as any);
    const reopened = runtime(reopenedStore);
    reopened.errors = [];
    vi.spyOn(reopened, "addActor").mockImplementationOnce(() => { throw Error("support unavailable"); });
    expect(await reopened.spawn(input)).toMatchObject({
      status: "rejected",
      reason: "spawn_activation_pending",
      id: original.id
    });
    expect(reopenedStore.read(110513).map((entry) => entry.instance.id)).toEqual([original.id]);
    expect(await reopened.spawn(input)).toEqual(original);
  });
});
