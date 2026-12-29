import { afterEach, expect, it, vi } from "vitest";
import {
  AgentNativeFiles,
  collectActiveReadContents,
  collectActiveReadPaths,
  nativeFileTraceInput
} from "../src/ai-chat/agent-native-files";
import { formatSystemInjection } from "../src/ai-chat/agent-protocol";
import { createAgentProjectFiles } from "../src/ai-chat/agent-project-files";
import { compileProjectGlob } from "@galacean/engine-project/project-files/project-glob.ts";
import { VirtualProjectFiles } from "@galacean/engine-project/project-files/virtual-project-files.ts";
import type { AgentEditTransaction } from "../src/ai-chat/agent-types";
import { TestWorker } from "../../project/tests/TestRegexWorker";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture(initial = "before", hooks: Partial<AgentEditTransaction> = {}) {
  const data: Record<string, string> = { "notes.md": initial };
  const provider = { paths: () => Object.keys(data), read: (path: string) => data[path] };
  const artifacts: string[] = [];
  const discard = vi.fn();
  const beginEdit = () => {
    const draft = { ...data };
    return {
      tools: [],
      hasChanges: () => true,
      documents: {
        read: async (path: string) => draft[path],
        write: async (path: string, text: string) => {
          draft[path] = text;
        },
        delete: async (path: string) => {
          delete draft[path];
        }
      },
      prepare() {},
      commit() {
        for (const path of Object.keys(data)) delete data[path];
        Object.assign(data, draft);
        return { transactionId: "tx" };
      },
      discard,
      ...hooks
    };
  };
  const api = new AgentNativeFiles(
    () => new VirtualProjectFiles([provider]),
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [], beginEdit }),
    new Map(),
    (content) => {
      artifacts.push(content);
      return ".ai/outputs/result.json";
    }
  );
  const call = (name: Parameters<typeof api.execute>[0], input: Record<string, unknown>) =>
    api.execute(name, input, "call", new AbortController().signal);
  return { api, call, data, provider, artifacts, discard };
}
it("reconstructs long lines using only the continuation cursor shown to the model", async () => {
  const original = "a".repeat(1999) + "🌱" + "b".repeat(3100);
  const f = fixture(original);
  let cursor = { offset: 1, column: 1 }, reconstructed = "", pages = 0;
  while (true) {
    const outcome = await f.call("read", { file_path: "notes.md", ...cursor });
    expect(outcome.result.ok).toBe(true);
    reconstructed += outcome.content.match(/^1: (.*)$/m)![1];
    const next = outcome.content.match(/Continue with read offset=(\d+) column=(\d+)\./);
    pages++;
    if (!next) break;
    expect(pages).toBeLessThan(4);
    expect(Number(next[2])).toBeGreaterThan(cursor.column);
    cursor = { offset: Number(next[1]), column: Number(next[2]) };
  }
  expect(pages).toBe(3);
  expect(reconstructed).toBe(original);
});
it("retains a committed edit when full trace details exceed their display budget", async () => {
  const f = fixture("a".repeat(70000));
  await f.call("read", { file_path: "notes.md" });
  const result = await f.call("edit", { file_path: "notes.md", old_string: "a", new_string: "b", replace_all: true });
  expect(result).toMatchObject({
    result: { ok: true, value: { outputFile: ".ai/outputs/result.json" } },
    receipt: { status: "committed" }
  });
  expect(f.data["notes.md"]).toBe("b".repeat(70000));
  expect(JSON.parse(f.artifacts[0])).toMatchObject({ before: "a".repeat(70000), after: "b".repeat(70000) });
  expect(nativeFileTraceInput({ content: "a".repeat(70000) })).toMatchObject({
    content: { truncated: true, characters: 70000 }
  });
});
it("distinguishes prepare rejection, uncertain publication and post-commit activation failure", async () => {
  const rejected = fixture("before", {
    prepare() {
      throw new Error("invalid");
    }
  });
  expect(await rejected.call("write", { file_path: "new.md", content: "new" })).toMatchObject({
    result: { ok: false },
    receipt: { status: "aborted", draftRolledBack: true }
  });
  expect(rejected.data["new.md"]).toBeUndefined();
  expect(rejected.discard).toHaveBeenCalledOnce();
  let dirty = false;
  const unreadFailure = fixture("before", {
    hasChanges: () => dirty,
    documents: {
      read: async (path: string) => (path === "notes.md" ? "before" : undefined),
      write: async () => {
        dirty = true;
      },
      delete: async () => {
        dirty = true;
      }
    }
  });
  expect(await unreadFailure.call("edit", { file_path: "notes.md", old_string: "before", new_string: "after" })).toMatchObject({
    result: { ok: false },
    receipt: { status: "aborted", draftRolledBack: false }
  });
  const uncertain = fixture("before", {
    commit() {
      throw new Error("publication interrupted");
    }
  });
  expect(await uncertain.call("delete", { file_path: "notes.md" })).toMatchObject({
    result: { ok: false },
    receipt: { status: "publication_failed" }
  });
  expect(uncertain.discard).not.toHaveBeenCalled();
  const activated = fixture("before", {
    activate() {
      throw new Error("runtime failed");
    }
  });
  expect(await activated.call("delete", { file_path: "notes.md" })).toMatchObject({
    result: { ok: true },
    receipt: { status: "committed", runtimeErrors: ["runtime failed"] }
  });
  expect(activated.data["notes.md"]).toBeUndefined();
});
it("does not bless a file version changed during a read", async () => {
  const f = fixture();
  const provider = {
    ...f.provider,
    open: async () => ({
      kind: "text" as const,
      chunks: (async function* () {
        yield "before";
        f.data["notes.md"] = "changed";
      })()
    })
  };
  // The observation must match the bytes captured before opening the stream.
  const observations = new Map<string, string>();
  const observed = new AgentNativeFiles(
    () => new VirtualProjectFiles([provider]),
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
    observations,
    () => "unused"
  );
  expect(
    (await observed.execute("read", { file_path: "notes.md" }, "r", new AbortController().signal)).content
  ).toContain("before");
  expect(observations.has("notes.md")).toBe(false);
});
it("uses directory-relative glob patterns and excludes VCS before content loading", async () => {
  vi.stubGlobal("Worker", TestWorker);
  const opened: string[] = [];
  const values = {
    "src/nested/a.ts": "needle",
    "src/b.js": "needle",
    "src/.git/config": "needle",
    "src/c.txt": "needle"
  };
  const files = new VirtualProjectFiles([
    {
      paths: () => Object.keys(values),
      read: (path) => {
        opened.push(path);
        return values[path as keyof typeof values];
      }
    }
  ]);
  const api = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
    new Map(),
    () => "unused"
  );
  const signal = new AbortController().signal;
  const grep = await api.execute("grep", { path: "src", pattern: "needle", include: "**/*.{ts,js}" }, "grep", signal);
  expect(grep.content).toContain("src/nested/a.ts");
  expect(grep.content).toContain("src/b.js");
  expect(opened).toEqual(["src/nested/a.ts", "src/b.js"]);
  expect((await api.execute("glob", { path: "src", pattern: "**/*.{ts,js}" }, "glob", signal)).content).toBe(
    "src/b.js\nsrc/nested/a.ts"
  );
});
it.each([
  ["*.ts", "a/b.ts", true],
  ["src/**/*.ts", "src/a.ts", true],
  ["src/**/*.ts", "src/a/b.ts", true],
  ["*.{js,ts}", "a.ts", true],
  ["file[0-9].?s", "file3.ts", true],
  ["file[!0-9].ts", "filea.ts", true],
  ["src/*.ts", "src/nested/a.ts", false],
  ["*.js", "test.ts", false]
] as const)("matches %s against %s", (pattern, path, expected) =>
  expect(compileProjectGlob(pattern)(path)).toBe(expected)
);


it.each(["success", "prepare", "commit", "activate", "discard"] as const)(
  "completes the transaction after %s, including failed discard", async phase => {
    let owned = false;
    const complete = vi.fn(() => { owned = false; });
    const f = fixture("before", {
      prepare() { owned = true; if (phase === "prepare" || phase === "discard") throw Error("prepare failed"); },
      ...(phase === "commit" ? {commit() { throw Error("commit failed"); }} : {}),
      activate() { if (phase === "activate") throw Error("activate failed"); },
      ...(phase === "discard" ? {discard() { throw Error("discard failed"); }} : {}),
      complete
    });
    const result = await f.call("delete", {file_path: "notes.md"});
    expect(owned).toBe(false);
    expect(complete).toHaveBeenCalledOnce();
    expect(result.receipt?.status).toBe(phase === "commit" ? "publication_failed"
      : phase === "prepare" || phase === "discard" ? "aborted" : "committed");
    if (phase === "activate") expect(result.receipt?.runtimeErrors).toEqual(["activate failed"]);
    if (phase === "discard") expect(result.content).toContain("prepare failed; Edit discard failed: discard failed");
  }
);

it("reports cleanup failure without concealing activation failure or losing a commit", async () => {
  const f = fixture("before", {
    activate() { throw Error("activate failed"); },
    complete() { throw Error("release failed"); }
  });
  const result = await f.call("delete", {file_path: "notes.md"});
  expect(result).toMatchObject({result: {ok: true}, receipt: {status: "committed", transactionId: "tx",
    runtimeErrors: ["activate failed", "Edit resource cleanup failed: release failed"]}});
  expect(result.content).toContain("release failed");
  expect(f.data["notes.md"]).toBeUndefined();
  expect(f.discard).not.toHaveBeenCalled();
});

it("preserves uncertain publication and cleanup errors together", async () => {
  const f = fixture("before", {
    commit() { throw Error("commit failed"); },
    complete() { throw Error("release failed"); }
  });
  const result = await f.call("delete", {file_path: "notes.md"});
  expect(result).toMatchObject({result: {ok: false}, receipt: {status: "publication_failed"}});
  expect(result.content).toContain("commit failed; Edit resource cleanup failed: release failed");
  expect(f.discard).not.toHaveBeenCalled();
});

it("cleans up a transaction that does not expose document tools", async () => {
  const complete = vi.fn();
  const f = fixture("before", {documents: undefined, complete});
  expect(await f.call("delete", {file_path: "notes.md"})).toMatchObject({result: {ok: false}});
  expect(f.discard).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledOnce();
});

it("auto-inlines transitive small declaration dependencies once across parallel and subsequent reads, and re-inlines after compaction", async () => {
  const modules = [
    { id: "declare/world/common/Ref.d.ts", source: "export type Ref = { id: string };", imports: [] },
    { id: "declare/world/common/Anchor.d.ts", source: 'import type { Ref } from "./Ref";\nexport type Anchor = { ref: Ref };', imports: ["declare/world/common/Ref.d.ts"] },
    { id: "declare/world/common/Target.d.ts", source: 'import type { Anchor } from "./Anchor";\nexport type Target = { anchor: Anchor };', imports: ["declare/world/common/Anchor.d.ts"] },
    { id: "declare/world/tools/a.d.ts", source: 'import type { Target } from "../common/Target";\nexport function a(t: Target): void;', imports: ["declare/world/common/Target.d.ts"] },
    { id: "declare/world/tools/b.d.ts", source: 'import type { Target } from "../common/Target";\nexport function b(t: Target): void;', imports: ["declare/world/common/Target.d.ts"] }
  ];
  const catalog = { entries: [], modules };
  const projectFiles = createAgentProjectFiles(catalog);
  let activeClaimed = new Set<string>();
  const api = new AgentNativeFiles(
    () => projectFiles,
    () => ({ scriptApi: catalog, toolNames: [] }),
    new Map(),
    () => "unused",
    60_000,
    () => activeClaimed
  );
  const signal = new AbortController().signal;

  // Parallel batch reading A and B that both depend on Target -> Anchor -> Ref:
  const [readA, readB] = await Promise.all([
    api.execute("read", { file_path: "declare/editor/world/tools/a.d.ts" }, "a", signal),
    api.execute("read", { file_path: "declare/editor/world/tools/b.d.ts" }, "b", signal)
  ]);
  const combined = `${readA.content}\n${readB.content}`;
  expect(combined.match(/<dependency path="declare\/editor\/world\/common\/Target\.d\.ts">/g)).toHaveLength(1);
  expect(combined.match(/<dependency path="declare\/editor\/world\/common\/Anchor\.d\.ts">/g)).toHaveLength(1);
  expect(combined.match(/<dependency path="declare\/editor\/world\/common\/Ref\.d\.ts">/g)).toHaveLength(1);

  // Subsequent turn retains active transcript tool replies -> reading B again does not re-inline Target/Anchor/Ref:
  activeClaimed = collectActiveReadPaths([
    { role: "tool", toolCallId: "a", content: readA.content },
    { role: "tool", toolCallId: "b", content: readB.content }
  ]);
  const readBAgain = await api.execute("read", { file_path: "declare/editor/world/tools/b.d.ts" }, "b2", signal);
  expect(readBAgain.content).not.toContain("<dependency ");

  // After compaction removes the old tool messages from active transcript -> dependencies are inlined fresh:
  activeClaimed = collectActiveReadPaths([{ role: "user", content: "compacted summary" }]);
  const readAfterCompaction = await api.execute("read", { file_path: "declare/editor/world/tools/b.d.ts" }, "b3", signal);
  expect(readAfterCompaction.content).toContain('<dependency path="declare/editor/world/common/Target.d.ts">');
  expect(readAfterCompaction.content).toContain('<dependency path="declare/editor/world/common/Ref.d.ts">');
});

it("auto-inlines relative imports for declare/editor declarations and deduplicates parallel reads", async () => {
  const runtimeProvider = {
    paths: () => [
      "declare/editor/custom/Leaf.d.ts",
      "declare/editor/custom/Mid.d.ts",
      "declare/editor/custom/EntryA.d.ts",
      "declare/editor/custom/EntryB.d.ts",
      "declare/editor/custom/physics/index.d.ts"
    ],
    read: (path: string) =>
      ({
        "declare/editor/custom/Leaf.d.ts": "export interface Leaf { value: number; }\n",
        "declare/editor/custom/Mid.d.ts": 'import type { Leaf } from "./Leaf";\nexport interface Mid { leaf: Leaf; }\n',
        "declare/editor/custom/physics/index.d.ts": "export interface ColliderShape {}\n",
        "declare/editor/custom/EntryA.d.ts":
          'import { Mid } from "./Mid";\nimport { ColliderShape } from "./physics";\nexport type Maker = typeof import("./Leaf");\nexport interface EntryA { mid: Mid; shape: ColliderShape; }\n',
        "declare/editor/custom/EntryB.d.ts": 'export * from "./Mid";\nexport interface EntryB { id: string; }\n'
      })[path]
  };
  const projectFiles = createAgentProjectFiles({ entries: [], modules: [] }, [runtimeProvider]);
  const claimed = new Set<string>();
  const api = new AgentNativeFiles(
    () => projectFiles,
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
    new Map(),
    () => "unused",
    60_000,
    () => claimed
  );
  const signal = new AbortController().signal;
  const [readA, readB] = await Promise.all([
    api.execute("read", { file_path: "declare/editor/custom/EntryA.d.ts" }, "ea", signal),
    api.execute("read", { file_path: "declare/editor/custom/EntryB.d.ts" }, "eb", signal)
  ]);
  const combined = `${readA.content}\n${readB.content}`;
  expect(combined.match(/<dependency path="declare\/editor\/custom\/Mid\.d\.ts">/g)).toHaveLength(1);
  expect(combined.match(/<dependency path="declare\/editor\/custom\/Leaf\.d\.ts">/g)).toHaveLength(1);
  expect(combined.match(/<dependency path="declare\/editor\/custom\/physics\/index\.d\.ts">/g)).toHaveLength(1);
});

it("inlines 13KB dependencies under the 16KB cap and reports omitted dependencies for oversized or paginated declarations", async () => {
  const mediumSource = Array.from({ length: 260 }, (_, i) => `export type M${i} = ${i}; // padding line for 13kb`).join("\n");
  expect(new TextEncoder().encode(mediumSource).byteLength).toBeGreaterThan(12 * 1024);
  expect(new TextEncoder().encode(mediumSource).byteLength).toBeLessThan(14 * 1024);
  const oversizedDep = Array.from({ length: 420 }, (_, i) => `export type Big${i} = ${i}; // padding line`).join("\n");
  const paginatedRoot = Array.from({ length: 360 }, (_, i) =>
    i === 0 ? 'import type { Medium } from "../native/medium";' : `export const k${i}: number;`
  ).join("\n");
  const modules = [
    { id: "declare/native/medium.d.ts", source: mediumSource, imports: [] },
    { id: "declare/native/oversized.d.ts", source: oversizedDep, imports: [] },
    { id: "declare/native/api.d.ts", source: 'import "./medium";\nexport interface Api {}', imports: ["declare/native/medium.d.ts"] },
    { id: "declare/world/tools/bigDepUser.d.ts", source: 'import "../../native/oversized";\nexport function u(): void;', imports: ["declare/native/oversized.d.ts"] },
    { id: "declare/world/tools/paginatedTool.d.ts", source: paginatedRoot, imports: ["declare/native/medium.d.ts"] }
  ];
  const catalog = { entries: [], modules };
  const projectFiles = createAgentProjectFiles(catalog);
  const freshApi = () =>
    new AgentNativeFiles(
      () => projectFiles,
      () => ({ scriptApi: catalog, toolNames: [] }),
      new Map(),
      () => "unused"
    );
  const signal = new AbortController().signal;

  const apiRead = await freshApi().execute("read", { file_path: "declare/editor/native/api.d.ts" }, "n1", signal);
  expect(apiRead.content).toContain('<dependency path="declare/editor/native/medium.d.ts">');
  expect(apiRead.result).toMatchObject({ ok: true, value: { inlinedDependencies: ["declare/editor/native/medium.d.ts"] } });

  const bigDepRead = await freshApi().execute("read", { file_path: "declare/editor/world/tools/bigDepUser.d.ts" }, "n2", signal);
  expect(bigDepRead.content).toContain("<omitted_dependencies>");
  expect(bigDepRead.content).toContain("declare/editor/native/oversized.d.ts");
  expect(bigDepRead.content).toContain("size");

  const paginatedRead = await freshApi().execute("read", { file_path: "declare/editor/world/tools/paginatedTool.d.ts" }, "n3", signal);
  expect(paginatedRead.content).toContain("<omitted_dependencies>");
  expect(paginatedRead.content).toContain("declare/editor/native/medium.d.ts");
  expect(paginatedRead.content).toContain("paginated");
});

it("keeps structured omittedDependencies aligned with rendered lines when trimmed by byte budget", async () => {
  const longNameSuffix = "q".repeat(28);
  const filler = (prefix: string, lines: number) =>
    Array.from({ length: lines }, (_, i) => `export type ${prefix}_${i} = "${"x".repeat(48)}";`).join("\n");
  const rootSource =
    `// ${"p".repeat(44)}\n` +
    'import "./bigInlined";\nimport "./midInlined";\n' +
    Array.from({ length: 12 }, (_, i) => `import "./huge${i}${longNameSuffix}";`).join("\n") +
    "\n" +
    filler("R", 158);
  const modules = [
    { id: "declare/native/bigInlined.d.ts", source: filler("INL", 190), imports: [] },
    { id: "declare/native/midInlined.d.ts", source: filler("MID", 45), imports: [] },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `declare/native/huge${i}${longNameSuffix}.d.ts`,
      source: filler(`H${i}`, 250),
      imports: []
    })),
    {
      id: "declare/native/root.d.ts",
      source: rootSource,
      imports: [
        "declare/native/bigInlined.d.ts",
        "declare/native/midInlined.d.ts",
        ...Array.from({ length: 12 }, (_, i) => `declare/native/huge${i}${longNameSuffix}.d.ts`)
      ]
    }
  ];
  const catalog = { entries: [], modules };
  const projectFiles = createAgentProjectFiles(catalog);
  const api = new AgentNativeFiles(
    () => projectFiles,
    () => ({ scriptApi: catalog, toolNames: [] }),
    new Map(),
    () => "unused"
  );
  const outcome = await api.execute("read", { file_path: "declare/editor/native/root.d.ts" }, "n4", new AbortController().signal);
  const omittedBlock = outcome.content.match(/<omitted_dependencies>([\s\S]*?)<\/omitted_dependencies>/)?.[1] ?? "";
  const renderedPaths = omittedBlock
    .trim()
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).split(" ", 1)[0]);
  const structuredOmitted = (outcome.result as { ok: true; value: { omittedDependencies?: string[] } }).value.omittedDependencies ?? [];
  expect(renderedPaths.length).toBeGreaterThan(0);
  expect(renderedPaths.length).toBeLessThan(12);
  expect(structuredOmitted).toEqual(renderedPaths);
  expect(Buffer.byteLength(outcome.content, "utf8")).toBeLessThan(32 * 1024);
  expect(omittedBlock).toContain(`(+${12 - renderedPaths.length} more omitted dependencies)`);
});

it("caches declare/editor relative import resolution and uses a single snapshot per read without regex stalls", async () => {
  const runtimeProvider = {
    paths: () => [
      "declare/editor/custom/Leaf.d.ts",
      "declare/editor/custom/BigClass.d.ts"
    ],
    read: (path: string) =>
      ({
        "declare/editor/custom/Leaf.d.ts": "export interface Leaf { id: number; }\n",
        "declare/editor/custom/BigClass.d.ts":
          'import type { Leaf } from "./Leaf";\n' +
          Array.from({ length: 40 }, (_, i) => `export declare class Entity${i} {\n  value: number;\n  method(x: Leaf): void;\n}`).join("\n")
      })[path]
  };
  const projectFiles = createAgentProjectFiles({ entries: [], modules: [] }, [runtimeProvider]);
  const snapshotSpy = vi.spyOn(projectFiles, "snapshot");
  const freshApi = () =>
    new AgentNativeFiles(
      () => projectFiles,
      () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
      new Map(),
      () => "unused"
    );
  const signal = new AbortController().signal;

  const first = await freshApi().execute("read", { file_path: "declare/editor/custom/BigClass.d.ts" }, "c1", signal);
  const snapshotsAfterFirst = snapshotSpy.mock.calls.length;
  expect(first.content).toContain('<dependency path="declare/editor/custom/Leaf.d.ts">');
  // One snapshot inside readAgentFile + one snapshot inside AgentNativeFiles.execute("read")
  expect(snapshotsAfterFirst).toBeLessThanOrEqual(3);

  const second = await freshApi().execute("read", { file_path: "declare/editor/custom/BigClass.d.ts" }, "c2", signal);
  expect(second.content).toContain('<dependency path="declare/editor/custom/Leaf.d.ts">');
  expect(snapshotSpy.mock.calls.length - snapshotsAfterFirst).toBeLessThanOrEqual(3);
});

it("does not auto-inline dependencies for declare/engine declarations and blocks barrel fan-out or skipped-parent leaks under declare/editor", async () => {
  const huge = Array.from({ length: 300 }, (_, i) => `export type Huge${i} = "${"x".repeat(60)}";`).join("\n");
  const runtimeProvider = {
    paths: () => [
      "declare/engine/pkg/types/PointLight.d.ts",
      "declare/engine/pkg/types/Light.d.ts",
      "declare/editor/custom/Root.d.ts",
      "declare/editor/custom/Good.d.ts",
      "declare/editor/custom/Huge.d.ts",
      "declare/editor/custom/HugeChild.d.ts",
      "declare/editor/custom/barrel/index.d.ts",
      "declare/editor/custom/barrel/Noise.d.ts"
    ],
    read: (path: string) =>
      ({
        "declare/engine/pkg/types/PointLight.d.ts":
          'import { Light } from "./Light";\nexport declare class PointLight extends Light {}\n',
        "declare/engine/pkg/types/Light.d.ts": "export declare class Light { intensity: number; }\n",
        "declare/editor/custom/Root.d.ts":
          'import { Noise } from "./barrel";\nimport { Huge } from "./Huge";\nimport { Good } from "./Good";\nexport interface Root { good: Good; }\n',
        "declare/editor/custom/Good.d.ts": "export interface Good { ok: true; }\n",
        "declare/editor/custom/Huge.d.ts": `import { HugeChild } from "./HugeChild";\n${huge}\nexport interface Huge { c: HugeChild; }\n`,
        "declare/editor/custom/HugeChild.d.ts": "export interface HugeChild {}\n",
        "declare/editor/custom/barrel/index.d.ts": 'export * from "./Noise";\n',
        "declare/editor/custom/barrel/Noise.d.ts": "export interface Noise {}\n"
      })[path]
  };
  const projectFiles = createAgentProjectFiles({ entries: [], modules: [] }, [runtimeProvider]);
  const api = new AgentNativeFiles(
    () => projectFiles,
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
    new Map(),
    () => "unused"
  );
  const signal = new AbortController().signal;

  // declare/engine/** returns the requested file directly without auto-inlining
  const engineRes = await api.execute("read", { file_path: "declare/engine/pkg/types/PointLight.d.ts" }, "e1", signal);
  expect(engineRes.content).toContain("export declare class PointLight extends Light");
  expect(engineRes.content).not.toContain("<dependency ");
  expect(engineRes.content).not.toContain("<omitted_dependencies>");

  // declare/editor/** inlines Good.d.ts, skips oversized Huge.d.ts without leaking HugeChild.d.ts, and does not fan out barrel/index.d.ts to Noise.d.ts
  const editorRes = await api.execute("read", { file_path: "declare/editor/custom/Root.d.ts" }, "e2", signal);
  expect(editorRes.content).toContain('<dependency path="declare/editor/custom/Good.d.ts">');
  expect(editorRes.content).toContain("declare/editor/custom/Huge.d.ts");
  expect(editorRes.content).not.toContain("HugeChild.d.ts");
  expect(editorRes.content).not.toContain("Noise.d.ts");
});

it("does not classify tail-slice reads (offset > 1) as complete active declaration reads", () => {
  const claimed = collectActiveReadPaths([
    {
      role: "tool",
      toolCallId: "tail",
      content: "<path>declare/editor/custom/TailOnly.d.ts</path>\n<type>file</type>\n<content>\n30: export interface Tail {}\n</content>"
    },
    {
      role: "tool",
      toolCallId: "full",
      content: "<path>declare/editor/custom/Full.d.ts</path>\n<type>file</type>\n<content>\n1: export interface Full {}\n</content>"
    }
  ]);
  expect(claimed.has("declare/editor/custom/TailOnly.d.ts")).toBe(false);
  expect(claimed.has("declare/editor/custom/Full.d.ts")).toBe(true);
});

it("deduplicates repeated full reads of unchanged skills/ and declare/ files already present in active context", async () => {
  let declText = "export interface Demo { value: number; }";
  const provider = {
    paths: () => ["skills/demo/SKILL.md", "declare/editor/custom/Demo.d.ts", "Notes/editable.md"],
    read: (p: string) =>
      ({
        "skills/demo/SKILL.md": "# Demo Skill\nBody text",
        "declare/editor/custom/Demo.d.ts": declText,
        "Notes/editable.md": "line1\nline2"
      })[p]
  };
  const files = createAgentProjectFiles({ entries: [], modules: [] }, [provider]);
  const activeContents = new Map<string, string>([
    ["skills/demo/SKILL.md", "1: # Demo Skill\n2: Body text"],
    ["declare/editor/custom/Demo.d.ts", "1: export interface Demo { value: number; }"],
    ["Notes/editable.md", "1: line1\n2: line2"]
  ]);
  const api = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
    new Map(),
    () => ".ai/outputs/out.txt",
    60_000,
    () => new Set(activeContents.keys()),
    () => activeContents
  );
  const signal = new AbortController().signal;

  const dupSkill = await api.execute("read", { file_path: "skills/demo/SKILL.md" }, "d1", signal);
  expect(dupSkill.content).toContain("Already present at the time of this read");
  expect(dupSkill.result).toMatchObject({ ok: true, value: { path: "skills/demo/SKILL.md", deduplicated: true } });

  const dupDecl = await api.execute("read", { file_path: "declare/editor/custom/Demo.d.ts" }, "d2", signal);
  expect(dupDecl.content).toContain("Already present at the time of this read");

  // When underlying declaration content changes, re-read returns the fresh updated content instead of deduplicating.
  declText = "export interface Demo { value: number; nextField: string; }";
  const updatedDecl = await api.execute("read", { file_path: "declare/editor/custom/Demo.d.ts" }, "d2b", signal);
  expect(updatedDecl.content).toContain("nextField: string");
  expect(updatedDecl.content).not.toContain("Already present at the time of this read");

  // Paginated reads (offset > 1) and mutable project files still return real file content.
  const offsetSkill = await api.execute("read", { file_path: "skills/demo/SKILL.md", offset: 2 }, "d3", signal);
  expect(offsetSkill.content).toContain("2: Body text");

  const editable = await api.execute("read", { file_path: "Notes/editable.md" }, "d4", signal);
  expect(editable.content).toContain("1: line1");
});

it("returns a paginated declaration when only its unread tail changed", async () => {
  const apiPath = "declare/editor/native/api.d.ts";
  const sourcePath = "declare/editor/native/source.d.ts";
  const prefix = Array.from({ length: 392 }, (_, i) => `export type L${i + 1} = ${i + 1};`).join("\n");
  let source = `${prefix}\nexport type Tail = "before";`;
  const definitions = { scriptApi: { entries: [], modules: [] }, toolNames: [] };
  const files = createAgentProjectFiles(definitions.scriptApi, [
    {
      paths: () => [apiPath, sourcePath],
      read: (path) => (path === apiPath ? 'import "./source";' : source)
    }
  ]);
  let active = new Map<string, string>();
  const tools = new AgentNativeFiles(
    () => files,
    () => definitions,
    new Map(),
    () => "unused",
    60_000,
    () => new Set(),
    () => active
  );
  const signal = new AbortController().signal;
  const first = await tools.execute("read", { file_path: apiPath }, "api", signal);
  active = collectActiveReadContents([{ role: "tool", toolCallId: "api", content: first.content }]);
  expect(active.get(sourcePath)).toContain('393: export type Tail = "before";');

  source = `${prefix}\nexport type Tail = "after";`;
  const direct = await tools.execute("read", { file_path: sourcePath }, "source", signal);
  expect(direct.content).toContain("1: export type L1 = 1;");
  expect(direct.content).toContain("Continue with read offset=");
  expect(direct.content).not.toContain("Already present at the time of this read");
  const tail = await tools.execute("read", { file_path: sourcePath, offset: 393 }, "tail", signal);
  expect(tail.content).toContain('393: export type Tail = "after";');
  const parent = await tools.execute("read", { file_path: apiPath }, "api-again", signal);
  expect(parent.content).toContain("Already present at the time of this read");
  expect(parent.content).toContain('393: export type Tail = "after";');
});

it("invalidates active read contents and paths after a capabilities_changed system injection", () => {
  const messages = [
    {
      role: "tool" as const,
      toolCallId: "r1",
      content: "<path>declare/editor/custom/Api.d.ts</path>\n<type>file</type>\n<content>\n1: export interface Api { v1: string; }\n</content>"
    },
    {
      role: "user" as const,
      content: formatSystemInjection("capabilities_changed", "项目的可用接口已更新。")
    },
    {
      role: "tool" as const,
      toolCallId: "r2",
      content: "<path>declare/editor/custom/Fresh.d.ts</path>\n<type>file</type>\n<content>\n1: export interface Fresh { ok: boolean; }\n</content>"
    }
  ];
  const contents = collectActiveReadContents(messages);
  expect(contents.has("declare/editor/custom/Api.d.ts")).toBe(false);
  expect(contents.get("declare/editor/custom/Fresh.d.ts")).toBe("1: export interface Fresh { ok: boolean; }");
  expect(collectActiveReadPaths(messages)).toEqual(new Set(["declare/editor/custom/Fresh.d.ts"]));
});

it("re-inlines evicted declaration dependencies even when the primary declaration is deduplicated", async () => {
  const provider = {
    paths: () => ["declare/editor/world/common/MutationResult.d.ts", "declare/editor/world/tools/terrain.patch.d.ts"],
    read: (p: string) =>
      ({
        "declare/editor/world/common/MutationResult.d.ts": "export interface MutationResult { status: string; }",
        "declare/editor/world/tools/terrain.patch.d.ts":
          'import type { MutationResult } from "../common/MutationResult";\nexport declare function patch(): Promise<MutationResult>;'
      })[p]
  };
  const files = createAgentProjectFiles({ entries: [], modules: [] }, [provider]);
  const primaryBody =
    '1: import type { MutationResult } from "../common/MutationResult";\n2: export declare function patch(): Promise<MutationResult>;';
  const depBody = "1: export interface MutationResult { status: string; }";

  // Control: when both primary and dependency remain in active context, return pure dedup placeholder.
  const activeBoth = new Map<string, string>([
    ["declare/editor/world/tools/terrain.patch.d.ts", primaryBody],
    ["declare/editor/world/common/MutationResult.d.ts", depBody]
  ]);
  const apiBoth = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
    new Map(),
    () => ".ai/outputs/out.txt",
    60_000,
    () => new Set(activeBoth.keys()),
    () => activeBoth
  );
  const signal = new AbortController().signal;
  const dedupOnly = await apiBoth.execute(
    "read",
    { file_path: "declare/editor/world/tools/terrain.patch.d.ts" },
    "d-both",
    signal
  );
  expect(dedupOnly.content).toContain("Already present at the time of this read");
  expect(dedupOnly.content).not.toContain("<dependency path=");

  // Trigger: after compaction evicts MutationResult.d.ts while keeping terrain.patch.d.ts, re-reading
  // terrain.patch.d.ts keeps the primary stubbed AND re-inlines the missing dependency.
  const activePrimaryOnly = new Map<string, string>([["declare/editor/world/tools/terrain.patch.d.ts", primaryBody]]);
  const apiEvicted = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries: [], modules: [] }, toolNames: [] }),
    new Map(),
    () => ".ai/outputs/out.txt",
    60_000,
    () => new Set(activePrimaryOnly.keys()),
    () => activePrimaryOnly
  );
  const restored = await apiEvicted.execute(
    "read",
    { file_path: "declare/editor/world/tools/terrain.patch.d.ts" },
    "d-evicted",
    signal
  );
  expect(restored.content).toContain("Already present at the time of this read");
  expect(restored.content).toContain('<dependency path="declare/editor/world/common/MutationResult.d.ts">');
  expect(restored.content).toContain("export interface MutationResult { status: string; }");
  expect(restored.result).toMatchObject({
    ok: true,
    value: {
      path: "declare/editor/world/tools/terrain.patch.d.ts",
      deduplicated: true,
      inlinedDependencies: ["declare/editor/world/common/MutationResult.d.ts"]
    }
  });
});

it("slices oversized component extension declarations for editor.component.query and <ComponentType>.<method>", async () => {
  const padding = Array.from({ length: 450 }, (_, i) => `export type ExtraFarmingType${i} = "${"x".repeat(60)}";`).join("\n");
  const deadErrorPadding = Array.from({ length: 120 }, (_, i) => `  | { readonly kind: "err-${i}"; readonly detail: "${"e".repeat(45)}" }`).join("\n");
  const farmingDecl = [
    "export type FarmingSystemEditor = { readonly type: \"FarmingSystem\" } & { readonly [K in keyof FarmingCommands]: (input: FarmingCommands[K]) => Promise<Extract<FarmingResult<FarmingOutputs[K]>, { readonly ok: true }>> };",
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { \"FarmingSystem\": FarmingSystemEditor; } } } }",
    "export declare const FARM_ITEM_TYPES: readonly [\"hoe\", \"basket\"];",
    "export type FarmingMutation = \"plant\" | \"hoe\" | \"irrigate\";",
    "export type FarmingWriteOptions = { readonly commandId?: string };",
    `export type DeadErrorUnion =\n${deadErrorPadding};`,
    "export type FarmingResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: DeadErrorUnion };",
    "export interface GroundTarget { readonly groundId: string; readonly cellX: number; readonly cellZ: number; }",
    "export interface PlotState extends GroundTarget { readonly plotId: string; }",
    "export interface PlotView extends PlotState { readonly moistureUnits: number; readonly allowedTools: typeof FARM_ITEM_TYPES; }",
    "export interface PlantReceipt { readonly revision: number; }",
    "export interface FarmingCommands {",
    "  /** Query plots. */",
    "  queryPlots: { readonly farmId: string };",
    "  /** Sow seeds on an existing plot. */",
    "  plant: { readonly farmId: string; readonly plotId: string; readonly seedId: string };",
    "  /** Irrigate plot. */",
    "  irrigate: { readonly farmId: string; readonly plotId: string };",
    "  /** Verify command receipt. */",
    "  verify: { readonly farmId: string; readonly commandId: string };",
    "  /** Cultivate ground cell. */",
    "  hoe: { readonly farmId: string; readonly target: GroundTarget; readonly expectedCropInstanceId: string | null };",
    "}",
    "export interface FarmingOutputs {",
    "  queryPlots: readonly PlotView[];",
    "  plant: { readonly receipt: PlantReceipt };",
    "  irrigate: { readonly receipt: PlantReceipt };",
    "  verify: { readonly committedRevision: number | null };",
    "  hoe: { readonly plotId: string };",
    "}",
    padding
  ].join("\n\n");
  const nativeSource =
    "declare global { namespace editor { namespace component { function query(input: { type?: string }): Promise<{ items: unknown[] }>; } } }";
  const modules = [
    { id: "declare/native/api.d.ts", source: nativeSource, imports: [] },
    { id: "farming/FarmingSystem.d.ts", source: farmingDecl, imports: [] }
  ];
  const entries = [{ name: "editor.component.query", description: "Query FarmingSystem", moduleId: "farming/FarmingSystem.d.ts" }];
  const files = createAgentProjectFiles({ entries, modules }, []);
  const claimed = new Set<string>();
  const api = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries, modules }, toolNames: [] }),
    new Map(),
    () => "unused",
    undefined,
    () => claimed
  );
  const signal = new AbortController().signal;

  // 1) editor.component.query + editor.component emits #summary once without leaking FarmingSystem.d.ts into <omitted_dependencies>.
  const queryLookup = await api.execute(
    "lookup_execute_api",
    { apis: ["editor.component", "editor.component.query"] },
    "l-query",
    signal
  );
  expect(queryLookup.content).toContain("declare/editor/farming/FarmingSystem.d.ts#summary");
  expect(queryLookup.content).toContain("export interface FarmingCommands");
  expect(queryLookup.content).not.toContain("<omitted_dependencies>");
  expect(queryLookup.content).not.toContain("ExtraFarmingType400");

  // 2) 4+ method batch preserves `interface ... extends ...`, `export declare const`, skips dead ok:false union, and fits in 1 call.
  claimed.clear();
  const methodLookup = await api.execute(
    "lookup_execute_api",
    { apis: ["FarmingSystem.queryPlots", "FarmingSystem.plant", "FarmingSystem.irrigate", "FarmingSystem.verify", "FarmingSystem.hoe"] },
    "l-methods",
    signal
  );
  expect(methodLookup.content).toContain("declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.queryPlots");
  expect(methodLookup.content).toContain("declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.verify");
  expect(methodLookup.content).toContain("declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.hoe");
  expect(methodLookup.content).toContain("export interface PlotView extends PlotState");
  expect(methodLookup.content).toContain("export interface PlotState extends GroundTarget");
  expect(methodLookup.content).toContain("export interface GroundTarget");
  expect(methodLookup.content).toContain("export interface PlantReceipt");
  expect(methodLookup.content).toContain("export declare const FARM_ITEM_TYPES");
  expect(methodLookup.content).not.toContain("DeadErrorUnion");
  expect(methodLookup.content).not.toContain("Omitted due to response budget");
  expect(methodLookup.content).not.toContain("ExtraFarmingType0");

  // 3) Cross-round deduplication skips a non-first method slice already present in activeContents even when queried first in round 2.
  const plantBlockMatch = methodLookup.content.match(
    /<dependency path="declare\/editor\/farming\/FarmingSystem\.d\.ts#FarmingSystem\.plant">\n([\s\S]*?)\n<\/dependency>/
  );
  expect(plantBlockMatch).not.toBeNull();
  const activeRound2 = new Map<string, string>([
    ["declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.plant", plantBlockMatch![1]!]
  ]);
  const apiRound2 = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries, modules }, toolNames: [] }),
    new Map(),
    () => "unused",
    undefined,
    () => new Set(),
    () => activeRound2
  );
  const round2Res = await apiRound2.execute(
    "lookup_execute_api",
    { apis: ["FarmingSystem.plant", "FarmingSystem.hoe"] },
    "l-round2",
    signal
  );
  expect(round2Res.content).toContain("Already present in context (reuse existing copy): FarmingSystem.plant");
  expect(round2Res.content).not.toContain("FarmingSystem.d.ts#FarmingSystem.plant");
  expect(round2Res.content).toContain("FarmingSystem.d.ts#FarmingSystem.hoe");

  // 4) Having only #summary in activeContents does NOT suppress FarmingResult / FarmingMutation on the first method lookup.
  const activeSummaryOnly = new Map<string, string>([["declare/editor/farming/FarmingSystem.d.ts#summary", "1: // summary"]]);
  const apiAfterSummary = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries, modules }, toolNames: [] }),
    new Map(),
    () => "unused",
    undefined,
    () => new Set(),
    () => activeSummaryOnly
  );
  const afterSummaryRes = await apiAfterSummary.execute("lookup_execute_api", { apis: ["FarmingSystem.hoe"] }, "l-after-sum", signal);
  expect(afterSummaryRes.content).toContain("export type FarmingResult<T>");
  expect(afterSummaryRes.content).toContain("export type FarmingMutation");

  // 5) Cross-round header retention vs compaction eviction:
  //    - While header-carrying #FarmingSystem.queryPlots stays in activeContents, later lookups omit duplicate __header__.
  //    - When #FarmingSystem.queryPlots is compacted/evicted leaving only headless #FarmingSystem.plant (as in activeRound2),
  //      subsequent lookups re-emit FarmingSystemEditor / FarmingResult / FarmingMutation.
  expect(plantBlockMatch![1]).not.toContain("FarmingSystemEditor");
  expect(round2Res.content).toContain("export type FarmingSystemEditor");
  expect(round2Res.content).toContain("export type FarmingResult<T>");
  expect(round2Res.content).toContain("export type FarmingMutation");

  const queryPlotsBlockMatch = methodLookup.content.match(
    /<dependency path="declare\/editor\/farming\/FarmingSystem\.d\.ts#FarmingSystem\.queryPlots">\n([\s\S]*?)\n<\/dependency>/
  );
  expect(queryPlotsBlockMatch).not.toBeNull();
  const activeWithHeader = new Map<string, string>([
    ["declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.queryPlots", queryPlotsBlockMatch![1]!]
  ]);
  const apiWhileHeaderActive = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi: { catalog: "API", entries, modules }, toolNames: [] }),
    new Map(),
    () => "unused",
    undefined,
    () => new Set(),
    () => activeWithHeader
  );
  const suppressedHeaderRes = await apiWhileHeaderActive.execute(
    "lookup_execute_api",
    { apis: ["FarmingSystem.verify"] },
    "l-header-still-active",
    signal
  );
  expect(suppressedHeaderRes.content).toContain("FarmingSystem.d.ts#FarmingSystem.verify");
  expect(suppressedHeaderRes.content).not.toContain("export type FarmingSystemEditor");

  // 6) Multi-proxy component declarations (FARMING_API_DECLARATION: FarmingSystem + FarmingAreaComponent)
  //    emit both proxies + FarmingEditorMethod in #summary, resolve FarmingAreaComponent.plant & .read->get,
  //    and reject FarmingSystem.plant when FarmingSystemEditor only exposes getDiagnostics.
  const dualProxyDecl = [
    `export interface FarmingCommands {`,
    `  getDiagnostics: { readonly farmId?: string };`,
    `  get: { readonly farmId: string };`,
    `  plant: { readonly seedId: string; readonly plotId: string; readonly farmId: string };`,
    `}`,
    `export type FarmingMutation = "plant";`,
    `export type FarmingWriteOptions = { commandId?: string };`,
    `export interface FarmingAreaInfo { readonly farmId: string; readonly name: string; }`,
    `export interface PlantReceipt { readonly ok: boolean; }`,
    `export interface FarmingOutputs {`,
    `  getDiagnostics: { ok: boolean };`,
    `  get: FarmingAreaInfo;`,
    `  plant: PlantReceipt;`,
    `}`,
    `export type FarmingResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };`,
    `export type FarmingEditorMethod<K extends keyof FarmingCommands> =`,
    `  K extends FarmingMutation`,
    `    ? (input: Omit<FarmingCommands[K], "farmId">, options?: FarmingWriteOptions) => Promise<Extract<FarmingResult<FarmingOutputs[K]>, { readonly ok: true }>>`,
    `    : (input: Omit<FarmingCommands[K], "farmId">) => Promise<Extract<FarmingResult<FarmingOutputs[K]>, { readonly ok: true }>>;`,
    `export type FarmingAreaEditor = { readonly farmId: string } & {`,
    `  readonly [K in keyof FarmingCommands as K extends "get" ? "read" : K]: FarmingEditorMethod<K>`,
    `};`,
    `export interface FarmingSystemEditor {`,
    `  readonly systemId: string;`,
    `  getDiagnostics(input?: FarmingCommands["getDiagnostics"]): Promise<Extract<FarmingResult<FarmingOutputs["getDiagnostics"]>, { readonly ok: true }>>;`,
    `}`,
    `declare global { namespace editor { namespace component {`,
    `  function query(input: { type: "FarmingSystem" }): Promise<{ items: FarmingSystemEditor[] }>;`,
    `  function query(input: { type: "FarmingAreaComponent"; farmId?: string }): Promise<{ items: FarmingAreaEditor[] }>;`,
    `} } }`,
    Array.from({ length: 450 }, (_, i) => `export interface DualExtraType${i} { readonly f${i}: string; }`).join("\n")
  ].join("\n\n");
  const dualModules = [
    modules[0]!,
    { id: "farming/FarmingArea.d.ts", source: dualProxyDecl, imports: [] }
  ];
  const dualEntries = [
    { name: "editor.component.query", description: "Query Farming", moduleId: "farming/FarmingArea.d.ts" }
  ];
  const dualFiles = createAgentProjectFiles({ entries: dualEntries, modules: dualModules }, []);
  const dualApi = new AgentNativeFiles(
    () => dualFiles,
    () => ({ scriptApi: { catalog: "API", entries: dualEntries, modules: dualModules }, toolNames: [] }),
    new Map(),
    () => "unused"
  );
  const dualSummary = await dualApi.execute("lookup_execute_api", { apis: ["editor.component.query"] }, "l-dual-sum", signal);
  expect(dualSummary.content).toContain("export type FarmingEditorMethod");
  expect(dualSummary.content).toContain("export type FarmingAreaEditor");
  expect(dualSummary.content).toContain("export interface FarmingSystemEditor");

  const dualMethods = await dualApi.execute(
    "lookup_execute_api",
    { apis: ["FarmingAreaComponent.plant", "FarmingAreaComponent.read", "FarmingSystem.plant"] },
    "l-dual-methods",
    signal
  );
  expect(dualMethods.content).toContain("FarmingArea.d.ts#FarmingAreaComponent.plant");
  expect(dualMethods.content).toContain("FarmingArea.d.ts#FarmingAreaComponent.read");
  expect(dualMethods.content).toContain("export type FarmingAreaEditor");
  expect(dualMethods.content).toContain('Omit<FarmingCommands[K], "farmId">');
  expect(dualMethods.content).toContain("export interface FarmingAreaInfo");
  expect(dualMethods.content).toContain("Not found in execute API declarations: FarmingSystem.plant");
});
