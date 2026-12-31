import { RUNTIME_PROJECT_SAVE_VERSION } from "@galacean/engine-project/runtime-editor/project/runtime-project.ts";
import { expect, it } from "vitest";
import {
  RuntimeProjectEdit,
  peekRuntimeProjectRawContents
} from "@galacean/engine-project/runtime-editor/project/runtime-project-edit.ts";
import type { RuntimeProjectPackage } from "@galacean/engine-project/runtime-editor/project/runtime-project.ts";
import { RuntimePreparationViews } from "../src/runtime-editor/runtime-preparation-context";
import { nativeToolSchemas, executeNativeProjectTool } from "../src/runtime-editor-agent/runtime-native-tools";

const formats = new Map([["Scene", { validate: (value: unknown) => { JSON.parse(value as string); },
  references: (value: unknown) => (JSON.parse(value as string).refs ?? []) as string[] }],
["Material", { validate: (value: unknown) => { JSON.parse(value as string); }, references: () => [] as string[] }]]);
function source(): RuntimeProjectPackage {
  return { version: RUNTIME_PROJECT_SAVE_VERSION, project: { scene: "main.scene", files: [
    {  virtualPath: "main.scene", path: "main.scene", type: "Scene", dependencies: ["red.mat"] },
    {  virtualPath: "red.mat", path: "red.mat", type: "Material", dependencies: [] }
  ] }, contents: { "main.scene": "{\"refs\":[\"red.mat\"]}", "red.mat": '{}' } };
}

it("keeps edits detached, preserves IDs and rejects invalid updates without changing content", () => {
  const original = source(); const edit = new RuntimeProjectEdit(original, formats);
  edit.update("red.mat", '{"color":"blue"}');
  expect(() => edit.update("red.mat", "invalid")).toThrow();
  expect(original.contents["red.mat"]).toBe("{}");
  const result = edit.finish();
  expect(result.project.files[1].virtualPath).toBe("red.mat");
  expect(result.contents["red.mat"]).toBe('{"color":"blue"}');
  expect(() => edit.update("red.mat", "{}")).toThrow("closed");
});

it("guards references and registered Scenes, then permits deletion after explicit unlink", () => {
  const edit = new RuntimeProjectEdit(source(), formats);
  expect(() => edit.delete("red.mat")).toThrow("main.scene");
  expect(() => edit.delete("main.scene")).toThrow("registered");
  edit.update("main.scene", '{"refs":[]}');
  edit.delete("red.mat");
  expect(edit.deletedAssetPaths()).toEqual(["red.mat"]);
  expect(edit.finish().contents["red.mat"]).toBeUndefined();
  expect(edit.deletedAssetPaths()).toEqual(["red.mat"]);
});

it("rejects duplicate creation and makes discard terminal", () => {
  const original = source(); const edit = new RuntimeProjectEdit(original, formats);
  expect(() => edit.create(original.project.files[1], "{}")).toThrow("already exists");
  edit.discard();
  expect(() => edit.finish()).toThrow("closed");
  expect(original.project.files).toHaveLength(2);
});

it("authors document text through host document methods, reads the draft and restores documents with project undo", async () => {
  const before = source(), edit = new RuntimeProjectEdit(before, formats);
  let mutations = 0;
  const call = (name: string, input: unknown) => executeNativeProjectTool(name, input, edit, async () => {}, () => mutations++, new AbortController().signal);
  edit.writeDocument("Notes/README.md", "# How to use");
  edit.writeDocument("red.mat.meta", JSON.stringify({summary:"Red",usage:"Use as a material"}));
  expect(edit.fileProvider().read("Notes/README.md")).toBe("# How to use");
  await expect(call("document.read", {path:"Notes/README.md"})).rejects.toThrow("Unknown native tool");
  expect(mutations).toBe(0);
  expect(before.documents).toBeUndefined();
  const undo = edit.captureUndo(before), saved = edit.finish();
  expect(saved.project.files).toEqual(before.project.files);
  expect(saved.documents!["Notes.meta"]).toBeUndefined();
  const restored = new RuntimeProjectEdit(saved, formats);
  restored.restore(undo);
  expect(restored.finish().documents).toEqual({});
});

it("rejects asset shadowing, orphan or malformed metadata and invalid document paths without changing the draft", () => {
  const edit = new RuntimeProjectEdit(source(), formats), before = edit.preview();
  for (const [path, content] of [["red.mat","shadow"],["missing.meta",'{"summary":"x","usage":"y"}'],["red.mat.meta","{}"],["../README.md","bad"],["red.mat/README.md","child"]]) {
    expect(() => edit.writeDocument(path, content), path).toThrow();
    expect(edit.preview()).toEqual(before);
  }
  expect(() => edit.readDocument("toString")).toThrow("Unknown document");
});


it("creates a registered domain asset through the native tool while retaining its separate live edit validation", async () => {
  const domain = {contentEncoding: "utf8" as const, validate: () => {throw new Error("Use component methods");}, validateCreate: (content: unknown) => {JSON.parse(content as string);}, references: () => []};
  const pack = source();
  pack.project.files.push({virtualPath:"saved.data",path:"saved",type:"CustomAuthoring"});
  pack.contents["saved.data"] = new TextEncoder().encode("{}");
  const edit = new RuntimeProjectEdit(pack, new Map([...formats, ["CustomAuthoring", domain]]));
  expect(edit.read("saved.data")).toBe("{}");
  const input = nativeToolSchemas["asset.create"].parse({path:"custom.json",type:"CustomAuthoring",content:"null"});
  await executeNativeProjectTool("asset.create", input, edit, async()=>{}, ()=>{}, new AbortController().signal);
  expect(edit.read("custom.json")).toBe("null");
  expect(()=>edit.update("custom.json", "{}")).toThrow("component methods");
  expect(()=>edit.create({virtualPath:"bad.json",path:"bad",type:"CustomAuthoring"},"invalid")).toThrow();
  expect(()=>edit.create({virtualPath:"missing.json",path:"missing",type:"Unregistered"},"{}")).toThrow("unsupported");
  expect(edit.list().map(file=>file.virtualPath)).toEqual(["main.scene","red.mat","saved.data","custom.json"]);
});

it("isolates mutable bytes, metadata and documents across source, preview and finished draft", () => {
  const original = source();
  original.project.files.push({virtualPath:"mesh.bin",path:"mesh.bin",type:"Mesh",dependencies:[],params:{nested:{value:1}}});
  original.contents["mesh.bin"] = new Uint8Array([1,2,3]).subarray(1);
  original.documents = {"notes.md":"before"};
  const edit = new RuntimeProjectEdit(original, formats);
  (original.contents["mesh.bin"] as Uint8Array)[0] = 8;
  (original.project.files[2].params!.nested as {value:number}).value = 8;
  original.documents["notes.md"] = "outside";
  const preview = edit.preview();
  expect(preview.contents["mesh.bin"]).toEqual(new Uint8Array([2,3]));
  (preview.contents["mesh.bin"] as Uint8Array)[0] = 9;
  (preview.project.files[2].params!.nested as {value:number}).value = 9;
  preview.documents!["notes.md"] = "preview";
  const result = edit.finish();
  expect(result.contents["mesh.bin"]).toEqual(new Uint8Array([2,3]));
  expect(result.project.files[2].params).toEqual({nested:{value:1}});
  expect(result.documents).toEqual({"notes.md":"before"});
});

it("keeps lazy previews and preparation views consistent across dependency refresh and export", () => {
  const pack = source();
  pack.project.files[1].params = { nested: { value: 1 } };
  const draft = new RuntimeProjectEdit(pack, formats);
  const views = new RuntimePreparationViews(pack);
  draft.update("main.scene", '{"refs":[]}');
  const preview = draft.preview();
  const before = views.current(draft).after;

  draft.refreshDependencies();
  expect(before.fileMap().get("main.scene")!.dependencies).toBeUndefined();
  expect(views.current(draft).after.fileMap().get("main.scene")!.dependencies).toEqual([]);

  const afterRefresh = draft.preview();
  const exported = draft.finish();
  exported.project.files[0].dependencies!.push("red.mat");
  exported.project.files[1].virtualPath = "renamed.mat";
  (exported.project.files[1].params!.nested as { value: number }).value = 99;

  // First read of either file list happens after the export was mutated.
  expect(preview.project.files[0].dependencies).toBeUndefined();
  expect(afterRefresh.project.files[0].dependencies).toEqual([]);
  for (const old of [preview, afterRefresh]) {
    expect(old.project.files[1]).toEqual(pack.project.files[1]);
    expect(old.contents[old.project.files[1].virtualPath]).toBe("{}");
  }
});

it("shares untouched binary buffers across repeated preview() calls with structuredClone-safe copy-on-write", () => {
  const original = source();
  original.project.files.push({
    virtualPath: "mesh.bin",
    path: "mesh.bin",
    type: "Mesh",
    dependencies: [],
    params: { lod: 0 }
  });
  original.contents["mesh.bin"] = new Uint8Array([10, 20, 30, 40]);
  const edit = new RuntimeProjectEdit(original, formats);
  edit.update("red.mat", '{"color":"green"}');

  const previewA = edit.preview();
  const previewB = edit.preview();
  // Untouched raw contents share the exact backing Uint8Array without eager byte cloning.
  expect(peekRuntimeProjectRawContents(previewA)["mesh.bin"]).toBe(
    peekRuntimeProjectRawContents(previewB)["mesh.bin"]
  );
  expect(peekRuntimeProjectRawContents(previewA)["mesh.bin"]).toBe(edit.peek().contents["mesh.bin"]);
  // Plain object CoW properties remain 100% compatible with structuredClone (no Proxy DataCloneError).
  const cloned = structuredClone(previewA);
  expect(cloned.contents["mesh.bin"]).toEqual(new Uint8Array([10, 20, 30, 40]));

  // Reading and mutating bytes on previewA detaches locally without poisoning previewB or the draft.
  (previewA.contents["mesh.bin"] as Uint8Array)[0] = 99;
  expect((previewB.contents["mesh.bin"] as Uint8Array)[0]).toBe(10);
  expect((edit.peek().contents["mesh.bin"] as Uint8Array)[0]).toBe(10);
  expect((edit.finish().contents["mesh.bin"] as Uint8Array)[0]).toBe(10);
});

it("keeps peekRuntimeProjectRawContents and sub-drafts consistent after text edits, additions, deletions, and Object.assign on preview()", () => {
  const original = source();
  original.project.files.push(
    { virtualPath: "mesh.bin", path: "mesh.bin", type: "Mesh", dependencies: [] },
    { virtualPath: "extra.bin", path: "extra.bin", type: "Mesh", dependencies: [] }
  );
  original.contents["mesh.bin"] = new Uint8Array([1, 2, 3]);
  original.contents["extra.bin"] = new Uint8Array([4, 5, 6]);
  const meshFormat = { validate: (v: unknown) => { if (!(v instanceof Uint8Array)) throw new Error("expected binary"); }, references: () => [] as string[] };
  const allFormats = new Map([...formats, ["Mesh", meshFormat]]);

  const edit = new RuntimeProjectEdit(original, allFormats);
  const p = edit.preview();

  // Mutate text key, add new asset key, and delete existing binary key directly on preview package.
  p.contents["red.mat"] = '{"color":"yellow"}';
  p.project.files.push({ virtualPath: "added.mat", path: "added.mat", type: "Material", dependencies: [] });
  p.contents["added.mat"] = '{"added":1}';
  p.project.files = p.project.files.filter((file) => file.virtualPath !== "extra.bin");
  delete p.contents["extra.bin"];

  const raw = peekRuntimeProjectRawContents(p);
  expect(raw["red.mat"]).toBe('{"color":"yellow"}');
  expect(raw["added.mat"]).toBe('{"added":1}');
  expect("extra.bin" in raw).toBe(false);
  // Untouched mesh.bin is still zero-copy shared with edit's internal backing buffer!
  expect(raw["mesh.bin"]).toBe(edit.peek().contents["mesh.bin"]);

  const subFromPreview = new RuntimeProjectEdit(p, allFormats);
  expect(subFromPreview.read("red.mat")).toBe('{"color":"yellow"}');
  expect(subFromPreview.read("added.mat")).toBe('{"added":1}');
  expect(subFromPreview.list().some((f) => f.virtualPath === "extra.bin")).toBe(false);
  expect(subFromPreview.peek().contents["mesh.bin"]).toBe(edit.peek().contents["mesh.bin"]);

  // Object.assign materializes plain data properties cleanly with no stale keys.
  const assignedContents = Object.assign({}, p.contents);
  expect(assignedContents["red.mat"]).toBe('{"color":"yellow"}');
  expect(assignedContents["added.mat"]).toBe('{"added":1}');
  expect("extra.bin" in assignedContents).toBe(false);
  expect(assignedContents["mesh.bin"]).toEqual(new Uint8Array([1, 2, 3]));
});

it("avoids binary materialization in new RuntimeProjectEdit(preview) and createBundle, while detaching finish() exports from live sub-drafts", () => {
  const original = source();
  original.project.files.push({ virtualPath: "mesh.bin", path: "mesh.bin", type: "Mesh", dependencies: [] });
  original.contents["mesh.bin"] = new Uint8Array([7, 8, 9]);
  const meshFormat = { validate: (v: unknown) => { if (!(v instanceof Uint8Array)) throw new Error("expected binary"); }, references: () => [] as string[] };
  const allFormats = new Map([...formats, ["Mesh", meshFormat]]);

  const edit = new RuntimeProjectEdit(original, allFormats);
  const backingBeforeBundle = edit.peek().contents["mesh.bin"];

  edit.createBundle(
    [
      {
        file: { virtualPath: "bundle.mat", path: "bundle.mat", type: "Material" },
        content: '{"bundled":true}',
        metadata: { summary: "bundled" }
      }
    ],
    {}
  );
  // createBundle must not replace or re-clone existing untouched binary buffers.
  expect(edit.peek().contents["mesh.bin"]).toBe(backingBeforeBundle);

  const preview = edit.preview();
  const sub = new RuntimeProjectEdit(preview, allFormats);
  // Sub-draft shares the exact uncopied backing Uint8Array without materializing preview's CoW getter.
  expect(Object.getOwnPropertyDescriptor(preview.contents, "mesh.bin")?.get).toBeTypeOf("function");
  expect(sub.peek().contents["mesh.bin"]).toBe(edit.peek().contents["mesh.bin"]);

  // Finishing `edit` detaches shared CoW buffers so mutating exported bytes never poisons `sub` or `preview`.
  const finished = edit.finish();
  (finished.contents["mesh.bin"] as Uint8Array)[0] = 250;
  expect(sub.read("mesh.bin")).toEqual(new Uint8Array([7, 8, 9]));
  expect(preview.contents["mesh.bin"]).toEqual(new Uint8Array([7, 8, 9]));
});
