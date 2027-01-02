import { expect, it, onTestFinished, vi } from "vitest";
import { type PrefabResource, Script, WebGLEngine } from "@galacean/engine";
import {
  RUNTIME_PROJECT_SAVE_VERSION,
  type RuntimeProjectManifest,
  RuntimeProjectStorage
} from "@galacean/engine-project/runtime-editor/project/runtime-project";
import type { RuntimeProjectEdit } from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import { RuntimeProjectSession } from "../../../packages/runtime-editor/src/project/runtime-project-session";
import { RuntimeEditor } from "../../../packages/runtime-editor/src/runtime-editor/runtime-editor";
import { RuntimeSceneEdit } from "../../../packages/runtime-editor/src/runtime-editor/scene/runtime-scene-edit";

const api = 'import { Script, type PrefabResource } from "@galacean/engine";';
const manager = 'import { hub } from "./Hub"; const manager = hub.engine!.resourceManager;';
const actor = (revision: number) => `${api} export default class Actor extends Script { revision = ${revision}; }`;

function templateSource(script: string) {
  return JSON.stringify({
    asset: { version: "2.0" },
    root: "e",
    entities: [{ id: "e", name: "Template", components: ["s"] }],
    components: [{ id: "s", type: "Script", script: { $ref: script } }]
  });
}

function attach(draft: RuntimeProjectEdit, path: string, source: string) {
  draft.create({ virtualPath: path, path, type: "script" }, source);
  const scene = new RuntimeSceneEdit(draft, "main.scene");
  return scene.addComponent(scene.create({ name: path }).id, { type: "Script", script: { $ref: path } }).id;
}

// Exercise the real compiler Worker, native module cache and synchronous engine events together.
async function setup() {
  const engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  onTestFinished(() => engine.destroy());
  const storage = RuntimeProjectStorage.createInMemory();
  const id = crypto.randomUUID();
  const manifest: RuntimeProjectManifest = {
    scene: "main.scene",
    files: [{ virtualPath: "main.scene", path: "main.scene", type: "Scene", dependencies: [] }]
  };
  await storage.save(id, {
    version: RUNTIME_PROJECT_SAVE_VERSION,
    project: manifest,
    contents: {
      "main.scene": JSON.stringify({
        asset: { version: "2.0" },
        scene: { rootEntities: [], background: { mode: 0, color: { r: 0, g: 0, b: 0, a: 1 } } },
        entities: [],
        components: []
      })
    }
  });
  const project = await RuntimeProjectSession.open(id, manifest, location.href, { storage });
  onTestFinished(() => project.dispose());
  await project.initializeDependencies();
  const editor = new RuntimeEditor(project, engine.sceneManager.activeScene!);
  onTestFinished(() => editor.dispose());
  const signal = new AbortController().signal;
  async function begin<T>(name: string, change: (draft: RuntimeProjectEdit, analyze: () => Promise<void>) => T) {
    const tx = editor.beginEdit(name, signal);
    const value = await tx.run(async ({ draft, edited, analyze }) => {
      const result = await change(draft, analyze);
      edited();
      return result;
    });
    return { tx, value };
  }
  async function edit<T>(name: string, change: (draft: RuntimeProjectEdit, analyze: () => Promise<void>) => T) {
    const { tx, value } = await begin(name, change);
    await tx.prepare(signal);
    await tx.commit();
    await tx.activate(signal);
    expect(editor.runtimeDiagnostics()).toEqual([]);
    return value;
  }
  const actorId = await edit("seed", (draft) => {
    draft.create({ virtualPath: "hot.prefab", path: "hot.prefab", type: "Prefab" }, templateSource("Actor.ts"));
    attach(
      draft,
      "Hub.ts",
      `${api}
      export const hub: { engine?: Script["engine"] } = {};
      export default class Hub extends Script { onAwake() { hub.engine = this.engine; } }`
    );
    return attach(draft, "Actor.ts", actor(1));
  });
  async function published(revision: number) {
    const template = await engine.resourceManager.load<PrefabResource>("hot.prefab");
    const entity = template.instantiate();
    try {
      expect(entity.getComponent(Script)).toMatchObject({ revision });
    } finally {
      entity.destroy();
    }
    return template;
  }
  return { engine, editor, begin, edit, actorId, published, signal };
}

it("keeps imported function identity from module initialization through event removal", async () => {
  const { engine, editor, edit, actorId } = await setup();
  await edit("register listener", (draft) => {
    draft.create(
      { virtualPath: "Events.ts", path: "Events.ts", type: "script" },
      `const events = ["refresh"];
      export let calls = 0;
      export function tick() { return events[calls++ % events.length]; }`
    );
    draft.update(
      "Actor.ts",
      `${api}
      import { hub } from "./Hub";
      import { calls, tick } from "./Events";
      const event = await Promise.resolve("refresh");
      const callbacks = new Set([tick]);
      hub.engine!.on(event, tick);
      export default class Actor extends Script {
        get calls() { return calls; }
        remove() { this.engine.off(event, tick); return callbacks.delete(tick); }
      }`
    );
  });
  const current = editor.projection.component(actorId) as Script & { calls: number; remove(): boolean };
  engine.dispatch("refresh");
  expect(current.calls).toBe(1);
  expect(current.remove()).toBe(true);
  expect(engine.listenerCount("refresh")).toBe(0);
  engine.dispatch("refresh");
  expect(current.calls).toBe(1);
});

it("publishes new script templates only after registration and still permits plain Prefabs during evaluation", async () => {
  const { engine, editor, edit, actorId } = await setup();
  const linkedId = await edit("new templates", (draft) => {
    for (const [path, scripted] of [
      ["plain.prefab", false],
      ["new.prefab", true]
    ] as const) {
      draft.create(
        { virtualPath: path, path, type: "Prefab" },
        JSON.stringify({
          asset: { version: "2.0" },
          root: "e",
          entities: [{ id: "e", name: "Added", components: scripted ? ["s"] : [] }],
          components: scripted ? [{ id: "s", type: "Script", script: { $ref: "Actor.ts" } }] : []
        })
      );
    }
    draft.update(
      "Actor.ts",
      `${api} ${manager}
      import { assetUrl } from "@galacean/editor-assets";
      const plain = await manager.load<PrefabResource>("plain.prefab");
      let early = "";
      try { early = assetUrl("new.prefab"); } catch (error) { early = String(error); }
      export default class Actor extends Script {
        revision = 2;
        get plain() { return plain; }
        get early() { return early; }
        get url() { return assetUrl("new.prefab"); }
      }`
    );
    return new RuntimeSceneEdit(draft, "main.scene").create({ name: "Added", prefab: "new.prefab" }).id;
  });
  const current = editor.projection.component(actorId) as Script & {
    early: string;
    url: string;
    plain: PrefabResource;
  };
  expect(current.early).toContain("unavailable until script registration");
  expect(current.plain === (await engine.resourceManager.load("plain.prefab"))).toBe(true);
  const next = await engine.resourceManager.load<PrefabResource>("new.prefab");
  expect((await engine.resourceManager.load({ url: current.url, type: "Prefab" })) === next).toBe(true);
  const linked = () => editor.projection.entity(linkedId)!.getComponent(Script);
  expect(linked()).toMatchObject({ revision: 2 });
  await edit("update linked instance", (draft) => draft.update("Actor.ts", actor(3)));
  expect(linked()).toMatchObject({ revision: 3 });
});

const paths = [
  { path: "virtual", request: '"hot.prefab"' },
  { path: "assetUrl", request: '{ url: assetUrl("hot.prefab"), type: "Prefab" }' }
];

it("keeps the published Prefab when first binding a stored script is cancelled, then switches on retry", async () => {
  const { engine, edit, begin, published, signal } = await setup();
  await edit("store unused script", (draft) => {
    draft.create(
      { virtualPath: "Next.ts", path: "Next.ts", type: "script" },
      `import { hub } from "./Hub";
      hub.engine!.dispatch("evaluating");
      ${actor(2)}`
    );
  });
  const previous = await published(1);
  const { tx } = await begin("switch reference", (draft) => draft.update("hot.prefab", templateSource("Next.ts")));
  await tx.prepare(signal);
  await tx.commit();
  const cancel = new AbortController();
  engine.once("evaluating", () => cancel.abort(new Error("cancel registration")));
  await expect(tx.activate(cancel.signal)).rejects.toThrow("cancel registration");
  expect((await published(1)) === previous).toBe(true);
  await tx.activate(signal);
  expect((await published(2)) !== previous).toBe(true);
});

it.each(paths)(
  "keeps the old scene's $path Prefab live through cancellation, then publishes on retry",
  async ({ request }) => {
    const { engine, editor, begin, edit, published, signal } = await setup();
    const id = await edit("subscribe", (draft) =>
      attach(
        draft,
        "Listener.ts",
        `${api}
      import { hub } from "./Hub";
      import { assetUrl } from "@galacean/editor-assets";
      export class Trigger { fired = hub.engine!.dispatch("spawn"); }
      export default class Listener extends Script {
        pending?: PromiseLike<PrefabResource>;
        onAwake() { this.engine.on("spawn", () => { this.pending = this.read(); }); }
        read() { return this.engine.resourceManager.load<PrefabResource>(${request}); }
      }`
      )
    );
    const listener = editor.projection.component(id) as Script & { pending?: PromiseLike<PrefabResource> };
    const warm = request.includes("assetUrl") ? await published(1) : undefined;
    const { tx } = await begin("replace actor", (draft) =>
      draft.update(
        "Actor.ts",
        `import { Trigger } from "./Listener";
      new Trigger();
      ${actor(2)}`
      )
    );
    await tx.prepare(signal);
    await tx.commit();
    // The shared module reenters its own previously registered listener before installation completes.
    const cancel = new AbortController();
    engine.once("spawn", () => cancel.abort(new Error("cancel installation")));
    await expect(tx.activate(cancel.signal)).rejects.toThrow("cancel installation");
    const previous = await listener.pending;
    if (warm) expect(previous === warm).toBe(true);
    expect((await published(1)) === previous).toBe(true);

    await tx.activate(signal);
    const next = await published(2);
    expect(next !== previous).toBe(true);
    expect(editor.projection.component(id) === listener).toBe(true);
    engine.dispatch("spawn");
    expect((await listener.pending) === next).toBe(true);
    expect(editor.runtimeDiagnostics()).toEqual([]);
  }
);

it.each(paths)(
  "rejects a circular $path Prefab load before commit and accepts a lifecycle load",
  async ({ request }) => {
    const { editor, begin, edit, actorId, published, signal } = await setup();
    const previous = await published(1);
    const imports = `${api} import { assetUrl } from "@galacean/editor-assets";`;
    const { tx } = await begin("circular preload", (draft) =>
      draft.update(
        "Actor.ts",
        `${imports} ${manager}
      const template = await manager.load<PrefabResource>(${request});
      export default class Actor extends Script { get template() { return template; } }`
      )
    );
    try {
      await expect(tx.prepare(signal)).rejects.toThrow(/script-dependent Prefab 'hot\.prefab'.*module initialization/);
    } finally {
      await tx.discard();
    }
    expect((await published(1)) === previous).toBe(true);
    await edit("load after registration", (draft) =>
      draft.update(
        "Actor.ts",
        `${imports}
      export default class Actor extends Script {
        revision = 2;
        pending?: PromiseLike<PrefabResource>;
        onAwake() { this.pending = this.engine.resourceManager.load<PrefabResource>(${request}); }
      }`
      )
    );
    const current = editor.projection.component(actorId) as Script & { pending?: PromiseLike<PrefabResource> };
    const next = await published(2);
    expect((await current.pending) === next).toBe(true);
  }
);

it.each(["undo", "replace", "document"])(
  "only publishes an evaluated module against matching inputs after a concurrent %s",
  async (mode) => {
    const { engine, editor, begin, edit, actorId, published, signal } = await setup();
    const linked = await edit(
      "link",
      (draft) => new RuntimeSceneEdit(draft, "main.scene").create({ name: "Linked", prefab: "hot.prefab" }).id
    );
    const entered = new Promise<void>((resolve) => engine.once("evaluating", () => resolve()));
    const { tx } = await begin("V2", (draft) =>
      draft.update(
        "Actor.ts",
        `${manager}
        await new Promise<void>(resolve => {
          hub.engine!.once("release", () => resolve());
          hub.engine!.dispatch("evaluating");
        });
        ${actor(2)}`
      )
    );
    await tx.prepare(signal);
    await tx.commit();
    const pending = tx.activate(signal);
    const next = editor.beginEdit("concurrent", signal);
    try {
      await Promise.race([
        entered,
        pending.then(() => {
          throw new Error("module did not pause");
        })
      ]);
      if (mode === "undo") await next.moveHistory({ direction: "undo", transactionIds: ["V2"] });
      else if (mode === "document")
        await next.run(({ draft, edited }) => {
          draft.writeDocument("note.md", "other");
          edited();
        });
      else
        await next.run(({ draft, edited }) => {
          draft.update("Actor.ts", actor(3));
          edited();
        });
      await next.prepare(signal);
      await next.commit();
    } finally {
      engine.dispatch("release");
    }
    if (mode === "document") await pending;
    else await expect(pending).rejects.toThrow(/script inputs changed/i);
    const check = async (revision: number) => {
      const type = (editor.projection.component(actorId) as Script).constructor;
      const copy = (await published(revision)).instantiate();
      try {
        expect(editor.projection.component(actorId)).toMatchObject({ revision });
        expect(editor.projection.entity(linked)!.getComponent(Script)?.constructor).toBe(type);
        expect(copy.getComponent(Script)?.constructor).toBe(type);
        expect(editor.projection.requiresRecovery).toBe(false);
      } finally {
        copy.destroy();
      }
    };
    await check(mode === "document" ? 2 : 1);
    await next.activate(signal);
    await check(mode === "undo" ? 1 : mode === "document" ? 2 : 3);
  }
);

it.each(["virtual", "assetUrl", "nested", "removed"])(
  "keeps the %s Prefab's request-time bindings without waiting for its response to activate",
  async (mode) => {
    const { engine, edit, published } = await setup();
    const parent = "outer.prefab";
    const child = (updated: boolean) =>
      JSON.stringify({
        asset: { version: "2.0" },
        root: "e",
        entities: [{ id: "e", name: updated ? "new" : "old", components: ["s"] }],
        components: [
          { id: "s", type: "Script", script: { $ref: "Actor.ts" }, ...(!updated && { props: { paint: 7 } }) }
        ]
      });
    await edit("writable", (draft) => {
      draft.update("Actor.ts", `${api} export default class Old extends Script { revision = 1; paint = 0; }`);
      draft.update("hot.prefab", child(false));
      draft.create(
        { virtualPath: parent, path: parent, type: "Prefab" },
        JSON.stringify({
          asset: { version: "2.0" },
          root: "r",
          entities: [
            { id: "r", name: "outer", children: ["c"], components: [] },
            { id: "c", instance: { asset: { $ref: "hot.prefab" } } }
          ],
          components: []
        })
      );
    });
    const rm = engine.resourceManager;
    const nested = mode === "nested" || mode === "removed";
    const path = nested ? parent : "hot.prefab";
    const address = rm._getRemoteUrl(path);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const request = rm._request.bind(rm);
    // Hold the JSON response after the real read has started, before parsing any child.
    const spy = vi.spyOn(rm, "_request").mockImplementationOnce((url, options) => {
      const bytes = request(url, options);
      return bytes.then(async (value: unknown) => {
        await gate;
        return value;
      });
    });
    const pending = rm.load<PrefabResource>({ url: mode === "assetUrl" ? address : path, type: "Prefab" });
    try {
      expect(spy).toHaveBeenCalledOnce();
      await edit("readonly", async (draft, analyze) => {
        draft.update(
          "Actor.ts",
          `${api} export default class Next extends Script { revision = 2; get paint(){return 8;} }`
        );
        if (mode === "removed") {
          await analyze();
          draft.delete(parent);
          draft.delete("hot.prefab");
        } else draft.update("hot.prefab", child(true));
      });
      if (mode !== "removed") await published(2);
    } finally {
      release();
      spy.mockRestore();
    }
    const old = (await pending).instantiate();
    const current = mode === "removed" ? undefined : (await rm.load<PrefabResource>(path)).instantiate();
    try {
      const target = nested ? old.children[0] : old;
      expect(target.name).toBe("old");
      expect(target.getComponent(Script)).toMatchObject({ revision: 1, paint: 7 });
      if (current)
        expect((nested ? current.children[0] : current).getComponent(Script)).toMatchObject({ revision: 2, paint: 8 });
      else expect(rm._captureVirtualSources().has("hot.prefab")).toBe(false);
    } finally {
      old.destroy();
      current?.destroy();
    }
  }
);
