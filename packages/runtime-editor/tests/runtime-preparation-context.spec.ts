import { afterEach, expect, it, vi } from "vitest";
vi.hoisted(() => {
  (globalThis as any).window ??= {};
});
vi.mock("../src/runtime-editor/scene/runtime-scene-settings", () => ({
  applyRuntimeSceneSettings: vi.fn(async () => {})
}));
import { Component, Loader } from "@galacean/engine";
import { RuntimeProjectEdit } from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import {
  RUNTIME_PROJECT_SAVE_VERSION,
  type RuntimeProjectPackage
} from "@galacean/engine-project/runtime-editor/project/runtime-project";
import { nativeAssetFormats } from "../src/project/runtime-native-formats";
import { RuntimeSceneEdit } from "../src/runtime-editor/scene/runtime-scene-edit";
import {
  RuntimePreparationViews,
  type RuntimePreparationContext,
  type RuntimePreparationDependencies
} from "../src/runtime-editor/runtime-preparation-context";
import { historyFixture } from "./runtime-history-fixture";

const dependency: RuntimePreparationDependencies = {
  scene: { componentTypes: ["ContextAlpha"], hierarchy: true },
  assets: "referenced",
  namespace: true,
  documents: "all",
  ignoreAssetDescriptions: true
};
function fixture() {
  const pack: RuntimeProjectPackage = {
    version: RUNTIME_PROJECT_SAVE_VERSION,
    project: {
      scene: "main.scene",
      files: [
        { virtualPath: "main.scene", path: "main.scene", type: "Scene", dependencies: ["a.json"] },
        { virtualPath: "a.json", path: "a.json", type: "JSON", dependencies: ["b.json"] },
        { virtualPath: "b.json", path: "b.json", type: "JSON", dependencies: [] },
        { virtualPath: "other.json", path: "other.json", type: "JSON", dependencies: [] }
      ]
    },
    contents: {
      "main.scene": JSON.stringify({
        asset: { version: "2.0" },
        scene: { rootEntities: ["root", "other"], background: { mode: 0, color: { r: 0, g: 0, b: 0, a: 1 } } },
        entities: [
          { id: "root", children: ["child"], components: [] },
          { id: "child", components: ["a"] },
          { id: "other", children: [], components: ["b"] }
        ],
        components: [
          { id: "a", type: "ContextAlpha", props: { value: 1, payload: { $ref: "a.json" } } },
          { id: "b", type: "ContextBeta", props: { value: 1 } }
        ]
      }),
      "a.json": '{"value":{"$ref":"b.json"}}',
      "b.json": "{}",
      "other.json": "{}"
    },
    documents: { "policy.json": "{}" }
  };
  const draft = new RuntimeProjectEdit(
    pack,
    nativeAssetFormats(() => ({}))
  );
  const views = new RuntimePreparationViews(pack);
  const scene = new RuntimeSceneEdit(draft, "main.scene");
  return { pack, draft, views, scene, context: () => views.current(draft) };
}

it("shares immutable Scene views, exposes guarded journals, and ignores an unrelated component", () => {
  const f = fixture();
  f.scene.addComponent("child", { type: "ContextBeta", props: { value: 3 } });
  const context = f.context();
  expect(context.affected(dependency)).toBe(false);
  expect(f.context()).toBe(context);
  expect(context.changes.scenes["main.scene"].components).toHaveLength(1);
  expect(() => ((context.after.scene().component("a")!.props as any).value = 9)).toThrow();
  expect(() => (context.after.project.files as any).pop()).toThrow();
  expect(() => (context.changes.assets as any).push("bad")).toThrow();
  f.draft.writeDocument("policy.json", '{"changed":true}');
  const next = f.context();
  expect(next).not.toBe(context);
  expect(next.after.scene()).toBe(context.after.scene());
  expect(next.affected(dependency)).toBe(true);
  expect(context.after.documents["policy.json"]).toBe("{}");
});

it.each(["root", "other"])("filters net root-order changes when moving %s out and back", (id) => {
  const f = fixture();
  f.scene.reparent(id, id === "root" ? "other" : "root", false);
  f.scene.reparent(id, null, false);
  const context = f.context();
  const reordered = id === "root";
  expect(context.after.scene().source.entities).toEqual(context.before.scene().source.entities);
  expect(context.after.scene().source.scene.rootEntities).toEqual(reordered ? ["other", "root"] : ["root", "other"]);
  expect(context.affected(dependency)).toBe(reordered);
  expect(context.affected({ scene: { componentTypes: ["ContextAlpha"] } })).toBe(false);
});

it.each(["component", "remove", "ancestor", "reparent"])(
  "invalidates %s dependencies using both versions",
  (operation) => {
    const f = fixture();
    if (operation === "component") f.scene.updateComponent("a", { value: 2 });
    if (operation === "remove") f.scene.removeComponent("a");
    if (operation === "ancestor") f.scene.update("root", { position: [2, 0, 0] });
    if (operation === "reparent") f.scene.reparent("child", "other", false);
    expect(f.context().affected(dependency)).toBe(true);
  }
);

it("matches type prefixes without embedding domain types and ignores unrelated entity transforms", () => {
  const f = fixture();
  f.scene.update("other", { position: [1, 0, 0] });
  expect(f.context().affected(dependency)).toBe(false);
  f.scene.updateComponent("a", { value: 2 });
  expect(f.context().affected({ scene: { componentTypes: [], componentTypePrefixes: ["Context"] } })).toBe(true);
});

it("tracks transitive asset inputs, namespace changes and unknown dependency edges conservatively", () => {
  const f = fixture();
  f.draft.update("other.json", '{"value":1}');
  expect(f.context().affected(dependency)).toBe(false);
  f.draft.update("b.json", '{"value":1}');
  expect(f.context().affected(dependency)).toBe(true);
  const g = fixture();
  g.draft.create({ virtualPath: "new.json", path: "new.json", type: "JSON" }, "{}");
  expect(g.context().affected(dependency)).toBe(true);
  const h = fixture();
  const patch = { ...h.pack.project.files[1], dependencies: undefined };
  h.draft.restore([{ path: "a.json", file: patch, content: h.pack.contents["a.json"] }]);
  h.draft.update("other.json", '{"value":2}');
  expect(h.context().affected(dependency)).toBe(true);
});

it("falls back for untracked writes and instance topology", () => {
  const f = fixture();
  const source = JSON.parse(f.draft.read("main.scene") as string);
  source.entities[2].name = "Raw";
  f.draft.update("main.scene", JSON.stringify(source));
  expect(f.context().affected(dependency)).toBe(true);
  const g = fixture();
  const prefab = JSON.parse(g.draft.read("main.scene") as string);
  prefab.entities[2].instance = { asset: { $ref: "prefab" } };
  g.draft.update("main.scene", JSON.stringify(prefab));
  expect(g.context().affected(dependency)).toBe(true);
});

it("refreshes views after bundle creation, document removal and lazy hydration; binary reads are detached", () => {
  const f = fixture();
  f.draft.createBundle(
    [
      {
        file: { virtualPath: "binary", path: "binary", type: "Buffer" },
        content: new Uint8Array([1, 2]),
        metadata: { summary: "" }
      }
    ],
    {}
  );
  const first = f.context();
  const bytes = first.after.content("binary") as Uint8Array;
  bytes[0] = 9;
  expect((first.after.content("binary") as Uint8Array)[0]).toBe(1);
  f.draft.deleteDocument("policy.json");
  expect(f.context().changes.documents).toContain("policy.json");
  f.draft.restore([{ path: "b.json", file: f.pack.project.files[2] }]);
  const cold = f.context();
  // restore marks this path authored, so hydration cannot overwrite it.
  f.draft.provideContents({ "b.json": "{}" });
  expect(f.context()).toBe(cold);
});

class Alpha extends Component {
  value = 1;
}
class Beta extends Component {
  value = 1;
}
const disposals: (() => void)[] = [];
afterEach(() => {
  disposals
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
});
async function integrated() {
  Loader.registerClass("ContextAlpha", Alpha);
  Loader.registerClass("ContextBeta", Beta);
  const f = await historyFixture();
  disposals.push(f.dispose);
  const seed = f.editor.beginEdit("seed", f.signal);
  let entity = "",
    component = "";
  await seed.run(({ draft, edited }) => {
    const scene = new RuntimeSceneEdit(draft, "main.scene");
    entity = scene.create({ name: "root" }).id;
    component = scene.addComponent(entity, { type: "ContextAlpha" }).id;
    edited();
  });
  await f.commit(seed);
  return { ...f, entity, component };
}

it("skips unrelated extensions, shares a context between readers and sees preceding extension writes", async () => {
  const f = await integrated();
  const seen: RuntimePreparationContext[] = [];
  f.editor.editor.registerPreparation(async (_edit, _signal, context) => {
    seen.push(context!);
  });
  f.editor.editor.registerPreparation(async (_edit, _signal, context) => {
    seen.push(context!);
  });
  const skipped = vi.fn(async () => {});
  f.editor.editor.registerPreparation(skipped, { name: "alpha-only", dependencies: dependency });
  f.editor.editor.registerPreparation(async (edit) => {
    await edit.run(({ draft, edited }) => {
      new RuntimeSceneEdit(draft, "main.scene").updateComponent(f.component, { value: 8 });
      edited();
    });
  });
  const relevant = vi.fn(async (_edit, _signal, context) => {
    seen.push(context);
  });
  f.editor.editor.registerPreparation(relevant, { name: "alpha-after-writer", dependencies: dependency });
  const tx = f.editor.beginEdit("derived", f.signal);
  await tx.run(({ draft, edited }) => {
    new RuntimeSceneEdit(draft, "main.scene").addComponent(f.entity, { type: "ContextBeta" });
    edited();
  });
  await f.commit(tx);
  expect(skipped).not.toHaveBeenCalled();
  expect(relevant).toHaveBeenCalledOnce();
  expect(seen[0]).toBe(seen[1]);
  expect(seen[2]).not.toBe(seen[0]);
  expect(seen[2].after.scene().component(f.component)?.props?.value).toBe(8);
  expect(seen[0].after.scene().component(f.component)?.props?.value).toBeUndefined();
  for (const direction of ["undo", "redo"] as const) {
    const move = f.editor.beginEdit(direction, f.signal);
    await move.moveHistory({ direction, transactionIds: ["derived"] });
    await f.commit(move);
  }
  expect(relevant).toHaveBeenCalledOnce();
});

it("does not cache failed extension success, and final validation still runs when extensions skip", async () => {
  const f = await integrated();
  let fail = true;
  const hook = vi.fn(async () => {
    if (fail) throw Error("extension failed");
  });
  const stop = f.editor.editor.registerPreparation(hook, { name: "reject", dependencies: dependency });
  async function edit(id: string) {
    const tx = f.editor.beginEdit(id, f.signal);
    await tx.run(({ draft, edited }) => {
      new RuntimeSceneEdit(draft, "main.scene").updateComponent(f.component, { value: 2 });
      edited();
    });
    return tx;
  }
  const first = await edit("failed");
  await expect(first.prepare(f.signal)).rejects.toThrow("extension failed");
  first.discard();
  fail = false;
  const retry = await edit("retry");
  await f.commit(retry);
  expect(hook).toHaveBeenCalledTimes(2);
  stop();
  const silent = vi.fn(async () => {});
  f.editor.editor.registerPreparation(silent, { name: "not-relevant", dependencies: dependency });
  const bad = f.editor.beginEdit("invalid", f.signal);
  await bad.run(({ draft, edited }) => {
    new RuntimeSceneEdit(draft, "main.scene").addComponent(f.entity, {
      type: "ContextBeta",
      props: { target: { $component: "missing" } }
    });
    edited();
  });
  await expect(bad.prepare(f.signal)).rejects.toThrow();
  bad.discard();
  expect(silent).not.toHaveBeenCalled();
});

it("invalidates a cold shared view on hydration without overwriting a prior snapshot", () => {
  const f = fixture();
  delete f.pack.contents["b.json"];
  const draft = new RuntimeProjectEdit(
    f.pack,
    nativeAssetFormats(() => ({}))
  );
  const views = new RuntimePreparationViews(f.pack);
  const cold = views.current(draft);
  draft.provideContents({ "b.json": "{}" });
  const warm = views.current(draft);
  expect(warm).not.toBe(cold);
  expect(cold.after.content("b.json")).toBeUndefined();
  expect(warm.after.content("b.json")).toBe("{}");
  expect(warm.after.scene()).toBe(cold.after.scene());
});

it("keeps cancellation and retry isolated with declarative dependencies", async () => {
  const f = await integrated();
  const controller = new AbortController();
  let cancel = true;
  const hook = vi.fn(async () => {
    if (cancel) controller.abort();
  });
  f.editor.editor.registerPreparation(hook, { name: "cancel", dependencies: dependency });
  const tx = f.editor.beginEdit("cancel", controller.signal);
  await tx.run(({ draft, edited }) => {
    new RuntimeSceneEdit(draft, "main.scene").updateComponent(f.component, { value: 3 });
    edited();
  });
  await expect(tx.prepare(controller.signal)).rejects.toBeDefined();
  tx.discard();
  cancel = false;
  const retry = f.editor.beginEdit("cancel-retry", f.signal);
  await retry.run(({ draft, edited }) => {
    new RuntimeSceneEdit(draft, "main.scene").updateComponent(f.component, { value: 3 });
    edited();
  });
  await f.commit(retry);
  expect(hook).toHaveBeenCalledTimes(2);
});

it("freezes top-level Scene component props shallowly without recursively freezing deep vertex payloads", () => {
  const f = fixture();
  f.scene.addComponent("child", {
    type: "ContextBeta",
    props: {
      stroke: {
        vertices: [1, 2, 3, 4],
        bounds: { min: 0, max: 1 }
      }
    }
  });
  const context = f.context();
  const beta = context.after.scene().source.components.find((c) => c.type === "ContextBeta" && c.id !== "b")!;
  expect(Object.isFrozen(context.after.scene().source)).toBe(true);
  expect(Object.isFrozen(context.after.scene().source.entities)).toBe(true);
  expect(Object.isFrozen(beta.props)).toBe(true);
  expect(() => ((beta.props as any).stroke = null)).toThrow();
  expect(Object.isFrozen((beta.props as any).stroke)).toBe(false);
  expect(Object.isFrozen((beta.props as any).stroke.vertices)).toBe(false);
});

it("narrows Prefab instance dependency checks instead of waking every preparation when instances exist", () => {
  const alphaOnly: RuntimePreparationDependencies = {
    scene: { componentTypes: ["ContextAlpha"], hierarchy: true },
    assets: "referenced",
    ignoreAssetDescriptions: true
  };
  const f = fixture();
  f.draft.create(
    { virtualPath: "cabin.prefab", path: "cabin.prefab", type: "Prefab" },
    JSON.stringify({
      asset: { version: "2.0" },
      root: "cabin-root",
      entities: [{ id: "cabin-root", components: ["cabin-beta"] }],
      components: [{ id: "cabin-beta", type: "ContextBeta", props: { value: 1 } }]
    })
  );
  f.draft.create(
    { virtualPath: "beacon.prefab", path: "beacon.prefab", type: "Prefab" },
    JSON.stringify({
      asset: { version: "2.0" },
      root: "beacon-root",
      entities: [{ id: "beacon-root", components: ["beacon-alpha"] }],
      components: [{ id: "beacon-alpha", type: "ContextAlpha", props: { payload: { $ref: "a.json" } } }]
    })
  );
  const cabin = f.scene.create({ name: "Cabin", prefab: "cabin.prefab" }).id;
  const seededPack = f.draft.finish();

  // 1. Existing unrelated Prefab instance in Scene does NOT force affected() = true on unrelated edits.
  const draft1 = new RuntimeProjectEdit(seededPack, nativeAssetFormats(() => ({})));
  const views1 = new RuntimePreparationViews(seededPack);
  const scene1 = new RuntimeSceneEdit(draft1, "main.scene");
  scene1.update("other", { position: [5, 0, 0] });
  expect(views1.current(draft1).affected(alphaOnly)).toBe(false);

  // 2. Appending or moving an unrelated Prefab instance (ContextBeta only) does NOT wake ContextAlpha watcher.
  const draft2 = new RuntimeProjectEdit(seededPack, nativeAssetFormats(() => ({})));
  const views2 = new RuntimePreparationViews(seededPack);
  const scene2 = new RuntimeSceneEdit(draft2, "main.scene");
  scene2.create({ name: "Cabin2", prefab: "cabin.prefab" });
  scene2.update(cabin, { position: [3, 0, 2] });
  expect(views2.current(draft2).affected(alphaOnly)).toBe(false);

  // 3. Adding a ContextAlpha component override onto the cabin instance DOES wake ContextAlpha watcher.
  const draft3 = new RuntimeProjectEdit(seededPack, nativeAssetFormats(() => ({})));
  const views3 = new RuntimePreparationViews(seededPack);
  new RuntimeSceneEdit(draft3, "main.scene").addComponent(cabin, { type: "ContextAlpha", props: { value: 7 } });
  expect(views3.current(draft3).affected(alphaOnly)).toBe(true);

  // A later template-only edit moves the overridden component without touching Scene text.
  const withOverride = draft3.finish();
  for (const pack of [seededPack, withOverride]) {
    const move = new RuntimeProjectEdit(pack, nativeAssetFormats(() => ({})));
    const prefab = JSON.parse(pack.contents["cabin.prefab"] as string);
    prefab.entities[0].position = [10, 0, 0];
    move.update("cabin.prefab", JSON.stringify(prefab));
    const context = new RuntimePreparationViews(pack).current(move);
    expect(context.affected(alphaOnly)).toBe(pack === withOverride);
    expect(context.affected({ scene: alphaOnly.scene })).toBe(pack === withOverride);
  }

  // 4. Instantiating beacon.prefab (contains ContextAlpha referencing a.json -> b.json) wakes ContextAlpha watcher,
  // and subsequent edits to its ancestor transform or transitive asset b.json also wake it.
  const draft4 = new RuntimeProjectEdit(seededPack, nativeAssetFormats(() => ({})));
  const views4 = new RuntimePreparationViews(seededPack);
  const scene4 = new RuntimeSceneEdit(draft4, "main.scene");
  const holder = scene4.create({ name: "Holder" }).id;
  scene4.create({ name: "Beacon", parentEntityId: holder, prefab: "beacon.prefab" });
  expect(views4.current(draft4).affected(alphaOnly)).toBe(true);
  const beaconPack = draft4.finish();

  const draft5 = new RuntimeProjectEdit(beaconPack, nativeAssetFormats(() => ({})));
  const views5 = new RuntimePreparationViews(beaconPack);
  new RuntimeSceneEdit(draft5, "main.scene").update(holder, { position: [1, 2, 3] });
  expect(views5.current(draft5).affected(alphaOnly)).toBe(true);

  const draft6 = new RuntimeProjectEdit(beaconPack, nativeAssetFormats(() => ({})));
  const views6 = new RuntimePreparationViews(beaconPack);
  draft6.update("b.json", '{"updated":true}');
  expect(views6.current(draft6).affected(alphaOnly)).toBe(true);
});

function nestedPrefabFixture() {
  const makeFormats = () => nativeAssetFormats(() => ({ "nested.ts": [] }));

  const f = fixture();
  const baseDraft = new RuntimeProjectEdit(f.pack, makeFormats());
  baseDraft.create({ virtualPath: "nested.ts", path: "nested.ts", type: "script" }, "export default class {}");
  baseDraft.create(
    { virtualPath: "inner.prefab", path: "inner.prefab", type: "Prefab" },
    JSON.stringify({
      asset: { version: "2.0" },
      root: "inner-root",
      entities: [
        { id: "inner-root", name: "InnerRoot", children: ["inner-child"], components: [] },
        { id: "inner-child", name: "InnerNode", components: ["inner-beta"] }
      ],
      components: [{ id: "inner-beta", type: "ContextBeta", props: { value: 1 } }]
    })
  );
  baseDraft.create(
    { virtualPath: "outer.prefab", path: "outer.prefab", type: "Prefab" },
    JSON.stringify({
      asset: { version: "2.0" },
      root: "outer-root",
      entities: [
        { id: "outer-root", name: "OuterNode", children: ["outer-slot"], components: [] },
        { id: "outer-slot", instance: { asset: { $ref: "inner.prefab" } } }
      ],
      components: []
    })
  );
  baseDraft.create(
    { virtualPath: "leaf-beta.prefab", path: "leaf-beta.prefab", type: "Prefab" },
    JSON.stringify({
      asset: { version: "2.0" },
      root: "leaf-root",
      entities: [{ id: "leaf-root", name: "LeafBeta", components: ["leaf-c"] }],
      components: [{ id: "leaf-c", type: "ContextBeta", props: { value: 2 } }]
    })
  );
  baseDraft.create(
    { virtualPath: "leaf-alpha.prefab", path: "leaf-alpha.prefab", type: "Prefab" },
    JSON.stringify({
      asset: { version: "2.0" },
      root: "alpha-root",
      entities: [{ id: "alpha-root", name: "LeafAlpha", components: ["alpha-c"] }],
      components: [{ id: "alpha-c", type: "ContextAlpha", props: { payload: { $ref: "a.json" } } }]
    })
  );
  // Diamond Prefab DAG: diamond.prefab -> wing-a.prefab & wing-b.prefab -> leaf-beta.prefab
  for (const wing of ["wing-a.prefab", "wing-b.prefab"]) {
    baseDraft.create(
      { virtualPath: wing, path: wing, type: "Prefab" },
      JSON.stringify({
        asset: { version: "2.0" },
        root: "wing-root",
        entities: [
          { id: "wing-root", name: wing, children: ["wing-leaf"], components: [] },
          { id: "wing-leaf", instance: { asset: { $ref: "leaf-beta.prefab" } } }
        ],
        components: []
      })
    );
  }
  baseDraft.create(
    { virtualPath: "diamond.prefab", path: "diamond.prefab", type: "Prefab" },
    JSON.stringify({
      asset: { version: "2.0" },
      root: "diamond-root",
      entities: [
        { id: "diamond-root", name: "Diamond", children: ["left", "right"], components: [] },
        { id: "left", instance: { asset: { $ref: "wing-a.prefab" } } },
        { id: "right", instance: { asset: { $ref: "wing-b.prefab" } } }
      ],
      components: []
    })
  );

  const baseScene = new RuntimeSceneEdit(baseDraft, "main.scene");
  baseScene.create({ name: "OuterInstance", prefab: "outer.prefab" });
  return { seededPack: baseDraft.finish(), makeFormats };
}

it("exposes transitive instantiated Prefab paths to preparation callbacks", () => {
  const { seededPack, makeFormats } = nestedPrefabFixture();
  const draft = new RuntimeProjectEdit(seededPack, makeFormats());
  new RuntimeSceneEdit(draft, "main.scene").create({ name: "Diamond", prefab: "diamond.prefab" });
  const { before, after } = new RuntimePreparationViews(seededPack).current(draft);
  const paths = before.instantiatedPrefabPaths(before.scene().source);
  expect(paths).toEqual(new Set(["outer.prefab", "inner.prefab"]));
  paths!.clear();
  expect(after.instantiatedPrefabPaths(after.scene().source)).toEqual(
    new Set(["outer.prefab", "inner.prefab", "diamond.prefab", "wing-a.prefab", "wing-b.prefab", "leaf-beta.prefab"])
  );
  delete seededPack.contents["inner.prefab"];
  const unloaded = new RuntimePreparationViews(seededPack).before;
  expect(unloaded.instantiatedPrefabPaths(unloaded.scene().source)).toBeNull();
});

it("indexes nested overrides once per Scene source across roots, subscriptions and template edits", () => {
  const { seededPack, makeFormats } = nestedPrefabFixture();
  const seed = new RuntimeProjectEdit(seededPack, makeFormats());
  const scene = new RuntimeSceneEdit(seed, "main.scene");
  for (let i = 0; i < 4; i++) scene.create({ name: "Compound" + i, prefab: "diamond.prefab" });
  const leaves = scene.list().filter((entity) => entity.name === "LeafBeta");
  expect(leaves).toHaveLength(8);
  // Two different paths under each root must both contribute, and only to that root.
  for (const [i, leaf] of leaves.entries()) {
    scene.addComponent(leaf.id, { type: i % 2 === 0 ? "ContextAlpha" : "ContextGamma" });
  }
  const pack = seed.finish();
  const draft = new RuntimeProjectEdit(pack, makeFormats());
  const views = new RuntimePreparationViews(pack);
  const move = (path: string) => {
    const prefab = JSON.parse(pack.contents[path] as string);
    prefab.entities[0].position = [1, 0, 0];
    draft.update(path, JSON.stringify(prefab));
  };
  move("outer.prefab");
  const unrelated = views.current(draft);
  const entries = unrelated.before.scene().source.prefab!.nestedOverrides as { rootSceneEntityId: string }[];
  expect(entries).toHaveLength(leaves.length);
  // Track key reads without a wall-clock threshold.
  let reads = 0;
  for (const entry of entries) {
    const root = entry.rootSceneEntityId;
    Object.defineProperty(entry, "rootSceneEntityId", {
      get() {
        reads++;
        return root;
      }
    });
  }
  const alpha = { scene: { componentTypes: ["ContextAlpha"] } };
  const gamma = { scene: { componentTypes: ["ContextGamma"] }, assets: "referenced" } as const;
  expect(unrelated.affected(alpha)).toBe(false);
  expect(unrelated.affected(gamma)).toBe(false);
  expect(reads).toBeLessThanOrEqual(entries.length);
  move("leaf-beta.prefab");
  const related = views.current(draft);
  expect(related.affected(alpha)).toBe(true);
  expect(related.affected(gamma)).toBe(true);
  expect(reads).toBeLessThanOrEqual(entries.length);
});

it("handles real RuntimeSceneEdit nestedOverrides (Outer -> Inner) and diamond Prefab DAGs accurately without crashing", () => {
  const alphaOnly: RuntimePreparationDependencies = {
    scene: { componentTypes: ["ContextAlpha"], hierarchy: true },
    assets: "referenced",
    ignoreAssetDescriptions: true
  };
  const scriptOnly: RuntimePreparationDependencies = {
    scene: { componentTypes: ["Script"] },
    assets: "referenced",
    ignoreAssetDescriptions: true
  };
  const { seededPack, makeFormats } = nestedPrefabFixture();
  const findInnerEntityId = (scene: RuntimeSceneEdit) =>
    scene.list().find((e) => e.name === "InnerNode")!.id;

  // 1. Diamond DAG instantiation with only ContextBeta does NOT misreport cycle/"unknown" for ContextAlpha watcher.
  {
    const d = new RuntimeProjectEdit(seededPack, makeFormats());
    const v = new RuntimePreparationViews(seededPack);
    new RuntimeSceneEdit(d, "main.scene").create({ name: "DiamondCompound", prefab: "diamond.prefab" });
    expect(v.current(d).affected(alphaOnly)).toBe(false);
  }

  // 2. Nested addComponent on InnerNode: ContextBeta skips alphaOnly; ContextAlpha wakes alphaOnly.
  {
    const dBeta = new RuntimeProjectEdit(seededPack, makeFormats());
    const vBeta = new RuntimePreparationViews(seededPack);
    const sBeta = new RuntimeSceneEdit(dBeta, "main.scene");
    sBeta.addComponent(findInnerEntityId(sBeta), { type: "ContextBeta", props: { value: 9 } });
    expect((vBeta.current(dBeta).after.scene().source.prefab as any)?.nestedOverrides?.length).toBeGreaterThan(0);
    expect(vBeta.current(dBeta).affected(alphaOnly)).toBe(false);

    const dAlpha = new RuntimeProjectEdit(seededPack, makeFormats());
    const vAlpha = new RuntimePreparationViews(seededPack);
    const sAlpha = new RuntimeSceneEdit(dAlpha, "main.scene");
    const addedAlpha = sAlpha.addComponent(findInnerEntityId(sAlpha), {
      type: "ContextAlpha",
      props: { payload: { $ref: "a.json" } }
    }).id;
    expect(vAlpha.current(dAlpha).affected(alphaOnly)).toBe(true);

    // Nested updateComponent and removeComponent on that nested ContextAlpha also trigger alphaOnly cleanly.
    sAlpha.create({ name: "Unrelated", prefab: "leaf-beta.prefab" });
    const withNestedAlphaPack = dAlpha.finish();
    for (const path of ["inner.prefab", "outer.prefab", "leaf-beta.prefab"]) {
      const move = new RuntimeProjectEdit(withNestedAlphaPack, makeFormats());
      const prefab = JSON.parse(withNestedAlphaPack.contents[path] as string);
      prefab.entities[0].position = [3, 0, 0];
      move.update(path, JSON.stringify(prefab));
      expect(new RuntimePreparationViews(withNestedAlphaPack).current(move).affected(alphaOnly)).toBe(
        path !== "leaf-beta.prefab"
      );
    }

    const dUpdate = new RuntimeProjectEdit(withNestedAlphaPack, makeFormats());
    const vUpdate = new RuntimePreparationViews(withNestedAlphaPack);
    new RuntimeSceneEdit(dUpdate, "main.scene").updateComponent(addedAlpha, { value: 42 });
    expect(vUpdate.current(dUpdate).affected(alphaOnly)).toBe(true);

    const dRemove = new RuntimeProjectEdit(withNestedAlphaPack, makeFormats());
    const vRemove = new RuntimePreparationViews(withNestedAlphaPack);
    new RuntimeSceneEdit(dRemove, "main.scene").removeComponent(addedAlpha);
    expect(vRemove.current(dRemove).affected(alphaOnly)).toBe(true);
  }

  // 3. Nested updateComponent / removeComponent on InnerNode's template ContextBeta does NOT wake alphaOnly.
  {
    const d = new RuntimeProjectEdit(seededPack, makeFormats());
    const v = new RuntimePreparationViews(seededPack);
    const s = new RuntimeSceneEdit(d, "main.scene");
    const innerId = findInnerEntityId(s);
    const innerBetaComp = s.queryComponents({ entityId: innerId, type: "ContextBeta" })[0]!.id;
    s.updateComponent(innerBetaComp, { value: 55 });
    expect(v.current(d).affected(alphaOnly)).toBe(false);
    s.removeComponent(innerBetaComp);
    expect(v.current(d).affected(alphaOnly)).toBe(false);
  }

  // 4. Nested addComponent of Script (stored with refId in nestedOverrides.overrides.addedComponents Record)
  // tracks referenced script asset edits via normalized script.$ref!
  {
    const dScript = new RuntimeProjectEdit(seededPack, makeFormats());
    const vScript = new RuntimePreparationViews(seededPack);
    const sScript = new RuntimeSceneEdit(dScript, "main.scene");
    sScript.addComponent(findInnerEntityId(sScript), {
      type: "Script",
      script: { $ref: "nested.ts" }
    });
    expect(vScript.current(dScript).affected(scriptOnly)).toBe(true);
    expect(vScript.current(dScript).affected(alphaOnly)).toBe(false);

    const withNestedScriptPack = dScript.finish();
    const dEditTs = new RuntimeProjectEdit(withNestedScriptPack, makeFormats());
    const vEditTs = new RuntimePreparationViews(withNestedScriptPack);
    dEditTs.update("nested.ts", "export default class Updated {}");
    expect(vEditTs.current(dEditTs).affected(scriptOnly)).toBe(true);
    expect(vEditTs.current(dEditTs).affected(alphaOnly)).toBe(false);
  }

  // 5. Nested create (entry.addedEntities at top level of nestedOverrides[i]) for child Prefabs.
  {
    const dChildBeta = new RuntimeProjectEdit(seededPack, makeFormats());
    const vChildBeta = new RuntimePreparationViews(seededPack);
    const sChildBeta = new RuntimeSceneEdit(dChildBeta, "main.scene");
    sChildBeta.create({
      name: "NestedBetaChild",
      parentEntityId: findInnerEntityId(sChildBeta),
      prefab: "leaf-beta.prefab"
    });
    expect(vChildBeta.current(dChildBeta).affected(alphaOnly)).toBe(false);

    const dChildAlpha = new RuntimeProjectEdit(seededPack, makeFormats());
    const vChildAlpha = new RuntimePreparationViews(seededPack);
    const sChildAlpha = new RuntimeSceneEdit(dChildAlpha, "main.scene");
    sChildAlpha.create({
      name: "NestedAlphaChild",
      parentEntityId: findInnerEntityId(sChildAlpha),
      prefab: "leaf-alpha.prefab"
    });
    expect(vChildAlpha.current(dChildAlpha).affected(alphaOnly)).toBe(true);
  }
});
