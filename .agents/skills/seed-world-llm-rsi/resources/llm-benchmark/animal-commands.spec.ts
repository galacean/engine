import { expect, it } from "vitest";
import { createHeadlessSeedWorldFixture } from "./seed-world-headless-fixture.ts";

it.each(["default", "original"])("replays accepted animal changes by operation and request in %s", async (template) => {
  const fixture = await createHeadlessSeedWorldFixture({
    caseId: "animal-replay-" + template,
    ...(template === "original" ? { templateId: "original", seed: 2657255921 } : {})
  });
  try {
    const animals = fixture.application.animals!;
    const typeId = template === "original" ? "dog-01" : "cute_zoo_dog";
    const a = await animals.spawn({ requestId: "a", typeId, position: { x: 30, z: 40 } });
    const b = await animals.spawn({ requestId: "b", typeId, position: { x: 60, z: 60 } });
    expect(a.status).toBe("accepted");
    expect(b.status).toBe("accepted");
    const id = a.id!;
    const requestId = "shared";
    const update = { id, requestId, scale: 1.2, position: { x: 32, z: 42 } };
    const conflict = { status: "rejected", reason: "request_id_conflict" };

    // A rejected attempt must not reserve the request ID.
    expect(await animals.updateAnimal({ ...update, id: "missing" })).toMatchObject({ status: "rejected" });
    const first = await animals.updateAnimal(update);
    expect(first).toMatchObject({ status: "accepted", scale: 1.2 });
    await animals.updateAnimal({ id, requestId: "next", scale: 1.4 });
    expect(await animals.updateAnimal({ requestId, id, position: { z: 42, x: 32 }, scale: 1.2 })).toEqual(first);
    for (const changed of [
      { id: b.id! }, { scale: 1.7 }, { heading: 0 }, { appearanceId: "other" },
      { position: { x: 33, z: 42 } }, { position: { x: 32, z: 43 } }
    ]) {
      expect(await animals.updateAnimal({ ...update, ...changed })).toMatchObject(conflict);
    }
    expect(animals.query({}).animals.find((animal) => animal.id === id)?.scale).toBe(1.4);

    expect(await animals.deleteAnimal({ requestId, id: "missing" })).toMatchObject({ status: "rejected" });
    const removed = await animals.deleteAnimal({ id, requestId });
    expect(removed.status).toBe("accepted");
    expect(await animals.deleteAnimal({ id, requestId })).toEqual(removed);
    expect(await animals.deleteAnimal({ id: b.id!, requestId })).toMatchObject(conflict);
    expect(await animals.updateAnimal(update)).toEqual(first);
    expect(animals.query({}).animals.map((animal) => animal.id)).toEqual([b.id]);
  } finally {
    await fixture.dispose();
  }
});

it.each(["default", "original"])("replays spawn without duplicating or restoring an animal in %s", async (template) => {
  const fixture = await createHeadlessSeedWorldFixture({
    caseId: "spawn-replay-" + template,
    ...(template === "original" ? { templateId: "original", seed: 2657255921 } : {})
  });
  try {
    const animals = fixture.application.animals!;
    const typeId = template === "original" ? "dog-01" : "cute_zoo_dog";
    const requestId = "spawn";
    const spawn = { requestId, typeId, position: { x: 30, z: 40 } };
    const conflict = { status: "rejected", reason: "request_id_conflict" };
    const [first, retry] = await Promise.all([
      animals.spawn(spawn),
      animals.spawn({ position: { z: 40, x: 30 }, typeId, requestId })
    ]);
    expect(first.status).toBe("accepted");
    expect(retry).toEqual(first);
    for (const changed of [
      { typeId: "other" }, { appearanceId: first.appearanceId },
      { position: { x: 31, z: 40 } }, { position: { x: 30, z: 41 } }
    ]) {
      expect(await animals.spawn({ ...spawn, ...changed })).toMatchObject(conflict);
    }
    expect(animals.query({}).animals.map((a) => a.id)).toEqual([first.id]);
    expect(await animals.deleteAnimal({ id: first.id!, requestId })).toMatchObject({ status: "accepted" });
    expect(await animals.spawn(spawn)).toEqual(first);
    expect(animals.query({}).matchedCount).toBe(0);

    // A catalog rejection is a final spawn receipt in PlanningAnimalRuntime.
    const unknown = { ...spawn, requestId: "unknown", typeId: "unknown-animal" };
    const rejected = await animals.spawn(unknown);
    expect(rejected).toMatchObject({ status: "rejected", reason: "unknown_type_or_appearance" });
    expect(await animals.spawn(unknown)).toEqual(rejected);
    expect(await animals.spawn({ ...unknown, typeId })).toMatchObject(conflict);
    expect(fixture.state.getAnimalSpawns()).toEqual([spawn]);
  } finally {
    await fixture.dispose();
  }
});
