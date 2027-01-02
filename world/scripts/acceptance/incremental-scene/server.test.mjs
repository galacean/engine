import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { instrumentActivation, instrumentAgentConfiguration } from "./activation-instrumentation.mjs";
import { instrumentPreparationDiagnostics } from "./diagnostic-instrumentation.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const editor = "packages/runtime-editor/src/runtime-editor/runtime-editor.ts";
const projection = "packages/runtime-editor/src/project/runtime-resource-projection.ts";
const scene = "packages/runtime-editor/src/runtime-editor/scene/runtime-scene-projection.ts";
const native = "packages/core/src/Entity.ts";
const replacement = "packages/modify/src/native/core/src/Entity.ts";
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("time each preparation stage once for both manifest builders", () => {
  const file = "packages/runtime-editor/src/project/runtime-prepared-asset.ts";
  const current = read(file);
  const legacy = current.replace(
    /    resources = \[\];[\s\S]+?(?=    unregister =)/,
    "    resources = order.map((path) => {\n      return fileByPath.get(path)!;\n    });\n"
  );
  assert.notEqual(current, legacy);
  for (const source of [current, legacy]) {
    const instrumented = instrumentPreparationDiagnostics(source, file);
    assert.deepEqual(
      Array.from(instrumented.matchAll(/__sceneBenchCall\('asset\.(\w+)'/g), (match) => match[1]),
      ["compile", "register", "load", "use", "cleanup", "inputs"]
    );
    const { diagnostics } = ts.transpileModule(instrumented, { reportDiagnostics: true, fileName: file });
    assert.deepEqual(diagnostics, []);
  }
  assert.throws(() => instrumentPreparationDiagnostics("", file), /Missing diagnostic anchor/);
  assert.throws(() => instrumentPreparationDiagnostics(current + current, file), /Ambiguous diagnostic anchor/);
});

// Keep historical shapes independent of the working editor's source.
const directEditor = (source) => `class RuntimeEditor {
  async activateWorkingProject(signal) {
    await installRuntimeProjectScripts(this.project, signal);
    await this.resources.apply(this.scene.engine.resourceManager, ${source}, signal);
  }
  async prepare() {
    await prepare(edit, preparationSignal);
    this.project.compileScripts(scripts, operationSignal, false, draft!.preview());
    draft!.refreshDependencies(true);
    compileProjectResourcesAsync(preview, () => checkpoint(preparationSignal));
    draft!.finish();
  }
}`;
const legacyProjection = "class RuntimeResourceProjection { async apply() {} }";
const legacyScene = `class RuntimeSceneProjection {
  prepare(pack) { return this.assetChanges.affected(pack); }
  apply(pack) { return this.assetChanges.affected(pack); }
}`;

test("freeze activation, loader and compiler modules together for both editor versions", async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "incremental-scene-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const snapshot = path.join(out, "shared.json");
  let trial = 0;
  const load = async (variant, sources) => {
    fs.writeFileSync(snapshot, JSON.stringify(sources));
    const env = process.env;
    try {
      process.env = {
        ...env,
        BENCH_OUTPUT: out,
        BENCH_VARIANT: variant,
        BENCH_SHARED_SNAPSHOT: snapshot,
        BENCH_BASE_SNAPSHOT: snapshot,
        BENCH_DIAGNOSTICS: "0"
      };
      return (await import(`./server.mjs?trial=${++trial}`)).plugin;
    } finally {
      process.env = env;
    }
  };
  const shared = {
    [editor]: directEditor("await this.project.resources(signal)"),
    [projection]: legacyProjection,
    [scene]: legacyScene,
    [native]: "native"
  };
  const companions = [
    "packages/loader/src/PrefabLoader.ts",
    "packages/loader/src/prefab/PrefabParser.ts",
    "packages/loader/src/prefab/PrefabResource.ts",
    "packages/loader/src/resource-deserialize/resources/parser/HierarchyParser.ts",
    "packages/loader/src/resource-deserialize/resources/parser/ParserContext.ts",
    "packages/loader/src/resource-deserialize/resources/parser/ReflectionParser.ts",
    "packages/project/src/runtime-editor/scene/runtime-project-compiler.ts",
    "packages/project/src/runtime-editor/project/runtime-project-dependencies.ts",
    "packages/project/src/runtime-editor/project/runtime-project-persistence.ts",
    "packages/runtime-editor/src/project/runtime-project-session.ts",
    "packages/runtime-editor/src/project/runtime-asset-changes.ts",
    "packages/runtime-editor/src/runtime-editor/scripts/runtime-engine-scripts.ts",
    "packages/runtime-editor/src/runtime-editor/scripts/runtime-project-scripts.ts",
    "packages/runtime-editor/src/runtime-editor/scripts/runtime-script-modules.ts",
    "packages/runtime-editor/src/runtime-editor/scripts/runtime-script-builder.ts",
    "packages/runtime-editor/src/runtime-editor/scripts/runtime-script-compiler.ts"
  ];
  for (const file of companions) shared[file] = "baseline";
  const before = await load("before", shared);
  const after = await load("after", shared);
  for (const file of companions) {
    assert.equal(before.load(path.join(root, file)), "baseline");
    assert.equal(after.load(path.join(root, file)), read(file));
  }
  for (const plugin of [before, after]) {
    const modules = [editor, projection, scene].map((file) => {
      const id = path.join(root, file);
      const original = plugin.load(id);
      assert.equal(original, plugin === before ? shared[file] : read(file));
      const output = plugin.transform(original, id);
      assert.deepEqual(ts.transpileModule(output, { reportDiagnostics: true, fileName: file }).diagnostics, []);
      return output;
    });
    assert.equal(modules.join("").match(/__sceneBenchCall\('activate\.resources'/g)?.length, 1);
    assert.equal(modules[0].match(/__sceneBenchCall\('activate\.installScripts'/g)?.length, 1);
    assert.equal(modules[0].includes("async () => this.resources.apply"), plugin === before);
    assert.equal(modules[1].includes("() => this.apply("), plugin === after);
    assert.equal(modules[2].match(/__sceneBenchAssets\(/g)?.length, 2);
  }
  assert.throws(() => after.transform("", path.join(root, editor)), /Unexpected activation source/);
  await assert.rejects(load("before", { ...shared, [editor]: read(editor) }), /Missing timing anchor/);
  assert.equal(after.load(path.join(root, native)), "native");
  const prefab = "packages/loader/src/prefab/PrefabResource.ts";
  const prefabReplacement = "packages/modify/src/native/loader/src/prefab/PrefabResource.ts";
  const old = await load("before", {
    ...shared,
    [replacement]: "replacement",
    [prefabReplacement]: "old Prefab",
    "packages/modify/native-overrides.json": JSON.stringify([
      { original: native, replacement },
      { original: prefab, replacement: prefabReplacement }
    ])
  });
  assert.equal(old.load(path.join(root, native)), "replacement");
  assert.equal(old.load(path.join(root, prefab)), "old Prefab");
  await assert.rejects(load("before", { ...shared, [replacement]: "replacement" }), /Missing native overrides/);
});

test("direct project activation needs no async manifest wrapper", () => {
  const [output] = instrumentActivation(directEditor("this.project"), legacyProjection, legacyScene);
  assert.match(output, /__sceneBenchCall\('activate.resources', \(\) => this.resources.apply/);
});

const stagedEditor = `class RuntimeEditor {
  async activateWorkingProject(signal) {
    // this.resources.apply(manager, this.project, signal)
    return this.resources.installScripts(manager, this.project, signal,
      () => installRuntimeProjectScripts(this.project, signal));
  }
}`;
const stagedProjection = `class RuntimeResourceProjection {
  async installScripts(manager, project, signal, install) {
    return project.installScriptsWithResources(() => this.apply(manager, project, signal), install);
  }
  async apply() { work("resources"); }
}`;

test("measure every resource pass without including script installation", async () => {
  const [host, resources, view] = instrumentActivation(stagedEditor, stagedProjection, legacyScene);
  const events = [];
  const hooks = {
    async __sceneBenchCall(name, fn) {
      events.push(name);
      await fn();
      events.push("end");
    },
    __sceneBenchAssets(paths, phase) {
      events.push(phase);
      return paths;
    }
  };
  const [editor, scene] = runInNewContext(
    `${host}
     ${resources}
     ${view}
     const editor = new RuntimeEditor();
     editor.resources = new RuntimeResourceProjection();
     [editor, new RuntimeSceneProjection()]`,
    {
      ...hooks,
      manager: {},
      work: (stage) => events.push(stage),
      installRuntimeProjectScripts: () => events.push("scripts")
    }
  );
  const pass = ["activate.resources", "resources", "end"];
  for (const repeat of [false, true]) {
    events.length = 0;
    editor.project = {
      async installScriptsWithResources(apply, install) {
        await apply();
        await install();
        if (repeat) await apply();
      }
    };
    await editor.activateWorkingProject();
    assert.deepEqual(events, [...pass, "activate.installScripts", "scripts", "end", ...(repeat ? pass : [])]);
  }
  events.length = 0;
  scene.assetChanges = { affected: (pack) => pack };
  const paths = new Set(["asset"]);
  assert.equal(scene.prepare(paths), paths);
  assert.deepEqual(events, ["prepare"]);
  assert.equal(scene.apply(paths), paths);
  assert.deepEqual(events, ["prepare", "apply"]);
});

test("reject missing, ambiguous and misplaced timing sites before a trial", () => {
  const instrument = (projection, scene = legacyScene) => instrumentActivation(stagedEditor, projection, scene);
  assert.throws(
    () => instrument(stagedProjection.replace("this.apply(", "other(")),
    /Missing timing anchor: activate.resources/
  );
  assert.throws(
    () => instrument(stagedProjection.replace("this.apply(", "this.apply() && this.apply(")),
    /Ambiguous timing anchor: activate.resources/
  );
  assert.throws(
    () => instrument(stagedProjection.replace("Resources(() =>", "Resources(install, () =>")),
    /Unexpected staged/
  );
  assert.throws(
    () => instrument(stagedProjection, legacyScene.replace("this.assetChanges.affected", "other")),
    /Missing timing anchor: assets.prepare/
  );
  assert.throws(
    () =>
      instrument(
        stagedProjection,
        legacyScene.replace("apply(pack) {", "apply(pack) { this.assetChanges.affected(pack);")
      ),
    /Ambiguous timing anchor: assets.apply/
  );
});

test("capture exactly the configuration consumed by the eager panel or deferred agent", () => {
  const directory = "world/demos/seed-world/assistant/";
  const panel = read(directory + "SeedWorldChatPanel.ts");
  const runtime = read(directory + "SeedWorldChatAgentRuntime.ts");
  assert.equal(instrumentAgentConfiguration(panel, true), panel);
  const output = instrumentAgentConfiguration(runtime, false);
  assert.equal(output.match(/__sceneBenchConfiguration/g)?.length, 1);
  assert.deepEqual(ts.transpileModule(output, { reportDiagnostics: true }).diagnostics, []);
  for (const name of ["mountSeedWorldChatPanel", "createSeedWorldChatAgentLoop"]) {
    const code = `function ${name}(options) {
      const composed = createSeedWorldChatAgentConfiguration(options);
      return composed;
    }`;
    const transformed = instrumentAgentConfiguration(code, name === "mountSeedWorldChatPanel");
    const config = {};
    let calls = 0;
    const context = {
      createSeedWorldChatAgentConfiguration() {
        calls++;
        return config;
      }
    };
    const consumed = runInNewContext(
      transformed +
        `
${name}({})`,
      context
    );
    assert.equal(consumed, config);
    assert.equal(context.__sceneBenchConfiguration, consumed);
    assert.equal(calls, 1);
  }
  assert.throws(
    () => instrumentAgentConfiguration("function mountSeedWorldChatPanel() {}", true),
    /Missing timing anchor/
  );
});
