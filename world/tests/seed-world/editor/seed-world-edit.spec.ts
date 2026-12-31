import { describe, expect, it, vi } from "vitest";
import { createDefaultWeatherState } from "@galacean/engine";
import { VirtualProjectFiles } from "@galacean/engine-project/project-files/virtual-project-files";
import { seedWorldProjectFormats } from "../../../demos/seed-world/SeedWorldProjectFormats.ts";
import { PlanningAnimalProjectAuthoring } from "../../../demos/seed-world/src/planning/spatial/runtime/PlanningAnimalAuthoring";
import { beginSeedWorldProjectEdit } from "../../../demos/seed-world/agent-adapter/SeedWorldProjectEdit";
import type { RuntimeProjectContribution } from "@galacean/engine-runtime-editor/runtime-editor/runtime-editor.ts";
import { setup } from "./seed-world-edit-harness";

describe("Seed World saved editor document", () => {
  const editor = {
    format: "seed-world-editor", version: 2, revision: 3,
    memory: { tags: [], namedSelections: [], semanticSerial: 0 }
  };
  const format = seedWorldProjectFormats.get("SeedWorldEditor")!;
  const validate = (environment: unknown) => format.validate(JSON.stringify({ ...editor, settings: { environment } }));

  it("rejects nested data that the 3D runtime cannot restore", () => {
    expect(() => validate({ atmosphere: null })).toThrow("Invalid world editor environment atmosphere");
    expect(() => validate({ weatherChannels: null })).toThrow("Invalid world editor weather channels");
    expect(() => validate({ weatherChannels: { precipitation: { rainRate: 0.5 } } }))
      .toThrow("Invalid world editor weather channel precipitation");
    expect(() => validate({ weatherChannels: {
      precipitation: { ...createDefaultWeatherState().precipitation, rainRate: 2 }
    } })).toThrow("rainRate must be in [0, 1]");
  });

  it("accepts stored runtime weather and a reset sky color", () => {
    expect(() => validate({
      timeHours: 21,
      atmosphere: { skyColorRgb: null },
      weatherChannels: { precipitation: createDefaultWeatherState().precipitation }
    })).not.toThrow();
  });
});

describe("Seed World execute transactions", () => {

  const editorAsset = { virtualPath: "World/Editor.json", path: "runtime-world:editor", type: "SeedWorldEditor" };
  const teleport = 'return await tools.spatial.teleport({target: {anchor: {kind: "position", x: 1, y: 0, z: 2}, relation: {kind: "at"}, placement: {snapTo: "none"}}, heightOffset: 3});';
  const savedEditor = ({ native }: Awaited<ReturnType<typeof setup>>) =>
    JSON.parse(native.project.projectPackage.contents[editorAsset.virtualPath] as string);

  it.each([
    ["World/Editor.json", "JSON", "{}"],
    ["World/Editor.json", "JSON", "valid"],
    ["Elsewhere.json", "SeedWorldEditor", "valid"],
    ["World/Editor.json/Other.json", "JSON", "{}"],
    ["World/Editor.json.meta/Other.json", "JSON", "{}"]
  ])("rejects a conflicting %s asset (%s, %s) before publication", async (path, type, value) => {
    const test = await setup();
    const content = value === "valid" ? JSON.stringify(test.application.getEditorDocument()) : value;
    const result = await test.run(`await editor.asset.create(${JSON.stringify({ path, type, content })});`);
    expect(result).toMatchObject({
      ok: false,
      error: { phase: "publish", message: expect.stringContaining(editorAsset.virtualPath) }
    });
    expect(test.native.project.publicationRevision).toBe(0);
    expect(test.native.project.projectPackage.contents[path]).toBeUndefined();
    expect(test.native.project.history.query().undo).toHaveLength(0);
  });

  it.each(["document", "directory"])("reserves the settings sidecar before the first update against a nested %s", async kind => {
    const test = await setup();
    const { project, editor, signal } = test.native;
    const edit = editor.beginEdit("occupy", signal);
    await edit.run(({ draft, edited }) => {
      if (kind === "document") draft.writeDocument("World/Editor.json.meta/data/readme.txt", "note");
      else draft.createBundle([], {}, ["World/Editor.json.meta/empty"]);
      edited();
    });
    await edit.prepare(signal);
    await expect(edit.commit()).rejects.toThrow("World/Editor.json");
    await edit.discard();
    expect(project.persistenceStatus.commitSeq).toBe(0);
    expect(project.publicationRevision).toBe(0);
    expect(project.history.query().undo).toHaveLength(0);
    expect(await test.run(teleport)).toMatchObject({ ok: true });
    expect(savedEditor(test).settings.camera.position).toEqual([1, 3, 2]);
  });

  it("keeps legacy occupants removable, forbids expansion and accepts one-step repair", async () => {
    const blocker = "World/Editor.json.meta/render.json";
    const test = await setup(undefined, undefined, async ({ editor, signal, invoke, commit }) => {
      const legacy = editor.beginEdit("legacy", signal);
      await invoke(legacy, "asset.create", { path: blocker, type: "JSON", content: "{}" });
      await commit(legacy);
    });
    const { project } = test.native;
    const create = (path: string) => test.run(`await editor.asset.create({path:"${path}", type:"JSON", content:"{}"});`);
    expect(await create("World/Editor.json.metaX/render.json")).toMatchObject({ ok: true });
    expect(await create("World/Editor.json.meta.meta/render.json")).toMatchObject({ ok: true });
    expect(await create("World/Editor.json.meta/more.json")).toMatchObject({ ok: false, error: { phase: "publish" } });
    expect(project.projectPackage.contents[blocker]).toBe("{}");
    const repaired = await test.run(`
      await editor.asset.delete({path: "${blocker}"});
      await tools.time.update({timeHours: 18, transitionDuration: 0, waitForIbl: false});
    `);
    expect(repaired).toMatchObject({ ok: true, receipt: { status: "committed" } });
    expect(savedEditor(test).settings.environment.timeHours).toBe(18);
    const revision = project.publicationRevision;
    const undo = await test.run('await editor.history.undo({transactionIds:["edit-4"]});');
    expect(undo).toMatchObject({ ok: false, error: { phase: "publish" } });
    expect(project.publicationRevision).toBe(revision);
    expect(project.projectPackage.contents[blocker]).toBeUndefined();
    expect(savedEditor(test).settings.environment.timeHours).toBe(18);
  });

  it("refuses a generated metadata file over a directory before owner or direct publication", async () => {
    const test = await setup();
    const { project } = test.native;
    const path = "World/Animals/42.json";
    const blocker = path + ".meta/readme.json";
    expect(await test.run(`await editor.asset.create({path:"${blocker}",type:"JSON",content:"{}"});`)).toMatchObject({ ok: true });
    const animals = new PlanningAnimalProjectAuthoring(project);
    const birth = () => animals.save(42, {
      requestId: "test", requestKey: "test", behaviorSeed: 42,
      instance: { id: "animal:authored:test", typeId: "rabbit", appearanceId: "default", position: [0, 1, 2], heading: 0, scale: 1, version: 1 }
    });
    try {
      const seq = project.persistenceStatus.commitSeq;
      const index = () => new VirtualProjectFiles([project.fileProvider()]).snapshot();
      await expect(birth()).rejects.toThrow(path + ".meta");
      await expect(project.publishAsset({ virtualPath: path, path, type: "JSON" }, "{}")).rejects.toThrow(path + ".meta");
      expect(project.persistenceStatus.commitSeq).toBe(seq);
      expect(project.projectPackage.contents[path]).toBeUndefined();
      expect(animals.read(42)).toHaveLength(0);
      expect(index().kind(path + ".meta")).toBe("directory");
      expect(await test.run('await editor.asset.create({path:"Notes/free.json",type:"JSON",content:"{}"});')).toMatchObject({ ok: true });
      expect(await test.run(`await editor.asset.delete({path:"${blocker}"});`)).toMatchObject({ ok: true });
      await birth();
      expect(animals.read(42)).toHaveLength(1);
      expect(index().kind(path + ".meta")).toBe("file");
    } finally {
      animals.dispose();
    }
  });

  it("checks the reserved path on publication, including native documents and direct asset updates", async () => {
    const test = await setup();
    const { project, editor, signal } = test.native;
    const draft = editor.beginEdit("write-document", signal);
    await draft.run(({ draft, edited }) => {
      draft.writeDocument(editorAsset.virtualPath, "{}");
      edited();
    });
    await draft.prepare(signal);
    await expect(draft.commit()).rejects.toThrow("World/Editor.json");
    await draft.discard();
    const valid = JSON.stringify(test.application.getEditorDocument());
    await project.publishAsset(editorAsset, valid);
    await expect(project.publishAsset(editorAsset, "{}")).rejects.toThrow("Invalid world editor document");
    expect(project.projectPackage.contents[editorAsset.virtualPath]).toBe(valid);
  });

  // Simulate a transaction accepted by an older editor before this session's world participant connects.
  const withInvalidEditor = () => setup(undefined, undefined, async ({ editor, signal, invoke, commit }) => {
    const legacy = editor.beginEdit("legacy", signal);
    await invoke(legacy, "asset.create", { path: editorAsset.virtualPath, type: "JSON", content: "{}" });
    await commit(legacy);
  });

  it("allows native history to recover an invalid editor asset but cannot redo the invalid candidate", async () => {
    const test = await withInvalidEditor();
    const beginWorld = vi.spyOn(test.application, "beginEdit");
    expect(await test.run("return await editor.history.query({});")).toMatchObject({ ok: true });
    expect(await test.run('await editor.history.undo({transactionIds:["legacy"]});')).toMatchObject({
      ok: true, receipt: { status: "committed" }
    });
    expect(test.native.project.projectPackage.contents[editorAsset.virtualPath]).toBeUndefined();
    expect(await test.run('await editor.history.redo({transactionIds:["legacy"]});')).toMatchObject({
      ok: false,
      error: { phase: "publish", message: expect.stringContaining(editorAsset.virtualPath) }
    });
    expect(test.native.project.projectPackage.contents[editorAsset.virtualPath]).toBeUndefined();
    expect(beginWorld).not.toHaveBeenCalled();
    expect(await test.run(teleport)).toMatchObject({ ok: true });
  });

  it("allows an atomic native repair without starting a world draft from corrupt settings", async () => {
    const test = await withInvalidEditor();
    expect(await test.run(teleport)).toMatchObject({ ok: false });
    const doc = test.application.getEditorDocument();
    doc.settings.environment = { timeHours: 16, transitionDuration: 0, waitForIbl: false };
    const fixed = { path: editorAsset.virtualPath, type: editorAsset.type, content: JSON.stringify(doc) };
    const result = await test.run(`
      await editor.asset.delete({path: "World/Editor.json"});
      await editor.asset.create(${JSON.stringify(fixed)});
    `);
    expect(result).toMatchObject({ ok: true, receipt: { status: "committed" } });
    expect(savedEditor(test)).toEqual(doc);
    expect(test.port.readWorldState()?.lighting.timeHours).toBe(16);
  });

  it("can replace invalid editor content using an ordinary native update", async () => {
    const test = await setup(undefined, undefined, async ({ project }) => {
      await project.publishAsset(editorAsset, "{}");
    });
    const doc = test.application.getEditorDocument();
    const update = { path: editorAsset.virtualPath, content: JSON.stringify(doc) };
    expect(await test.run(`await editor.asset.update(${JSON.stringify(update)});`)).toMatchObject({
      ok: true, receipt: { status: "committed" }
    });
    expect(savedEditor(test)).toEqual(doc);
  });

  it.each(["during publication", "before activation", "after adoption"])(
    "bases the next task on the accepted document when the previous task stops %s",
    async phase => {
      const test = await setup();
      const controller = new AbortController();
      const { signal } = controller;
      const { project, editor } = test.native;
      const tx = beginSeedWorldProjectEdit(test.application, editor, "set-time", signal);
      const time = tx.tools.find(tool => tool.name === "time.update")!;
      await time.execute(time.parseInput({ timeHours: 18, transitionDuration: 7, waitForIbl: false }), { signal });
      await tx.prepare(signal);
      const off = project.registerProjectValidator(async () => {
        if (phase === "during publication") controller.abort();
      });
      await tx.commit();
      off();
      if (phase === "before activation") controller.abort();
      if (phase === "after adoption") {
        const stop = project.registerRuntimeActivation({ before: async () => controller.abort(), after: async () => {} });
        await expect(tx.activate(signal)).rejects.toThrow();
        stop();
      }
      expect(signal.aborted).toBe(true);
      // A cancelled task completes without retrying activation with a fresh signal.
      await tx.complete!();
      const accepted = savedEditor(test);
      expect(accepted).toMatchObject({ revision: 1, settings: { environment: { timeHours: 18 } } });
      expect(await test.run("return await tools.time.get();")).toMatchObject({ ok: true });
      expect(project.publicationRevision).toBe(1);
      expect(await test.run(teleport)).toMatchObject({ ok: true, receipt: { status: "committed" } });
      expect(savedEditor(test)).toMatchObject({
        revision: 2, settings: { environment: accepted.settings.environment, camera: { position: [1, 3, 2] } }
      });
      expect(test.application.getEditorDocument()).toEqual(savedEditor(test));
      expect(test.effects).toEqual([]);
      expect(await test.run('await editor.history.undo({transactionIds: ["edit-2"]});')).toMatchObject({ ok: true });
      expect(savedEditor(test)).toEqual(accepted);
      expect(test.application.getEditorDocument()).toEqual(accepted);
    }
  );

  it("keeps native editor settings, saved selections and transient handles across a world edit", async () => {
    const test = await setup();
    const transient = test.application.selectWorld({ limit: 1 }).selectionId;
    const doc = test.application.getEditorDocument();
    doc.revision = 8;
    doc.settings.environment = { timeHours: 6, transitionDuration: 0, waitForIbl: false };
    doc.memory.tags.push(["tree", ["pink"]]);
    doc.memory.namedSelections.push(["saved", { id: "from-asset", selection: { worldRevision: 0, items: [] } }]);
    doc.memory.semanticSerial = 15;
    await test.native.project.publishAsset(editorAsset, JSON.stringify(doc));
    expect(await test.run(teleport)).toMatchObject({ ok: true });
    expect(savedEditor(test)).toMatchObject({ ...doc, revision: 9 });
    expect(test.application.getSelection("saved").selectionId).toBe("from-asset");
    expect(test.application.getSelection(transient).selectionId).toBe(transient);
  });

  it("keeps the startup view independent of the saved camera on an unrelated edit", async () => {
    const test = await setup();
    const camera = test.port.readWorldState()!.camera;
    const doc = test.application.getEditorDocument();
    doc.settings.camera = { ...camera, position: [12, 13, 14] };
    await test.native.project.publishAsset(editorAsset, JSON.stringify(doc));
    await test.application.restoreEditorDocument(doc, test.native.signal, { restoreCamera: false });
    expect(await test.run('await tools.time.update({timeHours: 19, waitForIbl: false});')).toMatchObject({ ok: true });
    expect(test.port.readWorldState()!.camera).toEqual(camera);
    expect(savedEditor(test).settings.camera).toEqual(doc.settings.camera);
  });

  it("rejects a stale world draft if the editor asset changed before native draft materialization", async () => {
    const test = await setup();
    const { signal, project, editor } = test.native;
    const tx = beginSeedWorldProjectEdit(test.application, editor, "stale", signal);
    const time = tx.tools.find(tool => tool.name === "time.update")!;
    await time.execute(time.parseInput({ timeHours: 18, waitForIbl: false }), { signal });
    const replacement = test.application.getEditorDocument();
    replacement.settings.environment = { timeHours: 8, transitionDuration: 0, waitForIbl: false };
    await project.publishAsset(editorAsset, JSON.stringify(replacement));
    await expect(tx.prepare(signal)).rejects.toThrow("World/Editor.json");
    await tx.discard();
    expect(savedEditor(test)).toEqual(replacement);
  });

  it("commits project authoring before activation and can activate after cancellation with a fresh signal", async () => {
    const test = await setup();
    const before = test.application.getEditorDocument();
    const controller = new AbortController();
    const signal = controller.signal;
    const publish = test.native.project.publish.bind(test.native.project);
    vi.spyOn(test.native.project, "publish").mockImplementation(async (...args) => { const undo = await publish(...args); controller.abort(); return undo; });
    const transaction = beginSeedWorldProjectEdit(test.application, test.native.editor, "mixed", signal);
    const time = transaction.tools.find(tool => tool.name === "time.update")!;
    await time.execute(time.parseInput({ timeHours: 18, transitionDuration: 0, waitForIbl: false }), { signal });
    await transaction.prepare(signal);
    expect(test.native.project.projectPackage.contents["World/Editor.json"]).toBeUndefined();
    expect(test.application.getEditorDocument()).toEqual(before);
    await transaction.commit();
    expect(JSON.parse(test.native.project.projectPackage.contents["World/Editor.json"] as string).settings.environment.timeHours).toBe(18);
    expect(signal.aborted).toBe(true);
    await expect(transaction.activate(signal)).rejects.toThrow();
    expect(test.application.getEditorDocument()).toEqual(before);
    await transaction.activate(new AbortController().signal);
    expect(test.application.getEditorDocument().settings.environment?.timeHours).toBe(18);
    expect(test.port.readWorldState()?.lighting.timeHours).toBe(18);
    expect(await test.run('return await tools.time.get();')).toMatchObject({ ok: true });
    expect(test.application.getEditorDocument().settings.environment?.timeHours).toBe(18);
  });

  it.each(["before-commit", "during-failed-publication"] as const)("releases the prepared world after cancellation %s", async phase => {
    const test = await setup();
    const before = test.application.getEditorDocument();
    const controller = new AbortController();
    const begin = test.application.beginEdit.bind(test.application);
    let discard: ReturnType<typeof vi.fn>;
    vi.spyOn(test.application, "beginEdit").mockImplementation((...args) => {
      const world = begin(...args);
      discard = vi.fn(world.discard.bind(world));
      world.discard = discard;
      return world;
    });
    const publish = vi.spyOn(test.native.project, "publish").mockImplementation(async () => {
      controller.abort();
      throw new Error("publication unavailable");
    });
    const tx = beginSeedWorldProjectEdit(test.application, test.native.editor, "cancel-publication", controller.signal);
    const time = tx.tools.find(tool => tool.name === "time.update")!;
    await time.execute(time.parseInput({ timeHours: 18, transitionDuration: 0, waitForIbl: false }), { signal: controller.signal });
    await tx.prepare(controller.signal);
    if (phase === "before-commit") controller.abort();
    await expect(tx.commit()).rejects.toThrow(phase === "before-commit" ? "aborted" : "publication unavailable");
    expect(publish).toHaveBeenCalledTimes(phase === "before-commit" ? 0 : 1);
    expect(discard!).toHaveBeenCalledOnce();
    expect(test.application.getEditorDocument()).toEqual(before);
    expect(test.native.project.projectPackage.contents["World/Editor.json"]).toBeUndefined();
    await tx.discard();
    publish.mockRestore();
    expect(await test.run('return await tools.time.get();')).toMatchObject({ ok: true });
  });

  it("exposes the exact prepared world document before publication without leaking edits", async () => {
    const test = await setup();
    const before = test.application.getEditorDocument();
    const signal = new AbortController().signal;
    const transaction = test.application.beginEdit("persist-world", signal);
    expect(() => transaction.getPreparedDocument()).toThrow("not prepared");
    const time = transaction.tools.find(tool => tool.name === "time.update")!;
    await time.execute(time.parseInput({ timeHours: 18, transitionDuration: 0, waitForIbl: false }), { signal });
    await transaction.prepare(signal);
    const prepared = transaction.getPreparedDocument();
    expect(prepared.settings.environment?.timeHours).toBe(18);
    expect(test.application.getEditorDocument()).toEqual(before);
    Reflect.set(prepared.settings.environment!, "timeHours", 4);
    const stored = transaction.getPreparedDocument();
    expect(stored.settings.environment?.timeHours).toBe(18);
    await transaction.commit();
    expect(test.application.getEditorDocument()).toEqual(stored);
  });

  it("accepts the runtime world origin when validating a committed time edit", async () => {
    const test = await setup([0, 0]);
    const result = await test.run('return await tools.time.update({timeHours: 15, transitionDuration: 0, waitForIbl: false});');
    expect(result).toMatchObject({ok: true, output: {state: {world: {origin: [0, 0]}, lighting: {timeHours: 15}}}, receipt: {status: "committed"}});
    expect(test.port.readWorldState()?.lighting.timeHours).toBe(15);
    expect(test.application.getEditorDocument().settings.environment?.timeHours).toBe(15);
  });

  it("keeps a committed editor target and reports activation failure without inviting a duplicate edit", async () => {
    const test = await setup();
    test.port.updateEnvironment = vi.fn(async () => { throw new Error("IBL publication failed"); });
    const result = await test.run('await tools.time.update({ timeHours: 18, waitForIbl: false }); return null;');
    expect(result).toMatchObject({ ok: true, receipt: { status: "committed", runtimeErrors: [expect.stringContaining("IBL publication failed")] } });
    expect(test.application.getEditorDocument().settings.environment?.timeHours).toBe(18);
  });
});


it("undo restores a prior committed time target even if its activation failed", async () => {
  const test = await setup();
  const activate = test.port.updateEnvironment;
  test.port.updateEnvironment = async () => { throw new Error("activation failed"); };
  expect(await test.run('await tools.time.update({timeHours: 18, waitForIbl: false}); return null;'))
    .toMatchObject({ ok: true, receipt: { status: "committed", runtimeErrors: [expect.any(String)] } });
  expect(test.port.readWorldState()?.lighting.timeHours).toBe(12);
  test.port.updateEnvironment = activate;
  expect(await test.run('await tools.time.update({timeHours: 20, waitForIbl: false}); return null;')).toMatchObject({ ok: true });
  expect(await test.run('const h = await editor.history.query({}); return await editor.history.undo({transactionIds: [h.items[0].transactionId]});')).toMatchObject({ ok: true });
  expect(test.application.getEditorDocument().settings.environment?.timeHours).toBe(18);
  expect(test.port.readWorldState()?.lighting.timeHours).toBe(18);
});

it("rejects a history operation mixed with a new time edit", async () => {
  const test = await setup();
  expect(await test.run('await tools.time.update({timeHours: 18, waitForIbl: false});')).toMatchObject({ok: true});
  expect(await test.run('await tools.time.update({timeHours: 20, waitForIbl: false}); const h = await editor.history.query({}); await editor.history.undo({transactionIds: [h.items[0].transactionId]});')).toMatchObject({ok: false});
  expect(test.port.readWorldState()?.lighting.timeHours).toBe(18);
});

it("restores missing time configuration without replaying the old explicit transition start", async () => {
  const test = await setup();
  expect(await test.run('await tools.time.update({timeHours: 18, fromTimeHours: 6, transitionDuration: 7, waitForIbl: false}); return null;'))
    .toMatchObject({ ok: true });
  expect(test.application.getEditorDocument().settings.environment).toMatchObject({timeHours: 18, fromTimeHours: 6, transitionDuration: 7});
  expect(await test.run('const h = await editor.history.query({}); return await editor.history.undo({transactionIds: [h.items[0].transactionId]});')).toMatchObject({ ok: true });
  expect(test.application.getEditorDocument().settings.environment).toBeUndefined();
  expect(test.port.readWorldState()?.lighting.timeHours).toBe(12);
  expect(test.effects.at(-1)).toEqual({timeHours: 12, transitionDuration: 0, waitForIbl: false});
});

it.each(["time-first", "sky-first"])("keeps a time transition and IBL wait when merging an instant sky edit (%s)", async order => {
  const test = await setup();
  const time = 'await tools.time.update({timeHours: 20, transitionDuration: 7, waitForIbl: true});';
  const sky = 'await tools.atmosphere.update({atmosphere: {skyColorRgb: [180, 80, 255]}, transitionDuration: 0, waitForIbl: false});';
  expect(await test.run(order === "time-first" ? time + sky : sky + time)).toMatchObject({ok: true});
  expect(test.effects).toEqual([expect.objectContaining({
    timeHours: 20, atmosphere: {skyColorRgb: [180, 80, 255]}, transitionDuration: 7, waitForIbl: true
  })]);
});

it.each(["time-first", "sky-first"])("keeps an instant time change when the sky uses the default weather duration (%s)", async order => {
  const test = await setup();
  const time = 'await tools.time.update({timeHours: 20, transitionDuration: 0, waitForIbl: false});';
  const sky = 'await tools.atmosphere.update({atmosphere: {skyColorRgb: [180, 80, 255]}});';
  expect(await test.run(order === "time-first" ? time + sky : sky + time)).toMatchObject({ok: true});
  expect(test.effects).toEqual([expect.objectContaining({
    timeHours: 20, atmosphere: {skyColorRgb: [180, 80, 255]}, transitionDuration: 0, waitForIbl: true
  })]);
});

it.each([
  { atmosphere: { skyColorRgb: null }, duration: 3 },
  { atmosphere: { skyColorRgb: null, fogIntensity: 0.5 }, duration: 9 }
])("uses the weather duration only when clearing the sky also changes weather ($duration seconds)", async ({ atmosphere, duration }) => {
  const test = await setup();
  expect(await test.run(`
    await tools.atmosphere.update({atmosphere: ${JSON.stringify(atmosphere)}, transitionDuration: 9, waitForIbl: false});
    await tools.time.update({season: "winter", transitionDuration: 3, waitForIbl: false});
  `)).toMatchObject({ok: true});
  expect(test.effects).toEqual([expect.objectContaining({
    season: "winter", atmosphere, transitionDuration: duration, waitForIbl: false
  })]);
});

it("keeps ordered time writes and their intermediate draft reads, then undoes the whole execution", async () => {
  const test = await setup();
  expect(await test.run(`
    await tools.time.update({timeHours: 18, transitionDuration: 7, waitForIbl: false});
    const first = (await tools.time.get()).timeHours;
    await tools.time.update({timeHours: 20, transitionDuration: 2, waitForIbl: false});
    return [first, (await tools.time.get()).timeHours];
  `)).toMatchObject({ok: true, output: [18, 20]});
  expect(test.application.getEditorDocument().settings.environment).toMatchObject({timeHours: 20, transitionDuration: 2});
  expect(await test.run('const h = await editor.history.query({}); return await editor.history.undo({transactionIds: [h.items[0].transactionId]});')).toMatchObject({ok: true});
  expect(test.effects.map(effect => (effect as {timeHours: number}).timeHours)).toEqual([18, 20, 12]);
  expect(test.application.getEditorDocument().settings.environment).toBeUndefined();
});

it("redo restores the accepted target and options without replaying intermediate commands", async () => {
  const test = await setup();
  expect(await test.run('await tools.time.update({timeHours: 18, fromTimeHours: 6, transitionDuration: 7, waitForIbl: false});')).toMatchObject({ok: true});
  const original = test.application.getEditorDocument().settings;
  expect(await test.run('await editor.history.undo({transactionIds: ["edit-1"]});')).toMatchObject({ok: true});
  expect(test.port.readWorldState()?.lighting.timeHours).toBe(12);
  expect(await test.run('await editor.history.redo({transactionIds: ["edit-1"]});')).toMatchObject({ok: true});
  expect(test.application.getEditorDocument().settings).toEqual(original);
  expect(test.port.readWorldState()?.lighting.timeHours).toBe(18);
  expect(test.effects.at(-1)).toEqual({timeHours: 18, transitionDuration: 0, waitForIbl: false});
});

it("does not publish ordered time records after a caught editing failure", async () => {
  const test = await setup();
  const original = test.application.getEditorDocument();
  expect(await test.run(`
    await tools.time.update({timeHours: 18, waitForIbl: false});
    try { await editor.history.undo({transactionIds: ["missing"]}); } catch {}
    await tools.time.update({timeHours: 20, waitForIbl: false});
    return null;
  `)).toMatchObject({ok: false, receipt: {status: "aborted"}});
  expect(test.application.getEditorDocument()).toEqual(original);
  expect(test.effects).toEqual([]);
});


it("restores an originally absent camera target then accepts an independent environment edit", async () => {
  const test = await setup();
  const camera = test.port.readWorldState()!.camera;
  expect(await test.run('return await tools.spatial.teleport({target: {anchor: {kind: "position", x: 4, y: 0, z: 5}, relation: {kind: "at"}, placement: {snapTo: "none"}}, heightOffset: 2});'))
    .toMatchObject({ok: true});
  expect(test.application.getEditorDocument().settings.camera?.position).toEqual([4, 2, 5]);
  expect(await test.run('await editor.history.undo({transactionIds: ["edit-1"]});'))
    .toMatchObject({ok: true});
  expect(test.application.getEditorDocument().settings.camera).toBeUndefined();
  expect(test.port.readWorldState()!.camera).toEqual(camera);
  expect(await test.run('await tools.time.update({timeHours: 18, waitForIbl: false});')).toMatchObject({ok: true});
  expect(test.application.getEditorDocument().settings.environment?.timeHours).toBe(18);
});
