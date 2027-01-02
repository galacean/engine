import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import config from "../../../vite.config.mjs";
import { instrumentActivation, instrumentAgentConfiguration } from "./activation-instrumentation.mjs";
import { instrumentPreparationDiagnostics } from "./diagnostic-instrumentation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const require = createRequire(path.join(root, "world/package.json"));
const { createServer } = require("vite");
const variant = process.env.BENCH_VARIANT;
const out = process.env.BENCH_OUTPUT;
if (!["before", "after"].includes(variant) || !out) throw Error("Set BENCH_VARIANT=before|after and BENCH_OUTPUT");
const shared = process.env.BENCH_SHARED_SNAPSHOT
  ? JSON.parse(fs.readFileSync(process.env.BENCH_SHARED_SNAPSHOT, "utf8"))
  : {};
const baseline = process.env.BENCH_BASE_SNAPSHOT
  ? JSON.parse(fs.readFileSync(process.env.BENCH_BASE_SNAPSHOT, "utf8"))
  : undefined;
// The override table belongs to the shared snapshot. Current packages already contain the native sources.
const overrides = shared["packages/modify/native-overrides.json"];
if (overrides === undefined && Object.keys(shared).some((file) => file.startsWith("packages/modify/src/"))) {
  throw Error("Missing native overrides in legacy snapshot");
}
const replacements = new Map(JSON.parse(overrides ?? "[]").map(({ original, replacement }) => [original, replacement]));
const activationPaths = [
  "packages/runtime-editor/src/runtime-editor/runtime-editor.ts",
  "packages/runtime-editor/src/project/runtime-resource-projection.ts",
  "packages/runtime-editor/src/runtime-editor/scene/runtime-scene-projection.ts"
];
const paths = [
  ...activationPaths,
  // Prefab handles are handed from the projection to the native parser.
  "packages/loader/src/PrefabLoader.ts",
  "packages/loader/src/prefab/PrefabParser.ts",
  "packages/loader/src/prefab/PrefabResource.ts",
  "packages/loader/src/resource-deserialize/resources/parser/HierarchyParser.ts",
  "packages/loader/src/resource-deserialize/resources/parser/ParserContext.ts",
  "packages/loader/src/resource-deserialize/resources/parser/ReflectionParser.ts",
  "packages/project/src/runtime-editor/scene/runtime-project-compiler.ts",
  "packages/project/src/runtime-editor/project/runtime-project-edit.ts",
  "packages/project/src/runtime-editor/project/runtime-project-dependencies.ts",
  "packages/project/src/runtime-editor/project/runtime-project-persistence.ts",
  "packages/runtime-editor/src/runtime-editor/scene/runtime-scene-changes.ts",
  "packages/runtime-editor/src/runtime-editor/scene/runtime-scene-edit.ts",
  "packages/runtime-editor/src/project/runtime-project-history.ts",
  // Activation hands the session to the projection. Keep both sides and their script loaders together.
  "packages/runtime-editor/src/project/runtime-project-session.ts",
  "packages/runtime-editor/src/project/runtime-asset-changes.ts",
  "packages/runtime-editor/src/runtime-editor/scripts/runtime-engine-scripts.ts",
  "packages/runtime-editor/src/runtime-editor/scripts/runtime-project-scripts.ts",
  "packages/runtime-editor/src/runtime-editor/scripts/runtime-script-modules.ts",
  "packages/runtime-editor/src/runtime-editor/scripts/runtime-script-builder.ts",
  "packages/runtime-editor/src/runtime-editor/scripts/runtime-script-compiler.ts",
  "packages/world-planning/src/spatial/runtime/NativeWaterHost.ts",
  "packages/runtime-editor/src/runtime-editor/runtime-preparation-context.ts",
  "world/demos/seed-world/SeedWorldDemo.ts",
  "world/demos/seed-world/masonry/BuildingSceneInitialization.ts"
];
const frozen = new Map();
for (const file of paths) {
  // Historical loader implementations live under packages/modify. Freeze
  // those bytes under the native module ID, just like shared dependencies.
  if (variant === "before" && replacements.has(file)) {
    const replacement = replacements.get(file);
    const source = baseline?.[replacement] ?? shared[replacement];
    if (source === undefined) throw Error("Missing native replacement: " + replacement);
    frozen.set(path.join(root, file), source);
    continue;
  }
  if (variant === "before" && baseline && baseline[file] === undefined) continue;
  if (variant === "before" && !baseline) {
    try {
      execFileSync("git", ["cat-file", "-e", `HEAD:${file}`], { cwd: root, stdio: "ignore" });
    } catch {
      // A newly added implementation module has no HEAD counterpart.
      continue;
    }
  }
  const content =
    variant === "before"
      ? (baseline?.[file] ?? execFileSync("git", ["show", `HEAD:${file}`], { cwd: root, encoding: "utf8" }))
      : fs.readFileSync(path.join(root, file), "utf8");
  frozen.set(path.join(root, file), content);
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, variant + "-implementation.json"),
  JSON.stringify(Object.fromEntries([...frozen].map(([file, content]) => [path.relative(root, file), content])))
);
fs.writeFileSync(
  path.join(out, variant + "-source.json"),
  JSON.stringify(
    {
      variant,
      baselineSnapshot: process.env.BENCH_BASE_SNAPSHOT,
      sharedSnapshot: process.env.BENCH_SHARED_SNAPSHOT,
      head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
      files: Object.fromEntries(
        [...frozen].map(([file, content]) => [
          path.relative(root, file),
          createHash("sha256").update(content).digest("hex")
        ])
      )
    },
    null,
    2
  )
);
const activationFiles = activationPaths.map((file) => path.join(root, file));
const instrumented = instrumentActivation(...activationFiles.map((file) => frozen.get(file)));
const plugin = {
  name: "incremental-scene-benchmark",
  enforce: "pre",
  load(id) {
    const file = id.split("?")[0];
    const feature = frozen.get(file);
    if (feature !== undefined) return feature;
    // Keep the original module identity when reading legacy replacement bytes.
    const relative = path.relative(root, file);
    const code = shared[replacements.get(relative) ?? relative];
    const query = id.split("?")[1];
    if (query === "raw" && code !== undefined) return `export default ${JSON.stringify(code)};`;
    if (query) return;
    return code;
  },
  transform(code, id) {
    const file = id.split("?")[0];
    const index = activationFiles.indexOf(file);
    if (index !== -1) {
      if (code !== frozen.get(file)) throw Error("Unexpected activation source: " + file);
      code = instrumented[index];
    }
    if (process.env.BENCH_DIAGNOSTICS === "1") code = instrumentPreparationDiagnostics(code, file);
    if (file.endsWith("/SeedWorldDemo.ts")) {
      if (code.includes("__seedWorldOnDiagnosticHost")) return code;
      // Legacy fallback for BENCH_VARIANT=before snapshots predating __seedWorldOnDiagnosticHost.
      const anchor = "pickPreparation = new RuntimePickPreparation(engine);";
      if (!code.includes(anchor)) throw Error("Missing Seed World diagnostic anchor");
      return code.replace(
        anchor,
        "globalThis.__sceneBenchHost = {engine, get tools(){return tools}, get ready(){return ready}};" + anchor
      );
    }
    if (file.endsWith("/SeedWorldChatPanel.ts")) return instrumentAgentConfiguration(code, true);
    if (file.endsWith("/SeedWorldChatAgentRuntime.ts")) return instrumentAgentConfiguration(code, false);
    if (file.endsWith("/runtime-editor.ts")) {
      code = code.replace(
        "preparationViews?.current(draft!)",
        "globalThis.__sceneBenchCall('prepare.context',()=>preparationViews?.current(draft!))"
      );
      code = code.replace(
        "context.affected(registration.dependencies)",
        "globalThis.__sceneBenchCall('prepare.selection.'+registration.name,()=>context.affected(registration.dependencies))"
      );
      const parts = [
        [
          code.includes("await prepare(edit, preparationSignal, context)")
            ? "await prepare(edit, preparationSignal, context)"
            : "await prepare(edit, preparationSignal)",
          "prepare.extension"
        ],
        ["this.project.compileScripts(scripts, operationSignal, false, draft!.preview())", "prepare.compileScripts"],
        ["draft!.refreshDependencies(true)", "prepare.dependencies"],
        ["compileProjectResourcesAsync(preview, () => checkpoint(preparationSignal))", "prepare.compileResources"],
        ["draft!.finish()", "prepare.finish"]
      ];
      for (const [expression, name] of parts) {
        if (!code.includes(expression)) throw Error("Missing timing anchor: " + name);
        const awaited = expression.startsWith("await ");
        const call = awaited ? expression.slice(6) : expression;
        code = code.replace(
          expression,
          `${awaited ? "await " : ""}globalThis.__sceneBenchCall('${name}', () => ${call})`
        );
      }
      return (
        code +
        `
      {const register=RuntimeEditor.prototype.registerPreparation;
       const indices=new WeakMap();
       RuntimeEditor.prototype.registerPreparation=function(prepare,scope){
         const index=indices.get(this)||0;indices.set(this,index+1);
         const name=scope?.name||['native-water','planning-water','planning-validation','building-initialization'][index]||String(index);
         const wrapped=(...args)=>globalThis.__sceneBenchCall('prepare.extension.'+name,()=>prepare(...args));
         return register.call(this,wrapped,scope);
       };}
      {const begin=RuntimeEditor.prototype.beginEdit; RuntimeEditor.prototype.beginEdit=function(...args){
        const edit=begin.apply(this,args);
        for(const key of ['prepare','commit','activate']){const fn=edit[key];edit[key]=function(...args){return globalThis.__sceneBenchCall('native.'+key,()=>fn.apply(this,args))}}
        return edit;
      }}
    `
      );
    }
    if (file.endsWith("/runtime-project-session.ts")) {
      for (const key of ["before", "apply", "finish", "after"]) {
        const expression =
          key === "before"
            ? "participant.before(operation)"
            : key === "finish"
              ? "participant.finish?.()"
              : `participant.${key}${key === "apply" ? "?." : ""}(operation)`;
        if (!code.includes(expression)) throw Error("Missing host phase " + key);
        code = code.replace(expression, `globalThis.__sceneBenchCall('host.${key}',()=>${expression})`);
      }
      return (
        code +
        `
        for(const key of ['publish','validateCandidate','withDependencies','resources','historyPatch']){const fn=RuntimeProjectSession.prototype[key];if(fn)RuntimeProjectSession.prototype[key]=function(...args){return globalThis.__sceneBenchCall('project.'+key,()=>fn.apply(this,args))}}
      `
      );
    }
    if (file.endsWith("/runtime-preparation-context.ts")) {
      code = code.replace(
        "new RuntimePreparationScene(content)",
        "globalThis.__sceneBenchCall('prepare.view.parse',()=>new RuntimePreparationScene(content))"
      );
      return code;
    }
    if (file.endsWith("/runtime-edit-work.ts"))
      return (
        code +
        `
      {const factory=runtimeEditWork;runtimeEditWork=function(...args){const checkpoint=factory(...args);return function(...args){const result=checkpoint(...args);return result?globalThis.__sceneBenchCall('scheduler.yield',()=>result):result}}}
    `
      );
    if (file.endsWith("/runtime-scene-projection.ts")) {
      const anchor = "const changes = prepared?.changes;";
      const incremental = code.includes(anchor);
      if (incremental) {
        if (!code.includes(anchor)) throw Error("Missing incremental path anchor");
        code = code.replace(
          anchor,
          anchor +
            "globalThis.__sceneBenchMode?.(prepared ? 'incremental' : 'full', changes ? {entities:changes.entities.size,components:changes.components.size} : undefined, {hadPlan:!!candidate,baselineMatched:candidate?.baseline===this.records,recovery:this.needsResync});"
        );
      }
      code = code.replace(
        /new RuntimeSceneRecords\(source, runtime(?:, this.records, journal)?\)/g,
        (expression) => `globalThis.__sceneBenchCall('projection.indexes',()=>${expression})`
      );
      code = code.replace(
        /new RuntimeSceneChanges\(this.records, records(?:, journal)?\)/g,
        (expression) => `globalThis.__sceneBenchCall('projection.netChanges',()=>${expression})`
      );
      return (
        code +
        `
        for(const key of ['validate','prepare','apply','bindingsUnchanged']){const fn=RuntimeSceneProjection.prototype[key];if(fn)RuntimeSceneProjection.prototype[key]=function(...args){
          ${!incremental ? "if(key==='apply')globalThis.__sceneBenchMode?.('full');" : ""}
          return globalThis.__sceneBenchCall('projection.'+key,()=>{const result=fn.apply(this,args);if(key==='prepare')globalThis.__sceneBenchPlan?.({journal:!!args[2],baseMatched:args[2]?.before===this.appliedSceneContent,targetMatched:args[2]?.after===args[0].contents[this.path],eligible:this.preparations.has(result),recovery:this.needsResync});if(key==='bindingsUnchanged')globalThis.__sceneBenchGuard?.(result);return result;});
        }}
      `
      );
    }
    return code;
  }
};
const server = {
  ...config.server,
  open: false,
  port: Number(process.env.BENCH_PORT),
  strictPort: true,
  watch: null,
  hmr: false
};

// The smoke test exercises both frozen source graphs without listening on a port.
export { plugin };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const vite = await createServer({
    ...config,
    configFile: false,
    // The deferred checker runs in a Worker, outside the HTML entry graph.
    // Discover its dependencies up front so Vite never reloads a live session.
    optimizeDeps: {
      ...config.optimizeDeps,
      entries: ["world/demos/seed-world/index.html", "packages/ai-chat/src/ai-chat/agent-script-checker.ts"]
    },
    worker: {
      ...config.worker,
      plugins: [{ name: "benchmark-worker-source", enforce: "pre", load: plugin.load }, ...config.worker.plugins]
    },
    plugins: [plugin, ...config.plugins],
    cacheDir: path.join(out, "vite-" + variant),
    server
  });
  // Older Vite releases ignore watch:null. Frozen trials must not invalidate
  // module URLs when another checkout task edits a watched source file.
  await vite.watcher.close();
  await vite.listen();
  vite.printUrls();
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, async () => {
      await vite.close();
      process.exit(0);
    });
}
