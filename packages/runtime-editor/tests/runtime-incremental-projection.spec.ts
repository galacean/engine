import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.hoisted(() => {
  (globalThis as any).window ??= {};
});
// The fixture uses real Entity/Component lifecycles but has no graphics device.
vi.mock("../src/runtime-editor/scene/runtime-scene-settings", () => ({
  applyRuntimeSceneSettings: vi.fn(async () => {})
}));
import {
  AssetPromise,
  Component,
  Entity,
  type JSONAsset,
  PrefabResource,
  Loader,
  ReflectionParser,
  ResourceManager,
  Script,
  Signal
} from "@galacean/engine";
import * as compiler from "@galacean/engine-project/runtime-editor/scene/runtime-project-compiler";
import { RuntimeScriptPreparationError } from "../src/runtime-editor/scripts/runtime-script-errors";
import { installRuntimeProjectScripts } from "../src/runtime-editor/scripts/runtime-engine-scripts";
import { RuntimeProjectScripts } from "../src/runtime-editor/scripts/runtime-project-scripts";
import { createRequire } from "node:module";
import { buildRuntimeScripts } from "../src/runtime-editor/scripts/runtime-script-builder";
import { RuntimeScriptModules } from "../src/runtime-editor/scripts/runtime-script-modules";
import { RuntimeScriptWorker } from "../src/runtime-editor/scripts/runtime-script-worker";
import { UnavailableProjectScript } from "../src/runtime-editor/scripts/runtime-unavailable-script";
import { historyFixture } from "./runtime-history-fixture";
import { NativeWaterHost } from "../../world-planning/src/spatial/runtime/NativeWaterHost";
import type { WaterSystem } from "../../water/src/water/native/WaterSystem";
import { applyRuntimeSceneSettings } from "../src/runtime-editor/scene/runtime-scene-settings";
import { RuntimeSceneEdit } from "../src/runtime-editor/scene/runtime-scene-edit";

const scenePath = "main.scene";
const events: string[] = [];
class Probe extends Component {
  value = 1;
  target: Probe | null = null;
  other: Entity | null = null;
  signal = new Signal();
  received = 0;
  receive() {
    this.received++;
  }
  get fail() {
    return false;
  }
  set fail(value: boolean) {
    if (value) throw Error("probe failure");
  }
  override _onAwake() {
    events.push(`awake:${this.entity.name}`);
  }
  override _onEnable() {
    events.push(`enable:${this.entity.name}`);
  }
  override _onDisable() {
    events.push(`disable:${this.entity.name}`);
  }
}
const cleanups: (() => void)[] = [];
beforeEach(() => {
  Loader.registerClass("IncrementalProbe", Probe);
  events.length = 0;
});
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
});

async function setup() {
  const f = await historyFixture();
  cleanups.push(f.dispose);
  async function edit(id: string, change: (scene: RuntimeSceneEdit) => void) {
    const tx = f.editor.beginEdit(id, f.signal);
    await tx.run(({ draft, edited }) => {
      change(new RuntimeSceneEdit(draft, scenePath));
      edited();
    });
    await tx.prepare(f.signal);
    return tx;
  }
  let root = "",
    child = "",
    unrelated = "",
    a = "",
    b = "",
    c = "";
  const seed = await edit("seed", (s) => {
    root = s.create({ name: "Root" }).id;
    child = s.create({ name: "Child", parentEntityId: root }).id;
    unrelated = s.create({ name: "Unrelated" }).id;
    a = s.addComponent(root, { type: "IncrementalProbe" }).id;
    b = s.addComponent(child, { type: "IncrementalProbe" }).id;
    c = s.addComponent(unrelated, { type: "IncrementalProbe" }).id;
  });
  await seed.commit();
  await seed.activate(f.signal);
  events.length = 0;
  return {
    ...f,
    edit,
    root,
    child,
    unrelated,
    a,
    b,
    c,
    projection: f.editor.projection,
    component: (id: string) => f.editor.projection.component(id) as Probe
  };
}

it("uses the prepared delta for a component addition and preserves existing subtree lifecycle", async () => {
  const f = await setup();
  const a = f.component(f.a),
    b = f.component(f.b),
    c = f.component(f.c);
  let added = "";
  const tx = await f.edit("add", (s) => {
    added = s.addComponent(f.root, { type: "IncrementalProbe", props: { value: 7 } }).id;
  });
  const validation = vi.spyOn(f.projection, "validate");
  const props = vi.spyOn(ReflectionParser.prototype, "parseProps");
  await tx.commit();
  await tx.activate(f.signal);
  expect(validation).not.toHaveBeenCalled();
  expect(props.mock.calls).toHaveLength(1);
  expect(props.mock.calls[0][0]).toBe(f.component(added));
  expect(f.component(added).value).toBe(7);
  expect(f.component(f.a)).toBe(a);
  expect(f.component(f.b)).toBe(b);
  expect(f.component(f.c)).toBe(c);
  expect(events).toContain("disable:Root");
  expect(events).toContain("disable:Child");
  expect(events).toContain("enable:Root");
  expect(events).toContain("enable:Child");
  expect(events).not.toContain("disable:Unrelated");
  expect(f.projection.sourceIdentity(f.component(added))?.componentId).toBe(added);
});

it("allocates forward/cyclic references and rebinds unchanged consumers after component replacement", async () => {
  const f = await setup();
  let x = "",
    y = "";
  const tx = await f.edit("references", (s) => {
    x = s.addComponent(f.root, { type: "IncrementalProbe", props: { value: 9 } }).id;
    y = s.addComponent(f.unrelated, {
      type: "IncrementalProbe",
      props: { target: { $component: x }, other: { $entity: f.child } }
    }).id;
    s.updateComponent(x, { target: { $component: y } });
  });
  await tx.commit();
  await tx.activate(f.signal);
  const old = f.component(x),
    consumer = f.component(y);
  expect(old.target).toBe(consumer);
  expect(consumer.target).toBe(old);
  expect(consumer.other).toBe(f.projection.entity(f.child));
  const replace = await f.edit("replace", (s) => s.reconcileComponent(x, {}, ["value"]));
  const validate = vi.spyOn(f.projection, "validate");
  await replace.commit();
  await replace.activate(f.signal);
  expect(validate).not.toHaveBeenCalled();
  expect(old.destroyed).toBe(true);
  expect(f.component(x)).not.toBe(old);
  expect(f.component(y)).toBe(consumer);
  expect(consumer.target).toBe(f.component(x));
  expect(f.component(x).target).toBe(consumer);
  expect(f.component(x).value).toBe(1);
  expect(f.projection.sourceIdentity(old)).toBeUndefined();
});

it("resolves component IDs after same-type deletion changes compiled selector indices", async () => {
  const f = await setup();
  let second = "";
  const add = await f.edit("second", (s) => {
    second = s.addComponent(f.root, { type: "IncrementalProbe", props: { value: 8 } }).id;
    s.updateComponent(f.c, { target: { $component: second } });
  });
  await add.commit();
  await add.activate(f.signal);
  const retained = f.component(second);
  const remove = await f.edit("remove-first", (s) => {
    s.removeComponent(f.a);
    s.updateComponent(f.b, { target: { $component: second } });
  });
  await remove.commit();
  await remove.activate(f.signal);
  expect(f.component(f.a)).toBeUndefined();
  expect(f.component(second)).toBe(retained);
  expect(f.component(f.b).target).toBe(retained);
  expect(f.component(f.c).target).toBe(retained);
});

it("updates moved hierarchy edges and deletes subtrees without replacing unrelated objects", async () => {
  const f = await setup();
  const child = f.projection.entity(f.child),
    unrelated = f.projection.entity(f.unrelated);
  const move = await f.edit("move", (s) => s.reparent(f.child, f.unrelated));
  await move.commit();
  await move.activate(f.signal);
  expect(child?.parent).toBe(unrelated);
  const remove = await f.edit("remove-tree", (s) => s.delete(f.root));
  await remove.commit();
  await remove.activate(f.signal);
  expect(f.projection.entity(f.root)).toBeUndefined();
  expect(f.component(f.a)).toBeUndefined();
  expect(child?.destroyed).toBe(false);
  expect(f.projection.entity(f.child)).toBe(child);
});

it("derives undo/redo deltas from restored Source and preserves reference identity", async () => {
  const f = await setup();
  const change = await f.edit("link", (s) => {
    s.updateComponent(f.a, { value: 5 });
    s.updateComponent(f.c, { target: { $component: f.a } });
  });
  await change.commit();
  await change.activate(f.signal);
  const identity = f.projection.queryComponents({ id: f.a })[0];
  const undo = f.editor.beginEdit("undo", f.signal);
  await undo.moveHistory({ direction: "undo", transactionIds: ["link"] });
  await undo.prepare(f.signal);
  const validate = vi.spyOn(f.projection, "validate");
  await undo.commit();
  await undo.activate(f.signal);
  expect(validate).not.toHaveBeenCalled();
  expect(f.component(f.a).value).toBe(1);
  expect(f.component(f.c).target).toBeNull();
  const redo = f.editor.beginEdit("redo", f.signal);
  await redo.moveHistory({ direction: "redo", transactionIds: ["link"] });
  await redo.prepare(f.signal);
  validate.mockClear();
  await redo.commit();
  await redo.activate(f.signal);
  expect(validate).not.toHaveBeenCalled();
  expect(f.component(f.a).value).toBe(5);
  expect(f.component(f.c).target).toBe(f.component(f.a));
  expect(f.projection.resolveComponent(identity)).toBe(f.component(f.a));
});

it("retains accepted authoring after activation failure and recovers through a full apply", async () => {
  const f = await setup();
  const untouched = f.component(f.c);
  untouched.value = 123; // Host-owned runtime state must survive another component's failure.
  vi.mocked(applyRuntimeSceneSettings).mockClear();
  const failing = await f.edit("fail", (s) => s.updateComponent(f.a, { fail: true }));
  await failing.commit();
  await expect(failing.activate(f.signal)).rejects.toThrow("probe failure");
  expect(f.project.history.read("fail").runtime).toBe("failed");
  expect(f.project.projectPackage.contents[scenePath]).toContain('"fail":true');
  expect(() => f.projection.queryComponents()).toThrow("recovery");
  const undo = f.editor.beginEdit("recover", f.signal);
  await undo.moveHistory({ direction: "undo", transactionIds: ["fail"] });
  await undo.prepare(f.signal);
  const validate = vi.spyOn(f.projection, "validate");
  await undo.commit();
  await undo.activate(f.signal);
  expect(validate).toHaveBeenCalledOnce();
  expect(f.component(f.a).value).toBe(1);
  expect(f.projection.queryComponents()).toHaveLength(3);
  expect(f.component(f.c)).toBe(untouched);
  expect(untouched.value).toBe(123);
  expect(vi.mocked(applyRuntimeSceneSettings).mock.calls.every((call) => call[2].size === 0)).toBe(true);
});

it("includes an earlier committed edit whose activation was cancelled", async () => {
  const f = await setup();
  const first = await f.edit("first", (s) => s.updateComponent(f.a, { value: 3 }));
  await first.commit();
  const controller = new AbortController();
  controller.abort();
  await expect(first.activate(controller.signal)).rejects.toThrow();
  const next = await f.edit("next", (s) => s.updateComponent(f.b, { value: 4 }));
  await next.commit();
  await next.activate(f.signal);
  expect(f.component(f.a).value).toBe(3);
  expect(f.component(f.b).value).toBe(4);
});

it("rejects a stale prepared target when a later publication wins before activation", async () => {
  const f = await setup();
  const first = await f.edit("first", (s) => s.updateComponent(f.a, { value: 3 }));
  await first.commit();
  const next = await f.edit("next", (s) => s.updateComponent(f.a, { value: 4 }));
  await next.commit();
  const validate = vi.spyOn(f.projection, "validate");
  await first.activate(f.signal);
  expect(validate).toHaveBeenCalled();
  expect(f.component(f.a).value).toBe(4);
  await next.activate(f.signal);
  expect(f.component(f.a).value).toBe(4);
});

it("falls back after runtime parent or registered class changes", async () => {
  const f = await setup();
  const tx = await f.edit("change", (s) => s.updateComponent(f.a, { value: 6 }));
  await tx.commit();
  f.projection.entity(f.unrelated)!.addChild(f.projection.entity(f.root)!);
  const validate = vi.spyOn(f.projection, "validate");
  await tx.activate(f.signal);
  expect(validate).toHaveBeenCalled();
  expect(f.projection.entity(f.root)?.parent).toBeNull();
  const next = await f.edit("class-change", (s) => s.updateComponent(f.a, { value: 7 }));
  await next.commit();
  class Replacement extends Probe {}
  abstract class ProjectLoader extends Loader<unknown> {}
  ProjectLoader.registerClass("IncrementalProbe", Replacement);
  validate.mockClear();
  await next.activate(f.signal);
  expect(validate).toHaveBeenCalled();
  expect(f.component(f.a)).toBeInstanceOf(Replacement);
});

it("falls back for whole-Scene writes without a structured journal", async () => {
  const f = await setup();
  const tx = f.editor.beginEdit("raw", f.signal);
  await tx.run(({ draft, edited }) => {
    const source = JSON.parse(draft.read(scenePath) as string);
    source.components.find((c: { id: string }) => c.id === f.a).props = { value: 12 };
    draft.update(scenePath, JSON.stringify(source));
    expect(draft.changedAssetPaths()).toContain(scenePath);
    edited();
  });
  await tx.prepare(f.signal);
  const validate = vi.spyOn(f.projection, "validate");
  await tx.commit();
  await tx.activate(f.signal);
  expect(validate).toHaveBeenCalledOnce();
  expect(f.component(f.a).value).toBe(12);
});

it("does not replay unchanged signal bindings, and rebinds a replaced signal target", async () => {
  const f = await setup();
  const link = await f.edit("signal", (s) => {
    s.updateComponent(f.a, { value: 8 });
    s.updateComponent(f.c, { signal: { $signal: [{ target: { $component: f.a }, methodName: "receive" }] } });
  });
  await link.commit();
  await link.activate(f.signal);
  const publisher = f.component(f.c),
    old = f.component(f.a);
  const update = await f.edit("value", (s) => s.updateComponent(f.a, { value: 9 }));
  await update.commit();
  await update.activate(f.signal);
  publisher.signal.invoke();
  expect(old.received).toBe(1);
  const replace = await f.edit("replace", (s) => s.reconcileComponent(f.a, {}, ["value"]));
  await replace.commit();
  await replace.activate(f.signal);
  publisher.signal.invoke();
  expect(f.component(f.a).received).toBe(1);
  expect(old.received).toBe(1);
});

it("keeps a rejected dangling-reference transaction out of authoring and runtime", async () => {
  const f = await setup();
  const link = await f.edit("link", (s) => s.updateComponent(f.c, { target: { $component: f.a } }));
  await link.commit();
  await link.activate(f.signal);
  const before = f.project.projectPackage.contents[scenePath],
    old = f.component(f.a);
  await expect(f.edit("invalid", (s) => s.removeComponent(f.a))).rejects.toThrow();
  expect(f.project.projectPackage.contents[scenePath]).toBe(before);
  expect(f.component(f.a)).toBe(old);
  expect(f.component(f.c).target).toBe(old);
});

it("does no component work for a net-zero edit", async () => {
  const f = await setup();
  const tx = await f.edit("net-zero", (s) => {
    const id = s.addComponent(f.root, { type: "IncrementalProbe" }).id;
    s.removeComponent(id);
    s.updateComponent(f.a, { value: 2 });
    s.reconcileComponent(f.a, {}, ["value"]);
  });
  const props = vi.spyOn(ReflectionParser.prototype, "parseProps");
  await tx.commit();
  await tx.activate(f.signal);
  expect(props).not.toHaveBeenCalled();
  expect(events).toEqual([]);
});

it("retries a failed consumer without replaying a successfully applied component addition", async () => {
  const f = await setup();
  let added = "";
  const tx = await f.edit("add", (s) => {
    added = s.addComponent(f.root, { type: "IncrementalProbe" }).id;
  });
  const unregister = f.project.registerRuntimeActivation({
    before: async () => {},
    after: async () => {
      throw Error("consumer failed");
    }
  });
  await tx.commit();
  await expect(tx.activate(f.signal)).rejects.toThrow("consumer failed");
  const instance = f.component(added);
  events.length = 0;
  unregister();
  await tx.activate(f.signal);
  expect(f.component(added)).toBe(instance);
  expect(events).toEqual([]);
});

async function scriptActivation() {
  vi.stubGlobal("window", new EventTarget());
  cleanups.push(() => vi.unstubAllGlobals());
  const f = await historyFixture();
  cleanups.push(f.dispose);
  const manager = new ResourceManager(f.scene.engine);
  Object.assign(f.scene.engine, { resourceManager: manager });
  Object.assign(f.scene._componentsManager, { addOnStartScript() {}, removeOnStartScript() {} });
  class Behavior extends Script {}
  const script = "ActivationBehavior.ts";
  vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue({
    entries: {},
    files: {},
    dependencies: { [script]: [] }
  });
  const load = vi.spyOn(RuntimeScriptModules.prototype, "load").mockResolvedValue({ default: Behavior });
  const register = vi.spyOn(manager, "registerVirtualResources");
  const seed = f.editor.beginEdit("seed", f.signal);
  const id = await seed.run(({ draft, edited }) => {
    draft.create(
      { virtualPath: script, path: script, type: "script" },
      'import { Script } from "@galacean/engine"; export default class Behavior extends Script {}'
    );
    draft.create({ virtualPath: "data.json", path: "data.json", type: "JSON" }, '{"v":0}');
    const scene = new RuntimeSceneEdit(draft, scenePath);
    const root = scene.create({ name: "Root" });
    const component = scene.addComponent(root.id, { type: "Script", script: { $ref: script } });
    edited();
    return component.id;
  });
  await f.commit(seed);
  const current = () => f.editor.projection.component(id);
  const initial = current();
  expect(initial).toBeInstanceOf(Behavior);
  const original = register.mock.calls.at(-1)![0].find((file) => file.virtualPath === "data.json")!.path;
  register.mockClear();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const created = vi.spyOn(URL, "createObjectURL");
  const edit = f.editor.beginEdit("change", f.signal);
  await edit.run(({ draft, edited }) => {
    draft.update("data.json", '{"v":1}');
    edited();
  });
  await edit.prepare(f.signal);
  await edit.commit();
  const prepare = vi.spyOn(RuntimeProjectScripts.prototype, "prepare");
  const assetUrl = (path = "data.json") =>
    (prepare.mock.calls.at(-1)![2]["@galacean/editor-assets"] as { assetUrl(path: string): string }).assetUrl(path);
  const read = async () => (await manager.load<JSONAsset>("data.json")).data;
  const checkRecovery = async () => {
    expect(Loader.getClass(script)).toBe(Behavior);
    expect(f.editor.runtimeDiagnostics()).toEqual([]);
    expect(current()).toBe(initial);
    expect(revoke).not.toHaveBeenCalledWith(original);
    for (const { type, value } of created.mock.results) {
      if (type === "return") expect(revoke).toHaveBeenCalledWith(value);
    }
    expect(await read()).toEqual({ v: 0 });
    await edit.activate(f.signal);
    expect(current()).toBe(initial);
    expect(await read()).toEqual({ v: 1 });
    expect(revoke).toHaveBeenCalledWith(original);
  };
  return { ...f, Behavior, load, register, current, edit, read, checkRecovery, assetUrl, original, revoke };
}

it.each(["before", "after"])(
  "retains the last accepted manifest if resources keep changing %s script loading",
  async (phase) => {
    const f = await scriptActivation();
    const owner = f.project.ownRuntimeAsset({ virtualPath: "clock.json", path: "clock.json", type: "JSON" }, "project");
    cleanups.push(owner.dispose);
    let writes = 0;
    const tick = () => owner.update(() => ({ content: JSON.stringify({ tick: ++writes }), value: undefined }));
    let writing = phase === "before";
    if (phase === "after")
      f.load.mockImplementationOnce(async () => {
        await tick();
        writing = true;
        return { default: f.Behavior };
      });
    const compile = compiler.compileProjectResourcesAsync;
    vi.spyOn(compiler, "compileProjectResourcesAsync").mockImplementation(async (...args) => {
      const compiled = await compile(...args);
      if (writing) await tick();
      return compiled;
    });
    await expect(f.edit.activate(f.signal)).rejects.toThrow(/retry activation/i);
    writing = false;
    expect(writes).toBe(phase === "before" ? 4 : 5);
    if (phase === "before") {
      expect(f.register).not.toHaveBeenCalled();
      await f.checkRecovery();
    } else {
      expect(f.register).toHaveBeenCalledOnce();
      expect(await f.read()).toEqual({ v: 1 });
      expect(await (await fetch(f.assetUrl())).json()).toEqual({ v: 1 });
      await f.edit.activate(f.signal);
      expect(await (await fetch(f.assetUrl("clock.json"))).json()).toEqual({ tick: 5 });
    }
  }
);

it("keeps an accepted script URL live when activation is cancelled during module evaluation", async () => {
  const f = await scriptActivation();
  const controller = new AbortController();
  let captured = "";
  f.load.mockImplementationOnce(async () => {
    captured = f.assetUrl();
    controller.abort(new Error("cancel"));
    return { default: f.Behavior };
  });
  await expect(f.edit.activate(controller.signal)).rejects.toThrow("cancel");
  expect(f.register).toHaveBeenCalledOnce();
  expect(f.assetUrl()).toBe(captured);
  expect(await (await fetch(captured)).json()).toEqual({ v: 1 });
  expect(await f.read()).toEqual({ v: 1 });
  expect(f.revoke).toHaveBeenCalledWith(f.original);
  await f.edit.activate(f.signal);
  expect(f.assetUrl()).toBe(captured);
});

function importNativeScriptsInNode() {
  vi.mocked(URL.createObjectURL).mockRestore();
  const create = URL.createObjectURL.bind(URL);
  // Node can import data URLs but cannot import blob URLs. Keep native ESM
  // identity (including transitive imports) and use real Blob URLs for assets.
  class SourceBlob extends Blob {
    constructor(
      readonly parts: BlobPart[],
      options: BlobPropertyBag
    ) {
      super(parts, options);
    }
  }
  vi.stubGlobal("Blob", SourceBlob);
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) =>
    blob instanceof SourceBlob && blob.type === "text/javascript"
      ? "data:text/javascript;base64," +
        Buffer.from(String(blob.parts[0]) + "\n// " + crypto.randomUUID()).toString("base64")
      : create(blob)
  );
}

it("preserves constructor precedence, receiver identity and optional calls for application load properties", async () => {
  const f = await scriptActivation();
  f.load.mockRestore();
  importNativeScriptsInNode();
  const script = "ActivationBehavior.ts";
  const source = `import { Script } from "@galacean/engine";
    let effects = 0;
    const actions = { load: class { value = 42; static Other = class { value = 43 } } };
    const once = () => { effects++; return actions; };
    const values = [new actions.load().value, new actions["load"]().value, new actions.load.Other().value,
      new (once().load.Other)().value];
    const obj = { load() { return this; } };
    const missing = undefined;
    missing?.load(++effects);
    export default class Behavior extends Script {
      values = [...values, new actions.load().value, effects, obj.load() === obj];
    }`;
  vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue(
    await buildRuntimeScripts(
      { sources: { [script]: source }, dependencies: { [script]: [] }, resolutions: { [script]: {} } },
      { "@galacean/engine": ["Script"] },
      createRequire(import.meta.url)("esbuild-wasm").build
    )
  );
  const edit = f.editor.beginEdit("compile", f.signal);
  await edit.run(({ draft, edited }) => {
    draft.update(script, source);
    edited();
  });
  await f.commit(edit);
  expect(f.current()).toMatchObject({ values: [42, 42, 43, 43, 42, 1, true] });
});

it.each(["success", "registration failure", "retry", "retry after failed Scene apply"])(
  "publishes one Prefab generation to live and nested references (%s)",
  async (mode) => {
    const f = await scriptActivation();
    await f.edit.activate(f.signal);
    f.load.mockRestore();
    importNativeScriptsInNode();
    const manager = f.scene.engine.resourceManager;
    const script = "ActivationBehavior.ts";
    const gate = "Gate.ts";
    const child = "child.prefab";
    const parent = "parent.prefab";
    const prefab = (path: string, props = {}) =>
      JSON.stringify({
        asset: { version: "2.0" },
        root: "root",
        entities: [{ id: "root", name: "Template", components: ["component"] }],
        components: [{ id: "component", type: "Script", script: { $ref: path }, props }]
      });
    const sources = {
      [gate]: `import { Script } from "@galacean/engine";
        export const state = {};
        export default class Gate extends Script {
          template = null;
          get state() { return state; }
        }`,
      [script]: ""
    };
    let gateId = "";
    const prepare = async (version: number, body = "") => {
      sources[script] = `import { Script } from "@galacean/engine";
        import { state } from "./Gate";
        ${body}
        export default class Behavior extends Script { version = ${version}; }`;
      const compiled = await buildRuntimeScripts(
        {
          sources,
          dependencies: { [gate]: [], [script]: [gate] },
          resolutions: { [gate]: {}, [script]: { "./Gate": gate } }
        },
        { "@galacean/engine": ["Script"] },
        createRequire(import.meta.url)("esbuild-wasm").build
      );
      vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue(compiled);
      const edit = f.editor.beginEdit("revision " + version, f.signal);
      await edit.run(({ draft, edited }) => {
        draft.update(script, sources[script]);
        if (version === 1) {
          draft.create({ virtualPath: gate, path: gate, type: "script" }, sources[gate]);
          draft.create({ virtualPath: child, path: child, type: "Prefab" }, prefab(script));
          draft.create(
            { virtualPath: parent, path: parent, type: "Prefab" },
            prefab(gate, { template: { $ref: child } })
          );
          const scene = new RuntimeSceneEdit(draft, scenePath);
          gateId = scene.addComponent(scene.create({ name: "Gate" }).id, {
            type: "Script",
            script: { $ref: gate },
            props: { template: { $ref: child } }
          }).id;
        }
        edited();
      });
      await edit.prepare(f.signal);
      await edit.commit();
      return () => edit.activate(f.signal);
    };
    const activate = async (version: number, body?: string) => {
      const run = await prepare(version, body);
      await run();
    };
    await activate(1);
    type Gate = Script & {
      template: PrefabResource;
      state: { ready?: boolean };
    };
    const reader = f.editor.projection.component(gateId) as Gate;
    const { state } = reader;
    const unrelated = manager._getRemoteUrl("data.json");
    if (mode === "success") {
      await activate(3);
    } else if (mode === "registration failure") {
      const retry = await prepare(3);
      const path = manager._getRemoteUrl(child);
      const held = reader.template;
      const previousClass = Loader.getClass(script);
      const register = f.register.getMockImplementation() ?? ResourceManager.prototype.registerVirtualResources;
      f.register.mockImplementation((resources) => {
        if (resources.some((file) => file.virtualPath === child)) throw Error("registration rejected");
        return register.call(manager, resources);
      });
      await expect(retry()).rejects.toThrow("registration rejected");
      f.register.mockRestore();
      expect(Loader.getClass(script)).toBe(previousClass);
      expect(manager._getRemoteUrl(child)).toBe(path);
      expect((await f.project.resources()).find((file) => file.virtualPath === child)?.path).toBe(path);
      expect(f.revoke).not.toHaveBeenCalledWith(path);
      expect(await manager.load(child)).toBe(held);
      await retry();
      expect(f.revoke).toHaveBeenCalledWith(path);
    } else {
      const retry = await prepare(3, 'if (!state.ready) throw Error("not ready");');
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(retry()).rejects.toThrow("not ready");
        const cached = await manager.load<PrefabResource>(parent);
        const holder = cached.instantiate().getComponent(Script) as Gate;
        expect(holder.template.instantiate().getComponent(Script)).toBeInstanceOf(UnavailableProjectScript);
        expect(reader.template.instanceId).toBe(holder.template.instanceId);
      }
      state.ready = true;
      if (mode === "retry after failed Scene apply") {
        vi.spyOn(f.editor.projection, "apply").mockRejectedValueOnce(Error("interrupted after publication"));
        await expect(retry()).rejects.toThrow("interrupted after publication");
        const published = await manager.load<PrefabResource>(child);
        expect(reader.template.instanceId).not.toBe(published.instanceId);
        expect(published.instantiate().getComponent(Script)).toMatchObject({ version: 3 });
      }
      await retry();
    }
    const fresh = await manager.load<PrefabResource>(child);
    const outer = await manager.load<PrefabResource>(parent);
    expect(fresh.instantiate().getComponent(Script)).toMatchObject({ version: 3 });
    expect((outer.instantiate().getComponent(Script) as Gate).template.instanceId).toBe(fresh.instanceId);
    expect(f.editor.projection.component(gateId)?.instanceId).toBe(reader.instanceId);
    expect(reader.template.instanceId).toBe(fresh.instanceId);
    expect(manager._getRemoteUrl("data.json")).toBe(unrelated);
    expect(f.editor.runtimeDiagnostics()).toEqual([]);
  }
);

it("refreshes cached templates when the constructor changes without changing the authored script", async () => {
  const f = await scriptActivation();
  await f.edit.activate(f.signal);
  const path = "linked.prefab";
  const seed = f.editor.beginEdit("add-template", f.signal);
  const root = await seed.run(({ draft, edited }) => {
    draft.create(
      { virtualPath: path, path, type: "Prefab" },
      JSON.stringify({
        asset: { version: "2.0" },
        root: "r",
        entities: [{ id: "r", components: ["s"] }],
        components: [{ id: "s", type: "Script", script: { $ref: "ActivationBehavior.ts" } }]
      })
    );
    edited();
    return new RuntimeSceneEdit(draft, scenePath).create({ name: "Linked", prefab: path }).id;
  });
  await f.commit(seed);
  const manager = f.scene.engine.resourceManager;
  const first = await manager.load<PrefabResource>(path);
  class Behavior extends Script {}
  f.load.mockResolvedValue({ default: Behavior });
  const next = f.editor.beginEdit("save-note", f.signal);
  await next.documents!.write("note.md", "same bytes");
  await f.commit(next);
  const template = await manager.load<PrefabResource>(path);
  expect(template).not.toBe(first);
  expect(f.editor.projection.entity(root)!.getComponent(Script)).toBeInstanceOf(Behavior);
  const clone = template.instantiate();
  expect(clone.getComponent(Script)).toBeInstanceOf(Behavior);
  clone.destroy();
});

it.each(["unavailable", "same-name class"])(
  "rebinds only the affected Prefab when an added script changes constructor without a source edit (%s)",
  async (mode) => {
    const f = await scriptActivation();
    await f.edit.activate(f.signal);
    const path = "Late.ts";
    const prefab = "linked.prefab";
    vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue({
      entries: {},
      files: {},
      dependencies: { "ActivationBehavior.ts": [], [path]: [] }
    });
    const actor = () =>
      class Actor extends Script {
        value = 0;
      };
    const original = actor();
    const recovered = actor();
    let ready = false;
    f.load.mockImplementation(async (entry) => {
      if (entry !== path) return { default: f.Behavior };
      if (!ready && mode === "unavailable") throw Error("not ready");
      return { default: ready ? recovered : original };
    });
    const seed = f.editor.beginEdit("add-linked-script", f.signal);
    const { linked, id, peer, watcher } = await seed.run(({ draft, edited }) => {
      draft.create(
        { virtualPath: path, path, type: "script" },
        'import { Script } from "@galacean/engine"; export default class Actor extends Script { value = 0; }'
      );
      draft.create(
        { virtualPath: prefab, path: prefab, type: "Prefab" },
        JSON.stringify({ asset: { version: "2.0" }, root: "r", entities: [{ id: "r" }], components: [] })
      );
      const scene = new RuntimeSceneEdit(draft, scenePath);
      const linked = scene.create({ name: "Linked", prefab }).id;
      const id = scene.addComponent(linked, { type: "Script", script: { $ref: path }, props: { value: 97 } }).id;
      const peer = scene.create({ name: "Peer", prefab }).id;
      scene.addComponent(peer, { type: "Script", script: { $ref: "ActivationBehavior.ts" } });
      const watcher = scene.addComponent(scene.create({ name: "Watcher" }).id, {
        type: "IncrementalProbe",
        props: { other: { $entity: linked } }
      }).id;
      edited();
      return { linked, id, peer, watcher };
    });
    if (mode === "unavailable") await expect(f.commit(seed)).rejects.toThrow("not ready");
    else await f.commit(seed);
    const view = f.editor.projection;
    const identity = view.queryComponents({ id })[0];
    expect(view.resolveComponent(identity)).toBeInstanceOf(
      mode === "unavailable" ? UnavailableProjectScript : original
    );
    const previous = view.entity(linked)!;
    const untouched = view.entity(peer)!;
    untouched.name = "Live state";
    const observer = view.component(watcher) as Probe;
    expect(observer.other).toBe(previous);

    ready = true;
    const doc = f.editor.beginEdit("save-note", f.signal);
    await doc.documents!.write("note.md", "ready");
    await f.commit(doc);
    const current = view.resolveComponent(identity);
    expect(current.constructor).toBe(recovered);
    expect(current).toMatchObject({ enabled: true, value: 97 });
    expect(current.entity).not.toBe(previous);
    expect(observer.other).toBe(current.entity);
    expect(view.entity(peer)).toBe(untouched);
    expect(untouched.name).toBe("Live state");
  }
);

it.each(["cancel", "partial projection", "shared class"])(
  "releases superseded modules across repeated failures (%s)",
  async (failure) => {
    const f = await scriptActivation();
    f.load.mockRestore();
    importNativeScriptsInNode();
    const path = "ActivationBehavior.ts";
    const urls: string[] = [];
    const probe = { Script, urls, abort: () => {} };
    vi.stubGlobal("__activationProbe", probe);
    const install = async (version: number, fail: boolean) => {
      const controller = new AbortController();
      const code = `
        const probe = globalThis.__activationProbe;
        probe.urls.push(import.meta.url);
        probe.abort();
        ${failure === "shared class" ? 'export { default } from "shared";' : `export default class Behavior extends probe.Script { version = ${version}; }`}
        export const revision = ${version};
      `;
      probe.abort = () => {
        if (fail && failure === "cancel") controller.abort(new Error("cancel"));
      };
      vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue({
        entries: { [path]: "entry" },
        files: {
          entry: {
            code,
            imports: Array.from(code.matchAll(/"shared"/g), (m) => ({
              start: m.index!,
              end: m.index! + m[0].length,
              path: "shared"
            }))
          },
          shared: {
            code: "export default class Shared extends globalThis.__activationProbe.Script { version = 0; }",
            imports: []
          }
        },
        dependencies: { [path]: [] }
      });
      const edit = f.editor.beginEdit("version" + version, f.signal);
      await edit.run(({ draft, edited }) => {
        draft.update(path, code);
        edited();
      });
      await edit.prepare(f.signal);
      await edit.commit();
      if (fail && failure !== "cancel") {
        const apply = f.editor.projection.apply.bind(f.editor.projection);
        vi.spyOn(f.editor.projection, "apply").mockImplementationOnce(async (...args) => {
          await apply(...args);
          throw new Error(failure);
        });
      }
      if (fail) await expect(edit.activate(controller.signal)).rejects.toThrow(failure);
      else await edit.activate(controller.signal);
    };
    await install(0, false);
    for (let i = 1; i <= 3; i++) {
      await install(i, true);
      const live = failure === "cancel" ? 0 : i;
      expect(f.current()).toMatchObject({ version: failure === "shared class" ? 0 : live });
      expect(f.revoke).not.toHaveBeenCalledWith(urls[live]);
      if (i > 1) expect(f.revoke).toHaveBeenCalledWith(urls[i - 1]);
    }
    await install(4, false);
    expect(urls).toHaveLength(5);
    for (const url of urls.slice(0, -1)) expect(f.revoke).toHaveBeenCalledWith(url);
  }
);

it.each(["cancel", "reject"])(
  "never evaluates an async dependency against an unregistered manifest (%s)",
  async (failure) => {
    const f = await scriptActivation();
    f.load.mockRestore();
    const script = "ActivationBehavior.ts";
    const controller = new AbortController();
    let resume!: () => void;
    const probe = {
      Script,
      resume: new Promise<void>((resolve) => {
        resume = resolve;
      }),
      evaluations: 0,
      pairs: [] as Promise<number[]>[],
      firstRead() {
        if (failure === "cancel") controller.abort(new Error("cancel"));
      }
    };
    vi.stubGlobal("__activationProbe", probe);
    importNativeScriptsInNode();
    const output = (code: string) => ({
      code,
      imports: Array.from(code.matchAll(/"(host|load|shared)"/g), (match) => ({
        start: match.index!,
        end: match.index! + match[0].length,
        path: match[1]!
      }))
    });
    vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue({
      entries: { [script]: "entry" },
      files: {
        host: output(`const host = globalThis[Symbol.for("galacean.runtime-script-hosts")].get(import.meta.url);
        export const {assetUrl} = host["@galacean/editor-assets"];`),
        shared: output("globalThis.__activationProbe.evaluations++;"),
        load: output(`import {assetUrl} from "host";
        import "shared";
        const probe = globalThis.__activationProbe;
        const read = async () => (await (await fetch(assetUrl("data.json"))).json()).v;
        const first = await read();
        export const values = probe.resume.then(async () => [first, await read()]);
        probe.pairs.push(values);
        probe.firstRead();`),
        entry: output(`import {values} from "load";
        export default class extends globalThis.__activationProbe.Script { values = values; }`)
      },
      dependencies: { [script]: ["data.json"] }
    });
    const edit = f.editor.beginEdit("module", f.signal);
    await edit.run(({ draft, edited }) => {
      draft.update(script, "export default class NewBehavior {}");
      edited();
    });
    await edit.prepare(f.signal);
    await edit.commit();
    if (failure === "reject") {
      f.register.mockImplementationOnce(() => {
        throw new Error("reject");
      });
    }
    await expect(edit.activate(controller.signal)).rejects.toThrow(failure);
    expect(Loader.getClass(script)).toBe(f.Behavior);
    resume();
    expect(probe.pairs).toHaveLength(failure === "cancel" ? 1 : 0);
    await edit.activate(f.signal);
    const component = f.current() as Script & { values: Promise<number[]> };
    expect(await component.values).toEqual([1, 1]);
    expect(probe.evaluations).toBe(1);
    expect(probe.pairs).toHaveLength(1);
  }
);

it.each(["unopened", "after rejection", "preloaded", "replace", "shared reader"])(
  "isolates first evaluation across registration failure and retry with a lazy import (%s)",
  async (mode) => {
    const f = await scriptActivation();
    f.load.mockRestore();
    importNativeScriptsInNode();

    const old = "ActivationBehavior.ts";
    const peer = "Peer.ts";
    const helper = "Helper.ts";
    const reader = "Reader.ts";
    const probe = { Script, loaded: 0, disabled: undefined as Promise<unknown> | undefined };
    vi.stubGlobal("__activationProbe", probe);
    const sources = {
      [reader]: `import {assetUrl} from "@galacean/editor-assets";
        export async function read() { return (await (await fetch(assetUrl("data.json"))).json()).v; }`,
      [old]: `import {read} from "./Reader";
        export default class Old extends globalThis.__activationProbe.Script {
          read() { return read(); }
          onDisable() { if (globalThis.__activationProbe?.replace) globalThis.__activationProbe.disabled = this.lazy(); }
          lazy(Symbol = "project") { return import("./Helper"); }
        }`,
      [helper]: `import {assetUrl} from "@galacean/editor-assets";
        ${mode === "shared reader" ? 'import {read} from "./Reader";' : ""}
        globalThis.__activationProbe.loaded++;
        export const value = ${mode === "shared reader" ? "await read()" : '(await (await fetch(assetUrl("data.json"))).json()).v'};
        export const token = {};`,
      [peer]: `import {token, value} from "./Helper";
        export default class Peer extends globalThis.__activationProbe.Script { token = token; value = value; }`
    };
    const build = (input: typeof sources) =>
      buildRuntimeScripts(
        {
          sources: input,
          dependencies: {
            [old]: [helper, reader],
            [peer]: [helper],
            [helper]: ["data.json", reader],
            [reader]: ["data.json"]
          },
          resolutions: {
            [old]: { "./Helper": helper, "./Reader": reader },
            [peer]: { "./Helper": helper },
            [helper]: { "./Reader": reader }
          }
        },
        { "@galacean/editor-assets": ["assetUrl"] },
        createRequire(import.meta.url)("esbuild-wasm").build
      );
    vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue(await build(sources));
    const seed = f.editor.beginEdit("old script", f.signal);
    await seed.run(({ draft, edited }) => {
      draft.update(old, sources[old]);
      draft.update("data.json", '{"v":0}');
      for (const path of [helper, peer, reader] as const)
        draft.create({ virtualPath: path, path, type: "script" }, sources[path]);
      edited();
    });
    await f.commit(seed);
    type Values = { token: object; value: number };
    const previous = f.current() as Script & { read(): Promise<number>; lazy(): Promise<Values> };
    expect(await previous.read()).toBe(0);
    expect(probe.loaded).toBe(0);
    const preloaded = mode === "preloaded" ? await previous.lazy() : undefined;
    if (mode === "replace") {
      sources[old] = "export default class Replacement extends globalThis.__activationProbe.Script {}";
      vi.mocked(RuntimeScriptWorker.prototype.compile).mockResolvedValue(await build(sources));
      Object.assign(probe, { replace: true });
    }
    const edit = f.editor.beginEdit("attach peer", f.signal);
    const id = await edit.run(({ draft, edited }) => {
      draft.update("data.json", '{"v":1}');
      const scene = new RuntimeSceneEdit(draft, scenePath);
      if (mode === "replace") draft.update(old, sources[old]);
      const root = scene.create({ name: "Peer" });
      edited();
      return scene.addComponent(root.id, { type: "Script", script: { $ref: peer } }).id;
    });
    await edit.prepare(f.signal);
    await edit.commit();
    let during: Promise<number> | undefined;
    f.register.mockImplementationOnce(() => {
      during = previous.read();
      throw new Error("registration rejected");
    });
    await expect(edit.activate(f.signal)).rejects.toThrow("registration rejected");
    expect(await during).toBe(0);
    expect(probe.loaded).toBe(preloaded ? 1 : 0);
    // A rejected registration executed no candidate code. The old component
    // still owns any first evaluation until a new manifest is accepted.
    const prior = mode === "after rejection" ? await previous.lazy() : preloaded;
    if (prior) expect(prior.value).toBe(0);
    await edit.activate(f.signal);
    const current = f.editor.projection.component(id) as Script & Values;
    if (mode === "replace") {
      expect(previous.destroyed).toBe(true);
      expect(f.current()).not.toBe(previous);
      expect(await probe.disabled).toMatchObject({ token: current.token, value: 1 });
      return;
    }
    expect(f.current()).toBe(previous);
    expect(await previous.read()).toBe(1);
    expect(current.value).toBe(prior ? 0 : 1);
    expect(current.token).toBe((await previous.lazy()).token);
    if (prior) expect(current.token).toBe(prior.token);
    expect(probe.loaded).toBe(1);
  }
);

it("reuses a script-visible Buffer across repeated cancellations, then releases it at disposal", async () => {
  const f = await scriptActivation();
  const file = { virtualPath: "data.bin", path: "data.bin", type: "Buffer" };
  await f.project.publishAsset(file, new Uint8Array([7, 8]));
  const urls: string[] = [];
  for (let i = 0; i < 3; i++) {
    const controller = new AbortController();
    f.load.mockImplementationOnce(async () => {
      const url = f.assetUrl(file.virtualPath);
      urls.push(url);
      expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toEqual(new Uint8Array([7, 8]));
      controller.abort(new Error("cancel"));
      return { default: f.Behavior };
    });
    await expect(f.edit.activate(controller.signal)).rejects.toThrow("cancel");
  }
  await f.edit.activate(f.signal);
  const installed = f.register.mock.calls.at(-1)![0].find((entry) => entry.virtualPath === file.virtualPath)!.path;
  expect(urls).toEqual([installed, installed, installed]);
  expect(f.revoke).not.toHaveBeenCalledWith(installed);
  f.project.dispose();
  expect(f.revoke).toHaveBeenCalledWith(installed);
});

it.each([0, 2])("rechecks cancelled script URLs when an owner writes version %i without a new edit", async (v) => {
  const f = await scriptActivation();
  const owner = f.project.ownRuntimeAsset({ virtualPath: "data.json", path: "data.json", type: "JSON" }, "project");
  cleanups.push(owner.dispose);
  let captured = "";
  const controller = new AbortController();
  f.load.mockImplementationOnce(async () => {
    captured = f.assetUrl();
    controller.abort(new Error("cancel"));
    return { default: f.Behavior };
  });
  await expect(f.edit.activate(controller.signal)).rejects.toThrow("cancel");
  const revision = f.project.publicationRevision;
  await owner.update(() => ({ content: JSON.stringify({ v }), value: undefined }));
  expect(f.project.publicationRevision).toBe(revision);
  await f.edit.activate(f.signal);
  expect(await f.read()).toEqual({ v });
  expect(f.revoke).toHaveBeenCalledWith(captured);
  expect(f.revoke).toHaveBeenCalledWith(f.original);
  expect(await (await fetch(f.assetUrl())).json()).toEqual({ v });
});

it("retains the previous URL if the resource manager rejects registration", async () => {
  const f = await scriptActivation();
  // Unpublished textures have no GPU restoration owner, even on repeated failures.
  await f.project.publishAsset(
    { virtualPath: "albedo.jpg", path: "albedo.jpg", type: "Texture" },
    new Uint8Array([255, 216, 255, 224])
  );
  f.register.mockImplementationOnce(() => {
    throw new Error("registration failed");
  });
  await expect(f.edit.activate(f.signal)).rejects.toThrow("registration failed");
  await f.checkRecovery();
});

it("releases partial resource manifests if creating a later URL fails", async () => {
  const create = URL.createObjectURL.bind(URL);
  const f = await scriptActivation();
  await f.project.publishAsset({ virtualPath: "other.json", path: "other.json", type: "JSON" }, "{}");
  vi.mocked(URL.createObjectURL)
    .mockImplementationOnce(create)
    .mockImplementationOnce(() => {
      throw new Error("URL creation failed");
    });
  await expect(f.edit.activate(f.signal)).rejects.toThrow("URL creation failed");
  expect(f.register).not.toHaveBeenCalled();
  await f.checkRecovery();
});

it("publishes unavailable classes and diagnostics inside a custom activation callback", async () => {
  const f = await scriptActivation();
  const path = "ActivationBehavior.ts";
  f.load.mockRejectedValueOnce(new Error("init error"));
  await f.project.activateRuntime(async () => {
    const errors = await installRuntimeProjectScripts(f.project, f.signal);
    expect(errors).toEqual([expect.stringContaining("init error")]);
    expect(Loader.getClass(path).prototype).toBeInstanceOf(UnavailableProjectScript);
    expect(f.project.runtimeDiagnostics()).toMatchObject([{ message: expect.stringContaining("init error") }]);
  }, f.signal);
  await f.project.activateRuntime(async () => {
    expect(await installRuntimeProjectScripts(f.project, f.signal)).toEqual([]);
    expect(Loader.getClass(path)).toBe(f.Behavior);
    expect(f.project.runtimeDiagnostics()).toEqual([]);
  }, f.signal);
});

it("still disables unavailable components for a failed script build", async () => {
  const f = await scriptActivation();
  vi.spyOn(RuntimeProjectScripts.prototype, "compile").mockRejectedValueOnce(
    new RuntimeScriptPreparationError("build", "script build failed")
  );
  await expect(f.edit.activate(f.signal)).rejects.toThrow("script build failed");
  expect(f.current()).toBeInstanceOf(UnavailableProjectScript);
  expect(f.current()?.enabled).toBe(false);
  expect(await f.read()).toEqual({ v: 1 });
});

it("includes scene changes produced by a preparation extension", async () => {
  const f = await setup();
  const stop = f.editor.editor.registerPreparation(async (edit) => {
    await edit.run(({ draft, edited }) => {
      new RuntimeSceneEdit(draft, scenePath).updateComponent(f.b, { value: 23 });
      edited();
    });
  });
  cleanups.push(stop);
  const tx = await f.edit("extension", (s) => s.updateComponent(f.a, { value: 11 }));
  const validate = vi.spyOn(f.projection, "validate");
  await tx.commit();
  await tx.activate(f.signal);
  expect(validate).not.toHaveBeenCalled();
  expect(f.component(f.a).value).toBe(11);
  expect(f.component(f.b).value).toBe(23);
});

it("uses full projection when a dependency changes after the scene plan was prepared", async () => {
  const f = await setup();
  const tx = f.editor.beginEdit("resource", f.signal);
  await tx.run(({ draft, edited }) => {
    draft.create({ virtualPath: "data.json", path: "data.json", type: "JSON" }, '{"value":1}');
    new RuntimeSceneEdit(draft, scenePath).updateComponent(f.a, { target: { $ref: "data.json" } });
    edited();
  });
  await tx.prepare(f.signal);
  await tx.commit();
  await tx.activate(f.signal);
  const next = await f.edit("next", (s) => s.updateComponent(f.b, { value: 4 }));
  await next.commit();
  await f.project.publishAsset({ virtualPath: "data.json", path: "data.json", type: "JSON" }, '{"value":2}');
  const validate = vi.spyOn(f.projection, "validate");
  await next.activate(f.signal);
  expect(validate).toHaveBeenCalled();
  expect(f.component(f.b).value).toBe(4);
});

it("recovers runtime-destroyed authored objects and rebinds their consumers", async () => {
  const f = await setup();
  const link = await f.edit("link", (s) => {
    s.update(f.root, { position: [2, 3, 4] });
    s.updateComponent(f.c, { target: { $component: f.a }, other: { $entity: f.root } });
  });
  await link.commit();
  await link.activate(f.signal);
  const old = f.projection.entity(f.root)!;
  const tx = await f.edit("change", (s) => s.updateComponent(f.c, { value: 5 }));
  await tx.commit();
  old.destroy();
  await tx.activate(f.signal);
  const restored = f.projection.entity(f.root)!;
  expect(restored).not.toBe(old);
  expect(restored.destroyed).toBe(false);
  expect(restored.name).toBe("Root");
  expect(restored.transform.position.x).toBe(2);
  expect(f.projection.entity(f.child)?.parent).toBe(restored);
  expect(f.component(f.c).target).toBe(f.component(f.a));
  expect(f.component(f.c).other).toBe(restored);
});

it("merges structured mutation IDs across batches and discards an aborted batch", async () => {
  const f = await setup();
  const tx = f.editor.beginEdit("journal", f.signal);
  await tx.run(({ draft, edited }) => {
    const scene = new RuntimeSceneEdit(draft, scenePath);
    const before = draft.read(scenePath);
    expect(() =>
      scene.batch(() => {
        scene.updateComponent(f.a, { value: 100 });
        scene.create({ name: "aborted" });
        throw Error("abort batch");
      })
    ).toThrow("abort batch");
    expect(draft.read(scenePath)).toBe(before);
    expect(draft.sceneChangeSets()).toEqual({});
    scene.batch(() => {
      scene.updateComponent(f.a, { value: 7 });
      scene.updateComponent(f.a, { value: 8 });
      scene.reparent(f.child, f.unrelated, false);
    });
    const changes = draft.sceneChangeSets()[scenePath];
    expect(changes.before).toBe(before);
    expect(changes.after).toBe(draft.read(scenePath));
    expect(new Set(changes.entities)).toEqual(new Set([f.child, f.root, f.unrelated]));
    expect(changes.components).toEqual([f.a]);
    expect(changes.roots).toBe(false);
    // Invalid writes must not poison a previously complete journal.
    expect(() => draft.update(scenePath, "invalid source")).toThrow();
    expect(draft.sceneChangeSets()[scenePath]).toEqual(changes);
    edited();
  });
  await tx.prepare(f.signal);
  const validate = vi.spyOn(f.projection, "validate");
  await tx.commit();
  await tx.activate(f.signal);
  expect(validate).not.toHaveBeenCalled();
  expect(f.component(f.a).value).toBe(8);
  expect(f.projection.entity(f.child)?.parent).toBe(f.projection.entity(f.unrelated));
});

it("merges all touched identities when undoing and redoing several transactions", async () => {
  const f = await setup();
  const first = await f.edit("first", (s) => {
    s.updateComponent(f.a, { value: 5 });
    s.updateComponent(f.c, { target: { $component: f.a } });
  });
  await first.commit();
  await first.activate(f.signal);
  const second = await f.edit("second", (s) => {
    s.updateComponent(f.b, { value: 7 });
    s.updateComponent(f.c, { target: { $component: f.b } });
  });
  await second.commit();
  await second.activate(f.signal);
  const validate = vi.spyOn(f.projection, "validate");
  for (const [direction, transactionIds] of [
    ["undo", ["second", "first"]],
    ["redo", ["first", "second"]]
  ] as const) {
    const tx = f.editor.beginEdit(direction, f.signal);
    await tx.moveHistory({ direction, transactionIds });
    await tx.prepare(f.signal);
    validate.mockClear();
    await tx.commit();
    await tx.activate(f.signal);
    expect(validate).not.toHaveBeenCalled();
    expect(f.component(f.a).value).toBe(direction === "undo" ? 1 : 5);
    expect(f.component(f.b).value).toBe(direction === "undo" ? 1 : 7);
    expect(f.component(f.c).target).toBe(direction === "undo" ? null : f.component(f.b));
  }
});

it("keeps explicit undo journals and rejects hints against a different source version", async () => {
  const f = await setup();
  const change = await f.edit("explicit", (s) => s.updateComponent(f.a, { value: 9 }));
  await change.commit();
  await change.activate(f.signal);
  const patch = change.captureUndo();
  expect(patch.find((entry) => "path" in entry && entry.path === scenePath)).toMatchObject({
    sceneChanges: { components: [f.a] }
  });
  const restore = f.editor.beginEdit("restore", f.signal);
  await restore.restoreUndo(patch);
  await restore.prepare(f.signal);
  const validate = vi.spyOn(f.projection, "validate");
  await restore.commit();
  await restore.activate(f.signal);
  expect(validate).not.toHaveBeenCalled();
  expect(f.component(f.a).value).toBe(1);
  const later = await f.edit("later", (s) => s.updateComponent(f.b, { value: 8 }));
  await later.commit();
  await later.activate(f.signal);
  const stale = f.editor.beginEdit("stale-restore", f.signal);
  await stale.restoreUndo(patch);
  await stale.prepare(f.signal);
  validate.mockClear();
  await stale.commit();
  await stale.activate(f.signal);
  expect(validate).toHaveBeenCalledOnce();
  expect(f.component(f.b).value).toBe(1);
});

it("does not regain an incremental journal after a raw scene replacement", async () => {
  const f = await setup();
  const tx = f.editor.beginEdit("mixed", f.signal);
  await tx.run(({ draft, edited }) => {
    const scene = new RuntimeSceneEdit(draft, scenePath);
    scene.updateComponent(f.a, { value: 2 });
    const source = JSON.parse(draft.read(scenePath) as string);
    source.components.find((record: { id: string }) => record.id === f.b).props = { value: 6 };
    draft.update(scenePath, JSON.stringify(source));
    scene.updateComponent(f.c, { value: 3 });
    expect(draft.sceneChangeSets()).toEqual({});
    edited();
  });
  await tx.prepare(f.signal);
  const validate = vi.spyOn(f.projection, "validate");
  await tx.commit();
  await tx.activate(f.signal);
  expect(validate).toHaveBeenCalledOnce();
  expect([f.component(f.a).value, f.component(f.b).value, f.component(f.c).value]).toEqual([2, 6, 3]);
});

it("recovers a failed projection through the real Water host without querying partial identities", async () => {
  const f = await setup();
  let depth = 0;
  const begin = vi.fn(() => {
    depth++;
  });
  const end = vi.fn(() => {
    expect(depth).toBe(1);
    depth--;
  });
  const system = {
    bodies: [],
    runtimeState: { effectiveEnabled: false },
    observeRuntimeState: () => () => {},
    beginInputUpdate: begin,
    endInputUpdate: end,
    flushAuthoring: async () => {}
  } as unknown as WaterSystem;
  const host = new NativeWaterHost(f.project, f.editor.editor, system, {
    consumeHostInputs: async () => {
      f.projection.queryComponents();
    }
  });
  cleanups.push(() => host.dispose());
  const failing = await f.edit("host-failure", (s) => s.updateComponent(f.a, { fail: true }));
  await failing.commit();
  await expect(failing.activate(f.signal)).rejects.toThrow("probe failure");
  expect(f.projection.requiresRecovery).toBe(true);
  expect(() => f.projection.queryComponents()).toThrow("recovery");
  expect(depth).toBe(0);
  const recovery = f.editor.beginEdit("host-recovery", f.signal);
  await recovery.moveHistory({ direction: "undo", transactionIds: ["host-failure"] });
  await recovery.prepare(f.signal);
  await recovery.commit();
  await recovery.activate(f.signal);
  expect(f.projection.requiresRecovery).toBe(false);
  expect(f.component(f.a).value).toBe(1);
  expect(begin).toHaveBeenCalledTimes(2);
  expect(end).toHaveBeenCalledTimes(2);
  expect(depth).toBe(0);
  const edit = await f.edit("before-failure", (s) => s.updateComponent(f.a, { value: 6 }));
  await edit.commit();
  vi.spyOn(f.projection, "queryComponents").mockImplementationOnce(() => {
    throw Error("identity read failed");
  });
  await expect(edit.activate(f.signal)).rejects.toThrow("identity read failed");
  expect(end).toHaveBeenCalledTimes(2);
  await edit.activate(f.signal);
  expect(end).toHaveBeenCalledTimes(3);
  expect(f.component(f.a).value).toBe(6);
});

it("restores earlier partial writes and reference consumers after a later setter fails", async () => {
  const f = await setup();
  const references = await f.edit("reference", (s) => s.updateComponent(f.c, { target: { $component: f.a } }));
  await references.commit();
  await references.activate(f.signal);
  const oldA = f.component(f.a);
  const oldC = f.component(f.c);
  const failing = await f.edit("partial", (s) => {
    s.updateComponent(f.a, { value: 8 });
    s.updateComponent(f.b, { fail: true });
  });
  await failing.commit();
  await expect(failing.activate(f.signal)).rejects.toThrow("probe failure");
  expect(oldA.value).toBe(8);
  const undo = f.editor.beginEdit("partial-recovery", f.signal);
  await undo.moveHistory({ direction: "undo", transactionIds: ["partial"] });
  await undo.prepare(f.signal);
  await undo.commit();
  await undo.activate(f.signal);
  expect(f.component(f.a).value).toBe(1);
  expect(oldA.destroyed).toBe(true);
  expect(f.component(f.c)).toBe(oldC);
  expect(oldC.target).toBe(f.component(f.a));
  expect(f.projection.requiresRecovery).toBe(false);
});

it("reapplies only attempted Scene settings after partial settings activation fails", async () => {
  const f = await setup();
  const before = f.component(f.c);
  const tx = f.editor.beginEdit("settings-failure", f.signal);
  await tx.run(({ draft, edited }) => {
    const source = JSON.parse(draft.read(scenePath) as string);
    source.scene.background.color.r = 1;
    draft.update(scenePath, JSON.stringify(source));
    edited();
  });
  await tx.prepare(f.signal);
  await tx.commit();
  vi.mocked(applyRuntimeSceneSettings).mockRejectedValueOnce(Error("settings failure"));
  await expect(tx.activate(f.signal)).rejects.toThrow("settings failure");
  const undo = f.editor.beginEdit("settings-recovery", f.signal);
  await undo.moveHistory({ direction: "undo", transactionIds: ["settings-failure"] });
  await undo.prepare(f.signal);
  await undo.commit();
  vi.mocked(applyRuntimeSceneSettings).mockClear();
  await undo.activate(f.signal);
  expect([...vi.mocked(applyRuntimeSceneSettings).mock.calls[0][2]]).toEqual(["background"]);
  expect(f.component(f.c)).toBe(before);
  expect(f.projection.requiresRecovery).toBe(false);
});

it("preserves authored setter order and reference identity through incremental edit, undo and redo", async () => {
  class Reader extends Probe {
    seen = 0;
    get capture() {
      return 0;
    }
    set capture(_value: number) {
      this.seen = this.target!.value;
    }
  }
  Loader.registerClass("IncrementalReader", Reader);
  const f = await setup();
  let readerId = "";
  const link = await f.edit("link-reader", (s) => {
    s.updateComponent(f.a, { value: 1 });
    readerId = s.addComponent(f.unrelated, {
      type: "IncrementalReader",
      props: { target: { $component: f.a }, capture: 1 }
    }).id;
  });
  await link.commit();
  await link.activate(f.signal);
  const edit = f.editor.beginEdit("reverse-order", f.signal);
  await f.invoke(edit, "component.update", { scene: scenePath, id: readerId, props: { capture: 9 } });
  await f.invoke(edit, "component.update", { scene: scenePath, id: f.a, props: { value: 9 } });
  const target = f.component(f.a);
  const reader = f.component(readerId) as Reader;
  for (const [name, tx, value] of [
    ["edit", edit, 9],
    ["undo", f.editor.beginEdit("reader-undo", f.signal), 1],
    ["redo", f.editor.beginEdit("reader-redo", f.signal), 9]
  ] as const) {
    if (name !== "edit") await f.invoke(tx, "history." + name, { transactionIds: ["reverse-order"] });
    await tx.prepare(f.signal);
    const validation = vi.spyOn(f.projection, "validate");
    await tx.commit();
    await tx.activate(f.signal);
    expect(validation).not.toHaveBeenCalled();
    validation.mockRestore();
    expect(f.component(readerId)).toBe(reader);
    expect(reader.target).toBe(target);
    expect(reader.seen).toBe(value);
  }
});

it.each(["disable", "enable"] as const)(
  "restores the whole subtree around a Script on%s failure and preserves truthful history",
  async (hook) => {
    let shouldThrow = false;
    const lifecycle: string[] = [];
    class FaultScript extends Script {
      override onEnable() {
        lifecycle.push("enable");
        if (shouldThrow && hook === "enable") throw Error("onEnable failed");
      }
      override onDisable() {
        lifecycle.push("disable");
        if (shouldThrow && hook === "disable") throw Error("onDisable failed");
      }
    }
    Loader.registerClass("IncrementalFaultScript", FaultScript);
    const f = await setup();
    Object.assign(f.scene._componentsManager, { addOnStartScript() {}, removeOnStartScript() {} });
    const seed = await f.edit("fault-script", (s) => void s.addComponent(f.child, { type: "IncrementalFaultScript" }));
    await seed.commit();
    await seed.activate(f.signal);
    const before = f.project.projectPackage.contents[scenePath];
    const owner = f.projection.entity(f.root)!;
    const child = f.projection.entity(f.child)!;
    const edit = f.editor.beginEdit("add-with-life-failure", f.signal);
    await f.invoke(edit, "component.add", { scene: scenePath, entityId: f.root, type: "IncrementalProbe" });
    await edit.prepare(f.signal);
    await edit.commit();
    shouldThrow = true;
    lifecycle.length = 0;
    events.length = 0;
    await expect(edit.activate(f.signal)).rejects.toThrow(hook === "disable" ? "onDisable failed" : "onEnable failed");
    expect(events).toEqual(expect.arrayContaining(["disable:Root", "enable:Root"]));
    expect(lifecycle).toEqual(["disable", "enable"]);
    expect(owner.isActiveInHierarchy).toBe(true);
    expect(child.isActiveInHierarchy).toBe(true);
    expect(f.project.history.read("add-with-life-failure").runtime).toBe("failed");
    expect(() => f.projection.queryComponents()).toThrow("recovery");

    const undo = f.editor.beginEdit("undo-life-failure", f.signal);
    await f.invoke(undo, "history.undo", { transactionIds: ["add-with-life-failure"] });
    await undo.prepare(f.signal);
    await undo.commit();
    await expect(undo.activate(f.signal)).rejects.toThrow(hook === "disable" ? "onDisable failed" : "onEnable failed");
    expect(f.project.projectPackage.contents[scenePath]).toBe(before);
    expect(f.project.history.read("add-with-life-failure").runtime).toBe("failed");
    expect(f.projection.requiresRecovery).toBe(true);

    shouldThrow = false;
    await undo.activate(f.signal);
    expect(f.project.history.read("add-with-life-failure").runtime).toBe("applied");
    expect(f.projection.requiresRecovery).toBe(false);
    expect(f.projection.entity(f.root)).toBe(owner);
    expect(f.projection.entity(f.child)).toBe(child);
    expect(owner.isActive).toBe(true);
    expect(owner.isActiveInHierarchy).toBe(true);
    expect(child.isActiveInHierarchy).toBe(true);
    expect(owner.getComponents(Probe, [])).toEqual([f.component(f.a)]);
    expect(() => f.projection.queryComponents()).not.toThrow();
  }
);

it("checks a sparse edit without reading unrelated live bindings", async () => {
  const f = await setup();
  const unrelated = f.projection.entity(f.unrelated)!;
  const edit = await f.edit("incremental-guard", (s) => {
    s.addComponent(f.root, { type: "IncrementalProbe" });
  });
  await edit.commit();
  const parent = vi.spyOn(unrelated, "parent", "get");
  const owner = vi.spyOn(f.component(f.c), "entity", "get");
  const validate = vi.spyOn(f.projection, "validate");
  await edit.activate(f.signal);
  expect(parent).not.toHaveBeenCalled();
  expect(owner).not.toHaveBeenCalled();
  expect(validate).not.toHaveBeenCalled();
});

it("notices deferred destruction of an unrelated binding before a prepared edit", async () => {
  const f = await setup();
  const stale = f.component(f.c);
  const edit = await f.edit("after-pending-destroy", (s) => s.updateComponent(f.a, { value: 10 }));
  await edit.commit();
  const engine = f.scene.engine;
  engine._pendingDestroyObjects = [];
  engine._frameInProcess = true;
  try {
    stale.destroy();
    expect(stale.pendingDestroy).toBe(true);
  } finally {
    engine._frameInProcess = false;
  }
  const validate = vi.spyOn(f.projection, "validate");
  await edit.activate(f.signal);
  expect(validate).toHaveBeenCalledOnce();
  expect(stale.destroyed).toBe(true);
  expect(f.component(f.c)).not.toBe(stale);
  expect(f.component(f.a).value).toBe(10);
});

it("rejects a new binding drift during activation and repairs it on retry", async () => {
  const f = await setup();
  const child = f.projection.entity(f.child)!;
  const unrelated = f.projection.entity(f.unrelated)!;
  const edit = await f.edit("during-apply", (s) => s.updateComponent(f.c, { value: 6 }));
  await edit.commit();
  vi.mocked(applyRuntimeSceneSettings).mockImplementationOnce(async () => unrelated.addChild(child));
  await expect(edit.activate(f.signal)).rejects.toThrow("Scene bindings changed during activation");
  expect(f.projection.requiresRecovery).toBe(true);
  await edit.activate(f.signal);
  expect(child.parent).toBe(f.projection.entity(f.root));
  expect(f.component(f.c).value).toBe(6);
  expect(f.projection.requiresRecovery).toBe(false);
});

it("rebinds stable references in components added to a replaced linked prefab", async () => {
  const prefabPath = "linked.prefab";
  const format = {
    validate(text: string) {
      JSON.parse(text);
    },
    references(): string[] {
      return [];
    }
  };
  const f = await historyFixture(new Map([["Prefab", format]]));
  cleanups.push(f.dispose);
  vi.spyOn(f.scene.engine.resourceManager, "getResourceByRef").mockImplementation(() =>
    AssetPromise.resolve({
      instantiateSceneRoot: () => new Entity(f.scene.engine, "Linked")
    } as unknown as PrefabResource)
  );
  let first = "",
    second = "",
    linked = "";
  const seed = f.editor.beginEdit("seed", f.signal);
  await seed.run(({ draft, edited }) => {
    draft.create(
      { virtualPath: prefabPath, path: prefabPath, type: "Prefab" },
      JSON.stringify({
        asset: { version: "2.0" },
        root: "root",
        entities: [{ id: "root" }],
        components: []
      })
    );
    const edit = new RuntimeSceneEdit(draft, scenePath);
    const host = edit.create({ name: "Host" }).id;
    first = edit.addComponent(host, { type: "IncrementalProbe", props: { value: 2 } }).id;
    second = edit.addComponent(host, { type: "IncrementalProbe", props: { value: 3 } }).id;
    linked = edit.create({ name: "Linked", prefab: prefabPath }).id;
    edit.addComponent(linked, { type: "IncrementalProbe", props: { target: { $component: first } } });
    edited();
  });
  await f.commit(seed);
  const projection = f.editor.projection;
  const reference = () => projection.entity(linked)!.getComponent(Probe)!.target;
  expect(reference()).toBe(projection.component(first));

  const replace = f.editor.beginEdit("replace-first", f.signal);
  await replace.run(({ draft, edited }) => {
    new RuntimeSceneEdit(draft, scenePath).reconcileComponent(first, {}, ["value"]);
    edited();
  });
  await f.commit(replace);
  expect(projection.component(first)!.entity.getComponents(Probe, [])).toEqual([
    projection.component(second),
    projection.component(first)
  ]);
  expect(reference()).toBe(projection.component(first));
});

it("rejects a raw Scene edit that would resolve a building definition to a runtime component", async () => {
  const { BuildingGroupComponent } = await import(
    "../../building/src/building/parts/architecture/BuildingGroupComponent"
  );
  Loader.registerClass("BuildingGroupComponent", BuildingGroupComponent);
  const f = await setup();
  const definition = { id: "house", seed: 17, shared: {} };
  let buildingId = "";
  const valid = await f.edit("add-building", (scene) => {
    buildingId = scene.addComponent(f.root, { type: "BuildingGroupComponent", props: { definition } }).id;
  });
  await valid.commit();
  await valid.activate(f.signal);

  const source = f.project.projectPackage.contents[scenePath] as string;
  const draft = JSON.parse(source) as GalaceanSceneFile;
  const building = draft.components.find(({ id }) => id === buildingId)!;
  const bad = f.editor.beginEdit("raw-building-update", f.signal);
  building.props!.definition = { ...definition, shared: { nested: { $component: f.a } } };
  await f.invoke(bad, "asset.update", { path: scenePath, content: JSON.stringify(draft) });
  await expect(bad.prepare(f.signal)).rejects.toThrow(/cannot contain source reference "\$component"/);
  bad.discard();
  expect(f.project.projectPackage.contents[scenePath]).toBe(source);
  expect(f.projection.requiresRecovery).toBe(false);
});

it("validates inherited building definitions changed through a raw linked Prefab edit", async () => {
  const { BuildingGroupComponent } = await import(
    "../../building/src/building/parts/architecture/BuildingGroupComponent"
  );
  Loader.registerClass("BuildingGroupComponent", BuildingGroupComponent);
  const f = await setup();
  const path = "building.prefab";
  const definition = { id: "house", seed: 17, shared: {} };
  const source: GalaceanPrefabFile = {
    asset: { version: "2.0" },
    root: "root",
    entities: [{ id: "root", components: ["building"] }],
    components: [{ id: "building", type: "BuildingGroupComponent", props: { definition } }]
  };
  vi.spyOn(f.scene.engine.resourceManager, "getResourceByRef").mockImplementation(() =>
    AssetPromise.resolve({
      instantiateSceneRoot: () => {
        const entity = new Entity(f.scene.engine, "Building");
        entity.addComponent(BuildingGroupComponent).definition = definition;
        return entity;
      }
    } as unknown as PrefabResource)
  );
  const valid = f.editor.beginEdit("attach-building", f.signal);
  const content = JSON.stringify(source);
  await valid.run(({ draft, edited }) => {
    draft.create({ virtualPath: path, path, type: "Prefab" }, content);
    new RuntimeSceneEdit(draft, scenePath).create({ name: "Building", prefab: path });
    edited();
  });
  await f.commit(valid);

  const bad = f.editor.beginEdit("raw-prefab-update", f.signal);
  source.components[0].props!.definition = { ...definition, shared: { nested: { $number: "Infinity" } } };
  await f.invoke(bad, "asset.update", { path, content: JSON.stringify(source) });
  await expect(bad.prepare(f.signal)).rejects.toThrow(/cannot contain source reference "\$number"/);
  bad.discard();
  expect(f.project.projectPackage.contents[path]).toBe(content);
  expect(f.projection.requiresRecovery).toBe(false);
});

it("keeps incremental projection fast-path when untouched Prefab instances exist and sidecar assets change, and recovers atomically on apply failure", async () => {
  const prefabFormat = {
    validate(text: string) {
      JSON.parse(text);
    },
    references(): string[] {
      return [];
    }
  };
  const sidecarFormat = {
    validate(text: string) {
      JSON.parse(text);
    },
    references(): string[] {
      return [];
    }
  };
  const f = await historyFixture(
    new Map([
      ["Prefab", prefabFormat],
      ["SeedWorldEditor", sidecarFormat]
    ])
  );
  cleanups.push(f.dispose);
  vi.spyOn(f.scene.engine.resourceManager, "getResourceByRef").mockImplementation((() =>
    Promise.resolve({
      instantiateSceneRoot: () => new Entity(f.scene.engine, "Cabin")
    })) as any);

  let ordinary = "";
  let probeId = "";
  let cabinInstance = "";
  const seed = f.editor.beginEdit("seed-with-prefab", f.signal);
  await seed.run(({ draft, edited }) => {
    draft.create(
      { virtualPath: "cabin.prefab", path: "cabin.prefab", type: "Prefab" },
      JSON.stringify({
        asset: { version: "2.0" },
        root: "cabin-root",
        entities: [{ id: "cabin-root", components: [] }],
        components: []
      })
    );
    const edit = new RuntimeSceneEdit(draft, scenePath);
    ordinary = edit.create({ name: "Ordinary" }).id;
    probeId = edit.addComponent(ordinary, { type: "IncrementalProbe", props: { value: 3 } }).id;
    cabinInstance = edit.create({ name: "CabinInstance", prefab: "cabin.prefab" }).id;
    edited();
  });
  await f.commit(seed);
  const liveCabinBefore = f.editor.projection.entity(cabinInstance)!;

  // Simultaneous non-instance Scene update + sidecar World/Editor.json creation must stay incremental!
  const tx = f.editor.beginEdit("ordinary-plus-sidecar", f.signal);
  await tx.run(({ draft, edited }) => {
    draft.create(
      { virtualPath: "World/Editor.json", path: "World/Editor.json", type: "SeedWorldEditor" },
      JSON.stringify({ format: "seed-world-editor", version: 2, revision: 1 })
    );
    new RuntimeSceneEdit(draft, scenePath).updateComponent(probeId, { value: 42 });
    edited();
  });
  await tx.prepare(f.signal);
  const validate = vi.spyOn(f.editor.projection, "validate");
  await tx.commit();
  await tx.activate(f.signal);
  expect(validate).not.toHaveBeenCalled();
  expect((f.editor.projection.component(probeId) as Probe).value).toBe(42);
  expect(f.editor.projection.entity(cabinInstance)).toBe(liveCabinBefore);

  // If incremental apply throws on an ordinary component with a Prefab instance present, recovery restores clean state.
  const failing = f.editor.beginEdit("fail-with-prefab", f.signal);
  await failing.run(({ draft, edited }) => {
    new RuntimeSceneEdit(draft, scenePath).updateComponent(probeId, { fail: true });
    edited();
  });
  await failing.prepare(f.signal);
  await failing.commit();
  await expect(failing.activate(f.signal)).rejects.toThrow("probe failure");
  expect(f.editor.projection.requiresRecovery).toBe(true);

  const undo = f.editor.beginEdit("recover-with-prefab", f.signal);
  await undo.moveHistory({ direction: "undo", transactionIds: ["fail-with-prefab"] });
  await f.commit(undo);
  expect(f.editor.projection.requiresRecovery).toBe(false);
  expect((f.editor.projection.component(probeId) as Probe).value).toBe(42);
  expect(f.editor.projection.entity(cabinInstance)).not.toBeUndefined();
});

it("reuses cached Scene validation across prepare and apply on full-projection Prefab edits without re-parsing Main.scene", async () => {
  const prefabFormat = {
    validate(text: string) {
      JSON.parse(text);
    },
    references(): string[] {
      return [];
    }
  };
  const f = await historyFixture(new Map([["Prefab", prefabFormat]]));
  cleanups.push(f.dispose);
  vi.spyOn(f.scene.engine.resourceManager, "getResourceByRef").mockImplementation((() =>
    Promise.resolve({
      instantiateSceneRoot: () => new Entity(f.scene.engine, "Tower")
    })) as any);

  const tx = f.editor.beginEdit("create-prefab-instance", f.signal);
  await tx.run(({ draft, edited }) => {
    draft.create(
      { virtualPath: "tower.prefab", path: "tower.prefab", type: "Prefab" },
      JSON.stringify({
        asset: { version: "2.0" },
        root: "tower-root",
        entities: [{ id: "tower-root", components: [] }],
        components: []
      })
    );
    new RuntimeSceneEdit(draft, scenePath).create({ name: "TowerInstance", prefab: "tower.prefab" });
    edited();
  });
  await tx.prepare(f.signal);
  await tx.commit();
  expect(tx.captureUndo().length).toBeGreaterThan(0);
  const targetSceneString = f.project.projectPackage.contents[scenePath] as string;
  const originalJsonParse = JSON.parse;
  const mainSceneParseStacks: string[] = [];
  const parseSpy = vi.spyOn(JSON, "parse").mockImplementation(((text: string, reviver?: any) => {
    if (text === targetSceneString) mainSceneParseStacks.push(new Error("parse").stack ?? "");
    return originalJsonParse(text, reviver);
  }) as typeof JSON.parse);
  try {
    const validate = vi.spyOn(f.editor.projection, "validate");
    await tx.activate(f.signal);
    expect(validate).toHaveBeenCalledOnce();
    expect(mainSceneParseStacks).toEqual([]);
  } finally {
    parseSpy.mockRestore();
  }
});

it("skips NativeWaterHost preparation in O(1) on non-water edits even when Scene contains Prefab instances", async () => {
  const prefabFormat = {
    validate(text: string) {
      JSON.parse(text);
    },
    references(): string[] {
      return [];
    }
  };
  const f = await historyFixture(new Map([["Prefab", prefabFormat]]));
  cleanups.push(f.dispose);
  vi.spyOn(f.scene.engine.resourceManager, "getResourceByRef").mockImplementation((() =>
    Promise.resolve({
      instantiateSceneRoot: () => new Entity(f.scene.engine, "Cabin")
    })) as any);

  const system = {
    bodies: [],
    runtimeState: { effectiveEnabled: false },
    observeRuntimeState: () => () => {},
    beginInputUpdate: () => {},
    endInputUpdate: () => {},
    flushAuthoring: async () => {}
  } as unknown as WaterSystem;
  const host = new NativeWaterHost(f.project, f.editor.editor, system);
  cleanups.push(() => host.dispose());

  let node = "";
  const seed = f.editor.beginEdit("seed-cabin", f.signal);
  await seed.run(({ draft, edited }) => {
    draft.create(
      { virtualPath: "cabin.prefab", path: "cabin.prefab", type: "Prefab" },
      JSON.stringify({
        asset: { version: "2.0" },
        root: "cabin-root",
        entities: [{ id: "cabin-root", components: [] }],
        components: []
      })
    );
    const edit = new RuntimeSceneEdit(draft, scenePath);
    node = edit.create({ name: "Node" }).id;
    edit.create({ name: "Cabin", prefab: "cabin.prefab" });
    edited();
  });
  await f.commit(seed);

  const querySpy = vi.spyOn(RuntimeSceneEdit.prototype, "queryComponents");
  const unrelatedEdit = f.editor.beginEdit("move-node", f.signal);
  await unrelatedEdit.run(({ draft, edited }) => {
    new RuntimeSceneEdit(draft, scenePath).update(node, { position: [10, 0, -5] });
    edited();
  });
  querySpy.mockClear();
  await f.commit(unrelatedEdit);
  // NativeWaterHost's preparation calls scene.queryComponents({ type: "WaterBodyComponent" });
  // because dependencies filter it out in O(1), queryComponents is never called for WaterBodyComponent!
  expect(
    querySpy.mock.calls.filter(([filter]) => (filter as { type?: string } | undefined)?.type === "WaterBodyComponent")
  ).toHaveLength(0);
});
