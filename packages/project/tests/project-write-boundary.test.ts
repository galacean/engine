import { describe, expect, it } from "vitest";
import {
  assertProjectPathWritable,
  ProjectPathReadOnlyError,
  VirtualProjectFiles
} from "../src/project-files/virtual-project-files";
import { RuntimeProjectEdit } from "../src/runtime-editor/project/runtime-project-edit";
import {
  RUNTIME_PROJECT_SAVE_VERSION,
  RuntimeProjectSnapshot,
  projectDocuments,
  runtimeProjectFiles,
  validateRuntimeProject,
  type RuntimeProjectPackage
} from "../src/runtime-editor/project/runtime-project";

const project = (documents: Record<string, string> = {}): RuntimeProjectPackage => ({
  version: RUNTIME_PROJECT_SAVE_VERSION,
  project: {
    scene: "main.scene",
    files: [{ virtualPath: "main.scene", path: "main.scene", type: "Scene", dependencies: [] }]
  },
  contents: { "main.scene": "{}" },
  documents
});

describe("project write boundary", () => {
  it.each(["World/Editor.json.meta", "main.scene.meta"])("rejects an explicit empty sidecar directory %s", (path) => {
    const candidate = project();
    candidate.project.directories = [path];
    expect(() => validateRuntimeProject(candidate)).toThrow("Directory names cannot use the .meta suffix");
    expect(() => RuntimeProjectSnapshot.create(candidate, project())).toThrow(
      "Directory names cannot use the .meta suffix"
    );
  });

  it("keeps a legacy metadata directory readable until repaired and prevents its reintroduction", () => {
    const meta = "main.scene.meta";
    const note = meta + "/legacy.txt";
    const old = project({ [note]: "preserved" });
    const files = runtimeProjectFiles(() => old);
    const view = new VirtualProjectFiles([files]);
    expect(view.kind(meta)).toBe("directory");
    expect(view.read(note)).toBe("preserved");
    expect(files.read(meta)).toBeUndefined();
    expect(projectDocuments(old)[meta]).toBeUndefined();

    const next = project({ [note]: "preserved", "Notes/unrelated.md": "ok" });
    expect(() => RuntimeProjectSnapshot.create(next, old)).not.toThrow();
    next.project.directories = [meta + "/new"];
    expect(() => RuntimeProjectSnapshot.create(next, old)).toThrow(meta);
    const repaired = project();
    expect(() => RuntimeProjectSnapshot.create(repaired, old)).not.toThrow();
    expect(() => RuntimeProjectSnapshot.create(old, repaired)).toThrow(meta);

    const draft = new RuntimeProjectEdit(old, new Map());
    draft.deleteDocument(note);
    const fixed = draft.finish();
    expect(JSON.parse(projectDocuments(fixed)[meta])).toMatchObject({ name: "main.scene", type: "Scene" });
    expect(new VirtualProjectFiles([runtimeProjectFiles(() => fixed)]).kind(meta)).toBe("file");
  });

  it.each(["owner", "children"])("restores legacy asset and directory paths after removing %s", (side) => {
    const owner = "config.json";
    const child = "config.json.meta/item.json";
    const old = project({ [child + ".meta"]: '{"summary":"item"}' });
    old.project.directories = ["config.json.meta/empty"];
    for (const path of [owner, child]) {
      old.project.files.push({ virtualPath: path, path, type: "JSON", dependencies: [] });
      old.contents[path] = "{}";
    }
    const repaired = structuredClone(old);
    const removed = side === "owner" ? owner : child;
    repaired.project.files = repaired.project.files.filter((file) => file.virtualPath !== removed);
    delete repaired.contents[removed];
    if (side === "children") {
      repaired.documents = {};
      repaired.project.directories = [];
    }
    const patch = new RuntimeProjectEdit(repaired, new Map()).captureUndo(old);
    const draft = new RuntimeProjectEdit(repaired, new Map([["JSON", { validate: () => {}, references: () => [] }]]));
    draft.restore(patch);
    const restored = draft.finish();
    expect(() => RuntimeProjectSnapshot.create(restored, repaired)).toThrow(owner + ".meta");
    expect(() => RuntimeProjectSnapshot.create(restored, repaired, draft.restoredMetadataPaths)).not.toThrow();
    restored.documents![owner + ".meta"] = '{"summary":"real sidecar"}';
    expect(() => RuntimeProjectSnapshot.create(restored, repaired, draft.restoredMetadataPaths)).toThrow(owner + ".meta");
  });

  it("allows describing an existing child without occupying a new path in a legacy directory", () => {
    const owner = "main.scene.meta/legacy.json";
    const old = project();
    old.project.files.push({ virtualPath: owner, path: owner, type: "JSON", dependencies: [] });
    const next = { ...old, documents: { [owner + ".meta"]: '{"summary":"old asset"}' } };
    expect(() => RuntimeProjectSnapshot.create(next, old)).not.toThrow();
    const files = new VirtualProjectFiles([runtimeProjectFiles(() => next)]);
    expect(files.kind("main.scene.meta")).toBe("directory");
    expect(JSON.parse(files.read(owner + ".meta")).summary).toBe("old asset");
  });

  it("tracks successful asset writes, removals and restores but not reads or rejected writes", () => {
    const initial = project();
    const file = { virtualPath: "data.json", path: "data.json", type: "JSON", dependencies: [] };
    initial.project.files.push(file);
    initial.contents[file.virtualPath] = "{}";
    const draft = new RuntimeProjectEdit(
      initial,
      new Map([
        [
          "JSON",
          {
            validate: (value) => {
              JSON.parse(value as string);
            },
            references: () => []
          }
        ],
        ["Scene", { validate: () => {}, references: () => [] }]
      ])
    );
    draft.read(file.virtualPath);
    expect(() => draft.update(file.virtualPath, "invalid")).toThrow();
    expect(draft.changedAssetPaths()).toEqual([]);
    draft.delete(file.virtualPath);
    expect(draft.changedAssetPaths()).toEqual([file.virtualPath]);
    draft.restore([{ path: file.virtualPath, file, content: "{}" }]);
    draft.update("main.scene", '{"updated":true}');
    expect(draft.changedAssetPaths()).toEqual([file.virtualPath, "main.scene"]);
    expect(draft.read(file.virtualPath)).toBe("{}");
  });
  it.each([
    "declare",
    "declare.meta",
    "declare/x.txt",
    "declare/engine/manifest.json",
    "skills/a/SKILL.md",
    ".ai/x.txt",
    "remote/x.txt",
    "project.json"
  ])("rejects %s with a read-only code", (path) => {
    expect(() => assertProjectPathWritable(path)).toThrow(ProjectPathReadOnlyError);
    try {
      assertProjectPathWritable(path);
    } catch (error) {
      expect((error as ProjectPathReadOnlyError).code).toBe("READ_ONLY_PATH");
    }
  });

  it.each(["Assets/manifest.json", "declare-notes/x.txt", "notes/declare/x.txt"])("allows %s", (path) => {
    expect(() => assertProjectPathWritable(path)).not.toThrow();
  });

  it("stops new assets and documents under declare/", () => {
    const draft = new RuntimeProjectEdit(project(), new Map());
    expect(() => draft.assertDestination("declare/engine/manifest.json")).toThrow("Read-only path");
    expect(() => draft.writeDocument("declare/notes.md", "x")).toThrow("Read-only path");
    expect(() => draft.writeDocument("notes.md", "x")).not.toThrow();
  });

  it.each(["declare/old.md", "declare/native/api.d.ts", "declare/editor/native/api.d.ts"])(
    "rejects a project package containing %s",
    (path) => {
      expect(() => new RuntimeProjectEdit(project({ [path]: "export {};" }), new Map())).toThrow(
        "Invalid runtime asset path"
      );
    }
  );

  it("rejects a package saved with the previous version", () => {
    const previous = { ...project(), version: RUNTIME_PROJECT_SAVE_VERSION - 1 } as unknown as RuntimeProjectPackage;
    expect(() => validateRuntimeProject(previous)).toThrow();
  });
});

it("retains structured Scene journals in explicit undo and invalidates mismatched history hints", () => {
  const initial = project();
  const formats = new Map([
    [
      "Scene",
      {
        validate: (content: unknown) => {
          JSON.parse(content as string);
        },
        references: () => []
      }
    ]
  ]);
  const draft = new RuntimeProjectEdit(initial, formats);
  draft.update("main.scene", '{"edited":true}', { components: ["a"] });
  const patch = draft.captureUndo(initial);
  expect(patch[0]).toMatchObject({ sceneChanges: { fromContent: '{"edited":true}', components: ["a"] } });
  const restored = new RuntimeProjectEdit(draft.preview(), formats);
  restored.restore(patch);
  expect(restored.sceneChangeSets()["main.scene"]).toMatchObject({
    before: '{"edited":true}',
    after: "{}",
    components: ["a"]
  });
  const raw = new RuntimeProjectEdit(initial, formats);
  raw.update("main.scene", '{"different":true}');
  raw.restore(patch);
  expect(raw.sceneChangeSets()).toEqual({});
  const saved = draft.sceneChangeSets();
  saved["main.scene"].components.push("fake");
  expect(draft.sceneChangeSets()["main.scene"].components).toEqual(["a"]);
  // An accepted raw no-op introduces no unknown changes.
  draft.update("main.scene", draft.read("main.scene"));
  expect(draft.sceneChangeSets()["main.scene"].components).toEqual(["a"]);
});
