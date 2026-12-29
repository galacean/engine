import { expect, it } from "vitest";
import { WaterBodyComponent } from "@galacean/engine-water/water/native/index";
import { createHeadlessSeedWorldFixture } from "./seed-world-headless-fixture";

it("samples the restored lake using its current runtime water ID", async () => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "47_water_capabilities_and_drops" });
  try {
    const signal = new AbortController().signal;
    const editor = fixture.nativeEditor;
    const [identity] = editor.projection.queryComponents({ type: "WaterBodyComponent" });
    const target = { scene: identity.scene, id: identity.id };
    const bodyId = () => (editor.projection.resolveComponent(identity) as WaterBodyComponent).waterId;
    const sample = fixture.configuration.tools.find((tool) => tool.name === "water.sample")!;
    const sampleLakeCenter = (targeted: boolean) =>
      sample.execute(sample.parseInput({ positions: [{ x: 4, z: 4 }], ...(targeted ? { target } : {}) }), { signal });

    const spatialSearch = fixture.configuration.tools.find((tool) => tool.name === "spatial.search")!;
    const waterSearch = (water: boolean, constraints = {}) =>
      spatialSearch.execute(spatialSearch.parseInput({
        constraints: { water, ...constraints }, sort: "nearest", limit: 1
      }), { signal });
    const spatialCheck = fixture.configuration.tools.find((tool) => tool.name === "spatial.check")!;
    const checkLakeCenter = () =>
      spatialCheck.execute(spatialCheck.parseInput({ positions: [{ x: 4, z: 4 }] }), { signal });

    const initialWaterId = bodyId();
    expect(await sampleLakeCenter(true)).toMatchObject({ items: [{ water: true, id: initialWaterId }] });
    expect(
      await sample.execute(sample.parseInput({ positions: [{ x: 4, z: 4 }, { x: 200, z: 200 }] }), { signal })
    ).toMatchObject({
      items: [
        { position: { x: 4, z: 4 }, water: true, id: initialWaterId },
        { position: { x: 200, z: 200 }, water: false }
      ]
    });
    expect(await waterSearch(true)).toMatchObject({ status: "matched", items: [{ surface: { water: true } }] });
    expect(await waterSearch(true, { minimumElevationMetres: 30 })).toMatchObject({ status: "no_match", items: [] });

    async function applyEdit(transactionId: string, name: string, input: unknown) {
      const edit = editor.beginEdit(transactionId, signal);
      const tool = edit.tools.find((tool) => tool.name === name)!;
      await tool.execute(tool.parseInput(input), { signal });
      await edit.prepare(signal);
      await edit.commit();
      await edit.activate?.(signal);
      await edit.complete?.();
    }

    await applyEdit("disable-lake", "component.update", { ...target, props: { enabled: false } });
    expect(await sampleLakeCenter(false)).toMatchObject({ items: [{ water: false }] });
    expect(await checkLakeCenter()).toMatchObject({ items: [{ surface: { water: false } }] });
    expect(await waterSearch(true)).toMatchObject({ status: "no_match", items: [] });
    await applyEdit("undo-disable-lake", "history.undo", { transactionIds: ["disable-lake"] });

    await applyEdit("remove-lake", "component.remove", target);
    expect(await sampleLakeCenter(false)).toMatchObject({ items: [{ water: false }] });
    expect(await checkLakeCenter()).toMatchObject({ items: [{ surface: { water: false } }] });
    expect(await waterSearch(true)).toMatchObject({ status: "no_match", items: [] });
    await applyEdit("undo-remove-lake", "history.undo", { transactionIds: ["remove-lake"] });
    const restoredWaterId = bodyId();
    expect(restoredWaterId).not.toBe(initialWaterId);
    expect(await sampleLakeCenter(true)).toMatchObject({ items: [{ water: true, id: restoredWaterId }] });
    expect(await sampleLakeCenter(false)).toMatchObject({ items: [{ water: true, id: restoredWaterId }] });
    expect(await checkLakeCenter()).toMatchObject({ items: [{ surface: { water: true } }] });
    expect(await waterSearch(true)).toMatchObject({ status: "matched", items: [{ surface: { water: true } }] });
    expect(await waterSearch(false)).toMatchObject({ status: "matched", items: [{ surface: { water: false } }] });
  } finally {
    await fixture.dispose();
  }
});

it("tracks vegetationColors in planning transactions (commit/discard) and follows snow-priority mixed precipitation", async () => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "fixture_tx_and_weather" });
  try {
    const signal = new AbortController().signal;
    const beginEdit = fixture.configuration.definition.beginEdit!;
    const areaInput = {
      areaId: "meadow-zone",
      area: {
        shape: { kind: "circle", center: { x: 10, z: 10 }, radiusMetres: 12 },
        targetKinds: ["tree", "flower"],
        featherMetres: 2
      },
      colorOverride: { foliageColorRgb: [240, 180, 40] }
    };

    // 1. Discarded recolorArea must roll back vegetationColors cleanly
    const abortedEdit = await beginEdit("tx-color-abort", signal);
    const recolorAbort = abortedEdit.tools.find((t) => t.name === "vegetation.recolorArea")!;
    expect(await recolorAbort.execute(recolorAbort.parseInput(areaInput), { signal })).toMatchObject({ status: "applied" });
    expect(abortedEdit.hasChanges()).toBe(true);
    await abortedEdit.discard();
    await abortedEdit.complete?.();

    const checkClearAfterDiscard = await beginEdit("tx-color-check-discard", signal);
    const recolorCheck = checkClearAfterDiscard.tools.find((t) => t.name === "vegetation.recolorArea")!;
    expect(
      await recolorCheck.execute(
        recolorCheck.parseInput({ areaId: "meadow-zone", colorOverride: null }),
        { signal }
      )
    ).toMatchObject({ status: "unchanged" });
    await checkClearAfterDiscard.discard();
    await checkClearAfterDiscard.complete?.();

    // 2. Standalone committed recolorArea marks hasChanges() === true and persists for subsequent clear
    const commitEdit = await beginEdit("tx-color-commit", signal);
    const recolorCommit = commitEdit.tools.find((t) => t.name === "vegetation.recolorArea")!;
    expect(await recolorCommit.execute(recolorCommit.parseInput(areaInput), { signal })).toMatchObject({ status: "applied" });
    expect(commitEdit.hasChanges()).toBe(true);
    await commitEdit.prepare(signal);
    await commitEdit.commit();
    await commitEdit.activate?.(signal);
    await commitEdit.complete?.();

    const clearCommitted = await beginEdit("tx-color-clear", signal);
    const recolorClear = clearCommitted.tools.find((t) => t.name === "vegetation.recolorArea")!;
    expect(
      await recolorClear.execute(
        recolorClear.parseInput({ areaId: "meadow-zone", colorOverride: null }),
        { signal }
      )
    ).toMatchObject({ status: "applied" });
    expect(clearCommitted.hasChanges()).toBe(true);
    await clearCommitted.prepare(signal);
    await clearCommitted.commit();
    await clearCommitted.activate?.(signal);
    await clearCommitted.complete?.();

    // 3. Mixed rain + snow follows production snow-priority rule; zeroing both clears to "none"
    const runAtmo = async (txId: string, input: Record<string, unknown>) => {
      const edit = await beginEdit(txId, signal);
      const update = edit.tools.find((t) => t.name === "atmosphere.update")!;
      const get = edit.tools.find((t) => t.name === "atmosphere.get")!;
      await update.execute(update.parseInput(input), { signal });
      const res = (await get.execute(get.parseInput({}), { signal })) as { environment: { precipitation: string } };
      await edit.prepare(signal);
      await edit.commit();
      await edit.activate?.(signal);
      await edit.complete?.();
      return res.environment.precipitation;
    };

    expect(await runAtmo("tx-snow", { weatherPreset: "snow" })).toMatch(/^snow(?::\d+\.\d{2})?$/);
    expect(await runAtmo("tx-mixed", { precipitation: { rainIntensity: 0.8, snowIntensity: 0.2 } })).toBe("snow:0.20");
    expect(await runAtmo("tx-clear", { precipitation: { rainIntensity: 0, snowIntensity: 0 } })).toBe("none");
    expect(await runAtmo("tx-rain", { precipitation: { rainIntensity: 0.6, snowIntensity: 0 } })).toBe("rain:0.60");

    // 4. Undoing a dug river via history.undo must sync planning rivers/waters back to 0 across commit
    const readWaterCount = () => {
      const thumb = fixture.application.getWorldThumbnail() as { scene: { riverReachCount: number } };
      return thumb.scene.riverReachCount;
    };
    const readDocWaters = () =>
      (fixture.application.planning.document() as { plan: { waters: unknown[] } }).plan.waters.length;
    expect(readWaterCount()).toBe(0);
    expect(fixture.state.getRiversCreated()).toHaveLength(0);
    expect(readDocWaters()).toBe(0);

    const digEdit = await beginEdit("tx-dig-river", signal);
    const digRiver = digEdit.tools.find((t) => t.name === "water.digRiver")!;
    await digRiver.execute(digRiver.parseInput({}), { signal });
    await digEdit.prepare(signal);
    await digEdit.commit();
    await digEdit.activate?.(signal);
    await digEdit.complete?.();
    expect(readWaterCount()).toBe(1);
    expect(fixture.state.getRiversCreated()).toHaveLength(1);
    expect(readDocWaters()).toBe(1);

    const undoEdit = await beginEdit("tx-undo-river", signal);
    const undoTool = undoEdit.tools.find((t) => t.name === "history.undo")!;
    await undoTool.execute(undoTool.parseInput({ transactionIds: ["tx-dig-river"] }), { signal });
    await undoEdit.prepare(signal);
    await undoEdit.commit();
    await undoEdit.activate?.(signal);
    await undoEdit.complete?.();
    expect(readWaterCount()).toBe(0);
    expect(fixture.state.getRiversCreated()).toHaveLength(0);
    expect(readDocWaters()).toBe(0);

    // Subsequent edit must still observe 0 rivers (no stale riversCreated resurrection on commit)
    const noopEdit = await beginEdit("tx-post-undo-check", signal);
    await noopEdit.prepare(signal);
    await noopEdit.commit();
    await noopEdit.complete?.();
    expect(readWaterCount()).toBe(0);
    expect(fixture.state.getRiversCreated()).toHaveLength(0);
    expect(readDocWaters()).toBe(0);
  } finally {
    await fixture.dispose();
  }
});

it("restores vegetation resources and collision objects together on undo and redo", async () => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "fixture_vegetation_history" });
  try {
    const signal = new AbortController().signal;
    const beginEdit = fixture.configuration.definition.beginEdit!;
    const run = async (id: string, name: string, input: Record<string, unknown>) => {
      const edit = await beginEdit(id, signal);
      try {
        const tool = edit.tools.find((entry) => entry.name === name)!;
        const result = await tool.execute(tool.parseInput(input), { signal });
        await edit.prepare(signal);
        await edit.commit();
        await edit.activate?.(signal);
        return result;
      } finally {
        await edit.complete?.();
      }
    };
    const target = {
      anchor: { kind: "position", x: 12, z: 12 },
      relation: { kind: "at" }
    } as const;
    const resolvePlacement = () =>
      fixture.application.resolveSpatialTarget({ ...target, placement: { collision: "avoid" } });
    const readResources = () => fixture.application.planning!.document().authoredResources ?? [];
    const originalObjects = fixture.state.getObjects();
    const originalResources = readResources();
    expect(resolvePlacement).not.toThrow();

    expect(await run("create-tree", "vegetation.create", {
      plant: "tree", distribution: { kind: "single" }, target
    })).toMatchObject({ status: "applied" });
    const createdTreeRef = fixture.application
      .selectWorld({ domains: ["vegetation"], kinds: ["tree"], sources: ["authored"], limit: 1 })
      .items[0]!.ref;
    expect(
      await run("recolor-authored-tree", "vegetation.update", {
        ref: createdTreeRef,
        patch: { colorOverride: { foliageColorRgb: [240, 190, 40] } }
      })
    ).toMatchObject({ status: "applied" });
    await run("undo-recolor-authored-tree", "history.undo", { transactionIds: ["recolor-authored-tree"] });
    expect(readResources()).toHaveLength(originalResources.length + 1);
    expect(fixture.state.getObjects()).toHaveLength(originalObjects.length + 1);
    expect(resolvePlacement).toThrow(/冲突/);

    await run("undo-tree", "history.undo", { transactionIds: ["create-tree"] });
    expect(readResources()).toEqual(originalResources);
    expect(fixture.state.getObjects()).toEqual(originalObjects);
    expect(resolvePlacement).not.toThrow();

    await run("redo-tree", "history.redo", { transactionIds: ["create-tree"] });
    expect(readResources()).toHaveLength(originalResources.length + 1);
    expect(fixture.state.getObjects()).toHaveLength(originalObjects.length + 1);
    expect(resolvePlacement).toThrow(/冲突/);

    // 2. Over-dense tree cluster inside tiny radius fails with VEGETATION_CAPACITY_EXCEEDED without mutating resources
    await expect(
      run("impossible-tree-cluster", "vegetation.create", {
        plant: "tree",
        distribution: { kind: "area", radiusMetres: 3, count: 5 },
        target: { anchor: { kind: "position", x: -40, z: -40 }, relation: { kind: "at" } }
      })
    ).rejects.toThrow(/VEGETATION_CAPACITY_EXCEEDED/);
    expect(readResources()).toHaveLength(originalResources.length + 1);

    // 3. water.digLake polygon shoreline is sampled accurately by water.sample and spatial.check
    const dugLake = (await run("dig-pond", "water.digLake", {
      target: { anchor: { kind: "position", x: -30, z: 30 }, relation: { kind: "at" } },
      lengthMetres: 16,
      widthMetres: 14,
      depthMetres: 2
    })) as { center: { x: number; z: number } };
    const sampleTool = fixture.configuration.tools.find((t) => t.name === "water.sample")!;
    const spatialCheckTool = fixture.configuration.tools.find((t) => t.name === "spatial.check")!;
    expect(
      await sampleTool.execute(sampleTool.parseInput({ positions: [dugLake.center] }), { signal })
    ).toMatchObject({ items: [{ water: true }] });
    expect(
      await spatialCheckTool.execute(spatialCheckTool.parseInput({ positions: [dugLake.center] }), { signal })
    ).toMatchObject({ items: [{ surface: { water: true } }] });
  } finally {
    await fixture.dispose();
  }
});
