import { afterEach, expect, it, vi } from "vitest";
import {
  AgentNativeFiles,
  collectActiveReadContents,
  collectActiveReadPaths,
  nativeFileTraceInput
} from "../src/ai-chat/agent-native-files";
import { MAX_READ_RESULT_BYTES } from "../src/ai-chat/agent-file-read";
import { formatSystemInjection } from "../src/ai-chat/agent-protocol";
import { createAgentProjectFiles } from "../src/ai-chat/agent-project-files";
import { compileProjectGlob } from "@galacean/engine-project/project-files/project-glob.ts";
import { VirtualProjectFiles } from "@galacean/engine-project/project-files/virtual-project-files.ts";
import type { AgentApiDeclarationModule, AgentEditTransaction, AgentScriptApiCatalog } from "../src/ai-chat/agent-types";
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
    expect(result.receipt?.status).toBe(phase === "commit" || phase === "discard" ? "publication_failed"
      : phase === "prepare" ? "aborted" : "committed");
    if (phase === "activate") expect(result.receipt?.runtimeErrors).toEqual(["activate failed"]);
    if (phase === "discard") expect(result.content).toContain("prepare failed; Edit discard failed: discard failed");
  }
);

it("keeps a clean draft distinct from uncertain changes when discard fails", async () => {
  const f = fixture("before", {
    hasChanges: () => false,
    async discard() { throw Error("discard failed"); }
  });
  const result = await f.call("delete", { file_path: "missing.md" });
  expect(result.receipt).toEqual({ executionId: "call", status: "aborted", draftRolledBack: false });
  expect(result.content).toContain("Unknown document 'missing.md'; Edit discard failed: discard failed");
});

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

  // 3) A retained method without its shared header must restore that header before later methods reuse it.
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
  expect(round2Res.content).toContain("FarmingSystem.d.ts#FarmingSystem.plant");
  expect(round2Res.content.match(/export type FarmingSystemEditor/g)).toHaveLength(1);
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
  const metadata = await dualApi.execute(
    "lookup_execute_api",
    { apis: ["FarmingAreaComponent.farmId"] },
    "l-metadata",
    signal
  );
  expect(metadata.result).toMatchObject({ value: { notFound: ["FarmingAreaComponent.farmId"] } });
});

function componentLookup(
  source: string,
  methods: Record<string, string>,
  extra?: AgentScriptApiCatalog,
  root: Pick<AgentApiDeclarationModule, "imports" | "toolNames"> = { imports: [] },
  type = "Inventory"
) {
  const id = "ext/Inventory.d.ts";
  const scriptApi: AgentScriptApiCatalog = {
    entries: [{ name: "editor.component.query", description: "Inventory", moduleId: id }, ...(extra?.entries ?? [])],
    modules: [
      { id, source, ...root },
      { id: "common/Unit.d.ts", source: "export type Unit = string;", imports: [] },
      ...(extra?.modules ?? [])
    ]
  };
  const files = createAgentProjectFiles(scriptApi, []);
  const editorComponents = [{ type, queryTool: "inventory.query", identityFields: ["id"], methods }];
  const toolNames = scriptApi.modules.flatMap((module) => module.toolNames ?? []);
  let active = new Map<string, string>();
  const claimed = new Set<string>();
  const api = new AgentNativeFiles(
    () => files,
    () => ({ scriptApi, editorComponents, toolNames }),
    new Map(),
    () => "unused",
    undefined,
    () => claimed,
    () => active
  );
  return {
    claimed,
    module: scriptApi.modules[0]!,
    query: (...apis: string[]) => api.execute("lookup_execute_api", { apis }, "lookup", new AbortController().signal),
    nextRound(content: string) {
      claimed.clear();
      active = collectActiveReadContents([{ role: "tool", toolCallId: "lookup", content }]);
    }
  };
}

it.each([false, true])("keeps imported component types and their aliases resolvable (large dependency %s)", async (large) => {
  const source = [
    'import type { Stock as Catalog } from "./stock";',
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };",
    "export interface InventoryCommands {\n  list: {};\n  count: {};\n}",
    "export interface InventoryOutputs {\n  list: Page;\n  count: number;\n}",
    "export interface Page { items: Catalog[] }"
  ].join("\n");
  const stock = "export interface Stock { units: number }" + (large ? " ".repeat(33000) : "");
  const lookup = componentLookup(
    source,
    { list: "list", count: "count" },
    { entries: [], modules: [{ id: "ext/stock.d.ts", source: stock, imports: [] }] },
    { imports: ["ext/stock.d.ts"] }
  );
  const result = await lookup.query("Inventory.count", "Inventory.list");
  expect(result.content).toContain("Exact slice: Inventory.count");
  expect(result.content).toContain('import type { Stock as Catalog } from "./stock"');
  expect(result.content).toContain("declare/editor/ext/stock.d.ts");
  expect(result.content).toContain(large ? "size; read if needed" : "export interface Stock");
  expect(new TextEncoder().encode(result.content).byteLength).toBeLessThanOrEqual(MAX_READ_RESULT_BYTES);
});

it.each(["Catalog", "stock", "Record"])("resolves the module binding %s even when only the editor header uses it", async (name) => {
  const source = [
    `import type { Stock as ${name} } from "./stock";`,
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: {}; }",
    "export interface InventoryOutputs { list: number; }",
    `export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<${name}<InventoryOutputs[K]>> };`
  ].join("\n");
  const stock = { id: "ext/stock.d.ts", source: "export interface Stock<T> { units: T }", imports: [] };
  const lookup = componentLookup(source, { list: "list" }, { entries: [], modules: [stock] }, { imports: [stock.id] });
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain(`Stock as ${name}`);
  expect(first.content).toContain("export interface Stock<T> { units: T }");
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it("preserves a method type supplied by a side-effect import", async () => {
  const source = [
    'import "./stock";',
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: {}; }",
    "export interface InventoryOutputs { list: Catalog; }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
  ].join("\n");
  const stock = { id: "ext/stock.d.ts", source: "export {}; declare global { interface Catalog { units: number } }", imports: [] };
  const lookup = componentLookup(source, { list: "list" }, { entries: [], modules: [stock] }, { imports: [stock.id] });
  expect((await lookup.query("Inventory.list")).content).toContain("interface Catalog { units: number }");
});

it("includes required fields added to a local input by a module augmentation", async () => {
  const addon = { id: "ext/addon.d.ts", source: 'import "./Inventory";', imports: ["ext/Inventory.d.ts"] };
  const lookup = componentLookup(
    [
      'import "./addon";',
      "export interface Filter { limit?: number }",
      "export interface InventoryCommands { list: Filter }",
      "export type InventoryEditor = { [K in keyof InventoryCommands]: (input: InventoryCommands[K]) => void };"
    ].join("\n"),
    { list: "inventory.list" },
    { entries: [], modules: [addon] },
    { imports: [addon.id], toolNames: ["inventory.query"] }
  );
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain("Exact slice: Inventory.list");
  lookup.nextRound(first.content);
  addon.source += '\ndeclare module "./Inventory" { interface Filter { tenant: string } }';
  const refreshed = await lookup.query("Inventory.list");
  expect(refreshed.content).toContain("tenant: string");
  expect(refreshed.content).toContain("limit?: number");
  expect(refreshed.content).not.toContain("Exact slice");
});

it("follows local header dependencies once per batch and restores them after compaction", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands {\n  list: {};\n  count: {};\n}",
    "export interface InventoryOutputs {\n  list: number;\n  count: number;\n}",
    "export type InventoryMutation = change;",
    'export type change = "count";',
    "export interface catalog<T> { units: T; }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<catalog<InventoryOutputs[K]>> };"
  ].join("\n");
  const lookup = componentLookup(source, { list: "list", count: "count" });
  const batch = await lookup.query("Inventory.list", "Inventory.count");
  expect(batch.content.match(/interface catalog<T>/g)).toHaveLength(1);
  expect(batch.content.match(/type change =/g)).toHaveLength(1);
  lookup.nextRound(batch.content);
  expect((await lookup.query("Inventory.count")).content).toContain("Already present");
  lookup.nextRound("");
  expect((await lookup.query("Inventory.count")).content).toContain("interface catalog<T>");
});

it("respects lower-case type parameters and property names that shadow module bindings", async () => {
  const lookup = inventoryDeclarations(
    "{ stock?: string; read<stock>(value: stock): stock }",
    `export type stock = "${"x".repeat(33000)}";`
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain("Exact slice: Inventory.list");
  expect(result.content).not.toContain("type stock");
});

it("does not claim an exact slice when a lower-case header dependency exceeds the response budget", async () => {
  const lookup = inventoryDeclarations(
    "number",
    'export type InventoryMutation = change;\nexport type change = "' + "x".repeat(33000) + '";'
  );
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain("size; read if needed");
  expect(first.content).not.toContain("Exact slice");
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).not.toContain("Already present");
});

it("emits a component method and its dependencies atomically, allowing an omitted method to be retried", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };",
    "export interface InventoryCommands {\n  large: {};\n  report: {};\n  count: {};\n  oversized: {};\n}",
    "export interface InventoryOutputs {\n  large: Catalog;\n  report: Report;\n  count: Count;\n  oversized: Overflow;\n}",
    `export type Catalog = "${"中".repeat(9000)}";`,
    "export interface Report { count: Count; details: Details; }",
    "export type Count = number;",
    `export type Details = "${"x".repeat(6000)}";`,
    `export type Overflow = "${"x".repeat(33000)}";`
  ].join("\n");
  const lookup = componentLookup(source, { large: "large", report: "report", count: "count", oversized: "oversized" });
  const batch = await lookup.query("Inventory.large", "Inventory.report", "Inventory.count");
  expect(batch.result).toMatchObject({
    ok: true,
    value: { apis: ["Inventory.large", "Inventory.count"], budgetOmittedApis: ["Inventory.report"] }
  });
  expect(new TextEncoder().encode(batch.content).length).toBeLessThanOrEqual(32 * 1024);
  expect(batch.content).toContain(
    "Omitted due to response budget (re-query with lookup_execute_api): Inventory.report"
  );
  expect(batch.content).not.toContain("Exact slice: Inventory.report");
  expect(batch.content).toContain("export type Count = number");
  expect(lookup.claimed.has("declare/editor/ext/Inventory.d.ts#Inventory.report")).toBe(false);

  lookup.nextRound(batch.content);
  const retry = await lookup.query("Inventory.large", "Inventory.report");
  expect(retry.content).toContain("Already present in context (reuse existing copy): Inventory.large");
  expect(retry.content).toContain("Exact slice: Inventory.report");
  expect(retry.content).toContain("export interface Report");
  expect(retry.content).toContain("export type Details");

  lookup.nextRound("");
  const oversized = await lookup.query("Inventory.oversized", "Inventory.count");
  expect(oversized.content).toContain("declare/editor/ext/Inventory.d.ts (");
  expect(oversized.content).toContain("size; read if needed");
  expect(oversized.content).not.toContain("Exact slice: Inventory.oversized");
  expect(oversized.content).toContain("export type InventoryEditor");
  expect(lookup.claimed.has("declare/editor/ext/Inventory.d.ts#Inventory.oversized")).toBe(false);
});

it.each([-2, -1, 0, 1])("classifies a batched method at the single-response limit plus %i bytes", async (offset) => {
  const inventory = (length: number) => {
    const source = [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
      "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };",
      "export interface InventoryCommands {\n  list: {};\n}",
      `export interface InventoryOutputs {\n  list: "${"x".repeat(length)}";\n}`
    ].join("\n");
    return componentLookup(source, { list: "list" });
  };
  const encoder = new TextEncoder();
  const overhead = encoder.encode((await inventory(0).query("Inventory.list")).content).byteLength;
  const limit = MAX_READ_RESULT_BYTES - 1024;
  const lookup = inventory(limit - overhead + offset);
  const batch = await lookup.query("Unit", "Inventory.list");
  expect(batch.content).toContain("Unit.d.ts");
  expect(batch.content).not.toContain("Exact slice: Inventory.list");
  expect(batch.content.includes("re-query")).toBe(offset <= 0);
  expect(batch.content.includes("size; read if needed")).toBe(offset > 0);
  lookup.nextRound(batch.content);
  const retry = await lookup.query("Inventory.list");
  if (offset <= 0) {
    expect(retry.content).toContain("Exact slice: Inventory.list");
    expect(encoder.encode(retry.content).byteLength).toBe(limit + offset);
  } else {
    expect(retry.content).toContain("size; read if needed");
    expect(retry.content).not.toContain("re-query");
  }
});

it.each([
  [0, "Inventory.list", "Inventory.report"],
  [0, "Inventory.report", "Inventory.list"],
  [1, "Inventory.list", "Inventory.report"]
] as const)("reuses only the active header on retry (limit + %i, %s then %s)", async (offset, first, second) => {
  const inventory = (length: number) => {
    const source = [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
      "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };",
      "export interface InventoryCommands {\n  list: {};\n  report: {};\n}",
      "export interface InventoryOutputs {\n  list: Shared;\n  report: { items: Shared; details: Details };\n}",
      `export type Shared = "${"s".repeat(18000)}";`,
      `export type Details = "${"x".repeat(length)}";`
    ].join("\n");
    return componentLookup(source, { list: "list", report: "report" });
  };
  const sample = inventory(0);
  sample.nextRound((await sample.query("Inventory.list")).content);
  const overhead = new TextEncoder().encode((await sample.query("Inventory.report")).content).byteLength;
  const lookup = inventory(MAX_READ_RESULT_BYTES - 1024 - overhead + offset);
  const batch = await lookup.query(first, second);
  expect(batch.content).toContain("export type Shared");
  expect(batch.content).not.toContain("Exact slice: Inventory.report");
  expect(batch.content.includes("re-query")).toBe(offset === 0);
  expect(batch.content.includes("size; read if needed")).toBe(offset > 0);
  lookup.nextRound(batch.content);
  const retry = await lookup.query("Inventory.report");
  if (offset === 0) {
    expect(retry.content).not.toContain("export type InventoryEditor");
    expect(retry.content).toContain("export type Shared");
    expect(retry.content).toContain("export type Details");
  } else {
    expect(retry.content).toContain("size; read if needed");
  }
});

it("selects the original command for a uniquely remapped public method", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: { page: string }; history: { id: number } }",
    "export interface InventoryOutputs { list: string; history: number }",
    'export type InventoryEditor = { [K in keyof InventoryCommands as K extends "list" ? "history" : "list"]:',
    "  (input: InventoryCommands[K]) => InventoryOutputs[K] };"
  ].join("\n");
  const consumer = [
    "declare const p: InventoryEditor;",
    "p.list({ id: 2 }).toFixed();",
    "// @ts-expect-error The original list command is exposed as history.",
    "p.list({ page: '1' });"
  ].join("\n");
  await checkConsumer(source + "\n" + consumer);
  const lookup = componentLookup(source, { list: "inventory.history", history: "inventory.list" });
  const reply = await lookup.query("Inventory.list");
  expect(reply.content).toContain("Exact slice: Inventory.list");
  const slice = lookupDeclaration(reply.content);
  await checkConsumer(slice + "\n" + consumer);
  expect(slice).toContain("history: { id: number }");
  expect(slice).not.toContain("page: string");
  lookup.nextRound(reply.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it("keeps every contributing row when several keys produce the same public method", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { get: {}; read: {} }",
    "export interface InventoryOutputs { get: string; read: number }",
    'export type InventoryEditor = { [K in keyof InventoryCommands as K extends "get" ? "read" : K]: () => InventoryOutputs[K] };'
  ].join("\n");
  const reply = await componentLookup(source, { read: "inventory.read" }).query("Inventory.read");
  expect(reply.content).not.toContain("Exact slice:");
  await checkConsumer(
    [
      lookupDeclaration(reply.content),
      "declare const p: InventoryEditor;",
      "const result = p.read();",
      "// @ts-expect-error Both get and read contribute to this result.",
      "result.toFixed();",
      "if (typeof result === 'string') result.toUpperCase();"
    ].join("\n")
  );
});

it("retains both signatures when intersected command maps contribute to one method", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: {}; history: {} }",
    "export interface InventoryOutputs { list: string; history: number }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: (op: K) => InventoryOutputs[K] } &",
    '  { [K in keyof InventoryCommands as K extends "list" ? "history" : "list"]: (op: K) => InventoryOutputs[K] };'
  ].join("\n");
  const reply = await componentLookup(source, { list: "inventory.list" }).query("Inventory.list");
  expect(reply.content).not.toContain("Exact slice:");
  await checkConsumer(
    [
      lookupDeclaration(reply.content),
      "declare const p: InventoryEditor;",
      "p.list('list').toUpperCase();",
      "p.list('history').toFixed();"
    ].join("\n")
  );
});

it.each([0, 33000])(
  "retains the original module for an opaque key function with %i bytes of padding",
  async (padding) => {
    const source = [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
      "export interface InventoryCommands { list: {}; history: {} }",
      "export interface InventoryOutputs { list: string; history: number }",
      'export type Rename<K> = K extends "history" ? "list" : "history";',
      "export type InventoryEditor = { [K in keyof InventoryCommands as Rename<K>]: () => InventoryOutputs[K] };",
      "//" + "x".repeat(padding)
    ].join("\n");
    const reply = await componentLookup(source, { list: "inventory.history" }).query("Inventory.list");
    expect(reply.content).not.toContain("Exact slice:");
    if (padding) {
      expect(reply.content).toContain("size; read if needed");
      expect(reply.content).toContain("declare/editor/ext/Inventory.d.ts");
    } else {
      await checkConsumer(lookupDeclaration(reply.content) + "\ndeclare const p: InventoryEditor; p.list().toFixed();");
    }
  }
);

it("does not filter keys with a shadowed Exclude helper", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export type Exclude<T, _U> = T;",
    "export interface InventoryCommands { list: {}; history: {} }",
    "export interface InventoryOutputs { list: string; history: number }",
    'export type InventoryEditor = { [K in Exclude<keyof InventoryCommands, "history"> as "list"]: () => InventoryOutputs[K] };'
  ].join("\n");
  const reply = await componentLookup(source, { list: "inventory.list" }).query("Inventory.list");
  expect(reply.content).not.toContain("Exact slice:");
  expect(lookupDeclaration(reply.content)).toContain("history: number");
});

it("checks registered component methods before resolving aliases or reusing an active declaration", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    'export type InventoryEditor = { [K in Exclude<keyof InventoryCommands, "list"> as K extends "get" ? "read" : K]: () => Promise<InventoryOutputs[K]> };',
    "export interface InventoryCommands {\n  list: {};\n  get: {};\n}",
    "export interface InventoryOutputs {\n  list: string[];\n  get: string;\n}"
  ].join("\n");
  const lookup = componentLookup(source, { read: "inventory.get" });
  const methods = ["Inventory.list", "Inventory.get", "Inventory.read"];
  const first = await lookup.query(...methods);
  expect(first.result).toMatchObject({
    ok: true,
    value: { apis: ["Inventory.read"], notFound: ["Inventory.list", "Inventory.get"] }
  });
  expect(first.content).toContain("Exact slice: Inventory.read");
  expect(first.content).toContain("get: string;");
  const full = await lookup.query("Inventory");
  lookup.nextRound(full.content);
  const active = await lookup.query(...methods);
  expect(active.result).toMatchObject({
    ok: true,
    value: { alreadyPresent: ["Inventory.read"], notFound: ["Inventory.list", "Inventory.get"] }
  });
});

it.each(["tools/Inventory.stats.d.ts", "public/facts.d.ts"])(
  "resolves an independent exact key in %s even with an unbound component method",
  async (moduleId) => {
    const source = [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
      "export type InventoryEditor = { list(): Promise<string[]> };",
      "export interface InventoryCommands {\n  list: {};\n  stats: {};\n  get: {};\n}",
      "export interface InventoryOutputs {\n  list: string[];\n  stats: string;\n  get: string;\n}"
    ].join("\n");
    const lookup = componentLookup(
      source,
      { list: "inventory.list" },
      {
        entries: [
          { name: "Inventory.stats", description: "Independent tool", moduleId },
          { name: "Inventory.list", description: "Same name as a bound method", moduleId },
          { name: "Inventory.get", description: "Same component", moduleId: "ext/Inventory.d.ts" }
        ],
        modules: [{ id: moduleId, source: "export declare function stats(): number;", imports: [] }]
      }
    );
    const list = await lookup.query("Inventory.list");
    expect(list.content).toContain("Exact slice: Inventory.list");
    expect(list.content).not.toContain("function stats()");
    const keys = ["Inventory.stats", "Inventory.get", "InventoryEditor.stats"];
    const first = await lookup.query(...keys);
    expect(first.content).toContain("function stats()");
    expect(first.content).not.toContain("stats: string");
    expect(first.result).toMatchObject({
      value: { apis: ["Inventory.stats"], notFound: ["Inventory.get", "InventoryEditor.stats"] }
    });
    lookup.nextRound((await lookup.query("Inventory")).content);
    expect((await lookup.query(...keys)).content).toContain("function stats()");
  }
);

it.each([false, true])("keeps exact tool keys sharing a component root (imported %s)", async (imported) => {
  const moduleId = "ext/Inventory.d.ts";
  const facts = "ext/facts.d.ts";
  const tools = ["Inventory.stats", "InventoryEditor.count", "Inventory.read"];
  const declarations = [
    "declare global { namespace tools {",
    "  namespace Inventory { function stats(): Promise<number>; function read(): Promise<number>; }",
    "  namespace InventoryEditor { function count(): Promise<number>; }",
    "} }"
  ].join("\n");
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export type InventoryEditor = { read(): Promise<string> };",
    "export interface InventoryCommands {\n  read: {};\n  get: {};\n}",
    "export interface InventoryOutputs {\n  read: string;\n  get: string;\n}",
    imported ? 'import "./facts";' : declarations
  ].join("\n");
  const lookup = componentLookup(
    source,
    { read: "Inventory.get" },
    {
      entries: [...tools, "Inventory.get"].map((name) => ({ name, moduleId, description: name })),
      modules: imported ? [{ id: facts, source: "export {};\n" + declarations, imports: [], toolNames: tools }] : []
    },
    {
      imports: imported ? [facts] : [],
      toolNames: ["inventory.query", "Inventory.get", ...(imported ? [] : tools)]
    }
  );
  expect((await lookup.query("Inventory.read")).content).toContain("Exact slice: Inventory.read");
  const keys = ["Inventory.stats", "Inventory.get", "InventoryEditor.stats"];
  const first = await lookup.query(...keys);
  expect(first.content).toContain("function stats()");
  expect(first.result).toMatchObject({
    value: { apis: ["Inventory.stats"], notFound: ["Inventory.get", "InventoryEditor.stats"] }
  });
  lookup.nextRound(first.content);
  expect((await lookup.query(...keys, "InventoryEditor.count")).result).toMatchObject({
    value: {
      alreadyPresent: ["Inventory.stats", "InventoryEditor.count"],
      notFound: ["Inventory.get", "InventoryEditor.stats"]
    }
  });
});

function inventoryDeclarations(output: string, declarations: string, keys: string[] = []) {
  const moduleId = "ext/Inventory.d.ts";
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    declarations,
    "export interface InventoryCommands {\n  list: {};\n  count: {};\n  get: {};\n}",
    `export interface InventoryOutputs {\n  list: ${output};\n  count: number;\n  get: string;\n}`,
    'export type InventoryEditor = { [K in keyof InventoryCommands as K extends "get" ? "read" : K]: () => Promise<InventoryOutputs[K]> };'
  ].join("\n");
  return componentLookup(
    source,
    { list: "inventory.list", count: "inventory.count", read: "Inventory.fetch" },
    {
      entries: keys.map((name) => ({ name, description: name, moduleId })),
      modules: []
    }
  );
}

it.each([
  ["Catalog<{ value: number }>", 'export interface Catalog<T extends { value: number }> { units: T["value"] }'],
  ["Catalog", 'export interface Catalog<T extends { value: number } = { value: number }> { units: T["value"] }'],
  ["Catalog", "/** Item count. */ export interface Catalog { units: number }"],
  ["库存", "export interface 库存 { units: number }"],
  ["$Catalog", "export interface $Catalog { units: number }"],
  ["Catalog", "export interface Catalog { /** } */ units: number }"],
  ["Catalog", 'export interface Catalog { format?: "}"; units: number }']
])("keeps the actual declaration body and dependency binding for %s in %s", async (output, declaration) => {
  // The unrelated type cannot fit in the response. A fallback on every extension would lose this method.
  const lookup = inventoryDeclarations(output, declaration + '\nexport type Other = "' + "x".repeat(33000) + '";');
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain("Exact slice: Inventory.list");
  expect(first.content).toContain(declaration.slice(declaration.indexOf("export interface")));
  expect(first.content).not.toContain("type Other");
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it("selects top-level input and output members even after equally indented nested names", async () => {
  const lookup = componentLookup(
    [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
      "export type InventoryEditor = { [K in keyof InventoryCommands]: (input: InventoryCommands[K]) => Promise<InventoryOutputs[K]> };",
      "export interface InventoryCommands {\n  history: {\n  list: string;\n  };\n  /** Use {cursor} */\n  list: { cursor: number };\n}",
      'export interface InventoryOutputs {\n  history: {\n  list: string[];\n  marker: "}";\n  };\n  /** Current page */\n  readonly "list": Catalog;\n}',
      "export interface Catalog { units: number }"
    ].join("\n"),
    { list: "list", history: "history" }
  );
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain("Exact slice: Inventory.list");
  expect(first.content).toContain("list: { cursor: number }");
  expect(first.content).toContain("/** Current page */");
  expect(first.content).toContain('readonly "list": Catalog;');
  expect(first.content).toContain("units: number");
  expect(first.content).not.toContain("list: string");
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).result).toMatchObject({ value: { alreadyPresent: ["Inventory.list"] } });
});

it.each([false, true])("keeps merged interfaces together under the read budget (large module %s)", async (large) => {
  const lookup = inventoryDeclarations(
    "Catalog",
    "export interface Catalog { available?: boolean }\nexport interface Catalog { units: number }" +
      (large ? " ".repeat(33000) : "")
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).not.toContain("Exact slice");
  expect(result.content).toContain("declare/editor/ext/Inventory.d.ts");
  expect(result.content).toContain(large ? "size; read if needed" : "units: number");
  if (!large) expect(result.content).toContain("available?: boolean");
  expect(new TextEncoder().encode(result.content).byteLength).toBeLessThanOrEqual(MAX_READ_RESULT_BYTES);
});

it("keeps an exact public type in a component root without exposing commands or forwarding names", async () => {
  const keys = ["Inventory.Stats", "Inventory.get", "Inventory.fetch"];
  const lookup = inventoryDeclarations(
    "string",
    "declare global { namespace Inventory { interface Stats { units: number } } }",
    keys
  );
  const first = await lookup.query(...keys);
  expect(first.content).toContain("units: number");
  expect(first.result).toMatchObject({
    value: { apis: ["Inventory.Stats"], notFound: ["Inventory.get", "Inventory.fetch"] }
  });
  lookup.nextRound(first.content);
  expect((await lookup.query(...keys)).result).toMatchObject({
    value: { alreadyPresent: ["Inventory.Stats"], notFound: ["Inventory.get", "Inventory.fetch"] }
  });
});

it.each([
  "{\n  Stats: number;\n}; get: {};",
  "Inventory.Stats extends object ? Inventory.Stats : never; get: {};",
  "Inventory.Stats extends\n  Stats ? (number | string) : never; get: {};",
  'Inventory.Stats extends object ?\n  Stats : never\n  readonly "get"?: {};',
  'Inventory.Stats extends object ? "Stats" : never, get: {};',
  "Promise<Inventory.Stats>\n  get<T>(value: T): T;"
])("distinguishes unbound command keys from references in list: %s", async (members) => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "declare global { namespace Inventory { interface Stats { units: number } } }",
    "type Stats = Inventory.Stats;",
    `export interface InventoryCommands { list: ${members} }`,
    'export type InventoryEditor = { list(input: InventoryCommands["list"]): Promise<string> };'
  ].join("\n");
  const keys = ["Inventory.Stats", "Inventory.get"];
  const lookup = componentLookup(
    source,
    { list: "inventory.list" },
    {
      entries: keys.map((name) => ({ name, description: name, moduleId: "ext/Inventory.d.ts" })),
      modules: []
    }
  );
  const first = await lookup.query(...keys);
  expect(first.result).toMatchObject({
    value: { apis: ["Inventory.Stats"], notFound: ["Inventory.get"] }
  });
  lookup.nextRound(first.content);
  expect((await lookup.query(...keys)).result).toMatchObject({
    value: { alreadyPresent: ["Inventory.Stats"], notFound: ["Inventory.get"] }
  });
});

it("keeps qualified type references in their original namespace even when a namesake occurs first", async () => {
  const lookup = inventoryDeclarations(
    "Row",
    [
      "declare global { namespace Decoy { interface Stats { cost: string } } }",
      "declare global { namespace Inventory { interface Stats { units: number } } }",
      "export type Row = Inventory.Stats;"
    ].join("\n")
  );
  const first = await lookup.query("Inventory.list", "Inventory.count");
  expect(first.content).toContain("namespace Inventory { interface Stats { units: number }");
  expect(first.content).not.toContain("Exact slice:");
  expect(first.result).toMatchObject({
    value: { paths: ["declare/editor/ext/Inventory.d.ts"], alreadyPresent: ["Inventory.count"] }
  });
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it("does not pass off a summary or claim a method when its qualified type needs an oversized module", async () => {
  const lookup = inventoryDeclarations(
    "Inventory.Stats",
    `declare global { namespace Inventory { interface Stats { units: "${"x".repeat(33000)}" } } }`,
    ["Inventory.Stats"]
  );
  const first = await lookup.query("Inventory.list", "Inventory.count");
  expect(first.content).toContain("declare/editor/ext/Inventory.d.ts (");
  expect(first.content).toContain("size; read if needed");
  expect(first.content).not.toContain("Exact slice: Inventory.list");
  expect(first.content).toContain("export type InventoryEditor");
  expect(first.content).toContain("Exact slice: Inventory.count");
  expect(new TextEncoder().encode(first.content).byteLength).toBeLessThanOrEqual(MAX_READ_RESULT_BYTES);
  lookup.nextRound(first.content);
  for (const key of ["Inventory.Stats", "Inventory.list"]) {
    const retry = await lookup.query(key);
    expect(retry.content).toContain("size; read if needed");
    expect(retry.content).not.toContain("Already present");
    expect(retry.content).not.toContain("#summary");
  }
});

it.each([
  "value: Catalog\n(input: string): number",
  "value: Catalog\n<T>(input: T): T",
  "value: Catalog /* one\n two */(input: string): number",
  "value: string |\n Catalog\n(): number",
  "value: Array<Catalog>\n(): number",
  "value<Catalog>(): Catalog[]\n(): Catalog",
  "value(): Catalog\n(): number",
  "value<Catalog>(): Catalog\n(): Catalog"
])("keeps type dependencies across an implicit call-signature boundary in %s", async (members) => {
  const lookup = inventoryDeclarations(
    'Source["value"]',
    `export interface Catalog { units: number }\nexport interface Source { ${members} }`
  );
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain("Exact slice: Inventory.list");
  expect(first.content).toContain("interface Catalog { units: number }");
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it.each(["Permission", "K"])("resolves typeof in a mapped type independently of the key %s", async (key) => {
  const lookup = inventoryDeclarations(
    `{ [${key} in keyof typeof Permission]: boolean }`,
    "export declare const Permission: { readonly create: 1; readonly delete: 2; };"
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain("const Permission: { readonly create: 1; readonly delete: 2; }");
});

it.each([
  ["(Permission: string) => void", "typeof Permission", "export declare const Permission: { readonly units: number };"],
  ["<Stats>(value: Stats) => Stats", "Stats", "export interface Stats { units: number }"]
])("limits names declared in a conditional check to its signature %s", async (signature, result, outer) => {
  const lookup = inventoryDeclarations(
    `Result<${signature}>`,
    `${outer}\nexport type Result<T> = T extends ${signature} ? ${result} : never;`
  );
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain(outer);
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it("does not include an unrelated outer value shadowed by a function parameter", async () => {
  const lookup = inventoryDeclarations(
    "ReturnType<<Permission extends string>(Permission: Permission) => typeof Permission>",
    `export declare const Permission: { readonly huge: "${"x".repeat(33000)}" };`
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain("Exact slice: Inventory.list");
  expect(result.content).not.toContain("const Permission");
});

it.each([
  "{ permission }: { permission: string }",
  "[permission]: [string]",
  "{ key: permission }: { key: string }",
  "{ nested: [, { key: permission }] }: { nested: [number, { key: string }] }",
  "{ id, ...permission }: { id: number; key: string }",
  "...[, ...permission]: [number, string]",
  "id: number, { permission }?: { permission: string }",
  "first: typeof permission, { permission }: { permission: string }"
])("tracks the actual value bindings of a destructured parameter %s", async (parameter) => {
  const lookup = inventoryDeclarations(
    `ReturnType<(${parameter}) => typeof permission>`,
    `export declare const permission: { readonly huge: "${"x".repeat(33000)}" };`
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain("Exact slice: Inventory.list");
  expect(result.content).not.toContain("const permission");
});

it.each([
  "ReturnType<({ permission: local }: { permission: string }) => typeof permission>",
  "ReturnType<<T extends typeof permission>({ permission }: { permission: string }) => T>",
  "ReturnType<({ nested: [item] }: { nested: [string] }) => typeof permission>",
  "((x: string[]) => void) extends ([permission]: string[]) => void ? typeof permission : never"
])("preserves free values outside destructured bindings in %s", async (output) => {
  const outer = "export declare const permission: { readonly units: number };";
  const lookup = inventoryDeclarations(output, outer);
  expect((await lookup.query("Inventory.list")).content).toContain(outer);
});

it("preserves both declarations when a type query uses a name shared by a type and value", async () => {
  const lookup = inventoryDeclarations(
    "{ item: Permission; flags: { [Permission in keyof typeof Permission]: boolean } }",
    "export interface Permission { id: string }\nexport declare const Permission: { readonly create: 1; };"
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain("interface Permission { id: string }");
  expect(result.content).toContain("const Permission: { readonly create: 1; }");
});

it("includes only type references from component declarations, including template substitutions", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };",
    "export interface InventoryCommands {\n  /** Catalog */\n  list: { readonly Catalog?: boolean };\n  report: {};\n}",
    'export interface InventoryOutputs {\n  list: { kind: "Catalog"; data: Row };\n  report: Catalog;\n}',
    "export interface Row { Catalog: string; id: `Catalog-${Code}`; kind: 'Catalog' /* Catalog */; }",
    "export type Code = string extends number ? Prefix : Suffix;",
    "export type Prefix = 1;",
    "export type Suffix = 2;",
    `export type Catalog = "${"x".repeat(33000)}";`
  ].join("\n");
  const lookup = componentLookup(source, { list: "inventory.list", report: "inventory.report" });
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain("Exact slice: Inventory.list");
  expect(result.content).toContain("interface Row");
  expect(result.content).toContain("type Code");
  expect(result.content).toContain("type Prefix");
  expect(result.content).toContain("type Suffix");
  expect(result.content).not.toContain("type Catalog");
  expect((await lookup.query("Inventory.report")).content).toContain("size; read if needed");
});

it.each([
  'Catalog = "catalog", Report = "report"',
  "Catalog = 1, Alias = Catalog, Flag = 1 << Alias",
  '"Catalog" = 1, Alias = Kind.Catalog'
])("does not import a namesake type for enum members or their aliases in %s", async (members) => {
  const declaration = `export enum Kind { ${members} }`;
  const lookup = inventoryDeclarations(
    "Kind",
    `${declaration}\nexport interface Catalog { readonly huge: "${"x".repeat(33000)}"; }`
  );
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain("Exact slice: Inventory.list");
  expect(first.content).toContain(declaration);
  expect(first.content).not.toContain("interface Catalog");
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it("preserves the external values needed by enum initializers without following property names", async () => {
  const lookup = inventoryDeclarations(
    "Kind",
    [
      "export enum Other { Catalog = 1 }",
      "export declare const offset = 2;",
      "export enum Kind { Item = Other.Catalog + offset }",
      `export type Catalog = "${"x".repeat(33000)}";`
    ].join("\n")
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain("export enum Other { Catalog = 1 }");
  expect(result.content).toContain("const offset = 2;");
  expect(result.content).not.toContain("type Catalog");
});

it("can still request a type whose name is shared by a referenced enum member", async () => {
  const lookup = inventoryDeclarations(
    "{ kind: Kind; details: Catalog }",
    "export enum Kind { Catalog }\nexport interface Catalog { units: number }"
  );
  expect((await lookup.query("Inventory.list")).content).toContain("interface Catalog { units: number }");
});

it.each([
  "export type Row<T extends Catalog, Catalog extends string = string> = T;",
  "export interface Row<T extends Catalog, Catalog extends string = string> { item: T; }"
])("binds all type parameters before following a declaration's constraints in %s", async (declaration) => {
  const lookup = inventoryDeclarations(
    "Row<string>",
    `${declaration}\nexport type Catalog = "${"x".repeat(33000)}";`
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain(declaration);
  expect(result.content).not.toContain("type Catalog");
});

it.each([
  ["ReturnType<<T extends Catalog, Catalog extends string>() => T>", false],
  ["<T extends Record<string, Catalog>, Catalog = string>() => T", false],
  ["<Catalog, T = Catalog>(input: T) => T", false],
  ["<T = Catalog>() => T", true],
  ["<T extends Catalog>() => T", true],
  ["(Catalog: unknown) => Catalog is string", false],
  ["(Catalog: unknown) => asserts Catalog is string", false],
  ["(Catalog: unknown) => asserts Catalog", false],
  ["{ check(Catalog: unknown): Catalog is string }", false],
  ["(Catalog: unknown) => Catalog is Catalog", true],
  ["(Catalog: unknown) => asserts Catalog is Catalog", true],
  ["(Catalog: unknown) => Catalog", true],
  ["(check: (Catalog: unknown) => Catalog is string) => Catalog", true],
  ["<Catalog>(item: unknown) => item is Catalog", false],
  ["{ check(Catalog: unknown): Catalog\n is: string }", true],
  ["(Catalog: unknown) => Catalog is { type: Catalog }", true],
  ["<T extends Catalog, Catalog = string>(arg: T) => (Catalog: unknown) => Catalog is Catalog", false],
  ["((x: unknown) => x is string) extends ((Catalog: unknown) => Catalog is infer R) ? R : never", false],
  ["[Catalog: number, total: number]", false],
  ["[Catalog?: number, total?: number]", false],
  ['{ [Catalog in "a" | "b"]: Catalog }', false],
  ["{ fold<Catalog>(arg: Catalog): Catalog }", false],
  ["keyof { Catalog<T>(arg: T): T }", false],
  ["{ get Catalog(): number }", false],
  ["string extends infer Catalog ? Catalog : never", false],
  ["string extends infer Catalog extends string ? Catalog : never", false],
  ["<Catalog>(item: Catalog) => Catalog extends <T>(x: T) => T ? Catalog : Catalog", false],
  ["[Catalog, number]", true],
  ["[Catalog: Catalog, total: number]", true],
  ["{ fold<Catalog>(arg: Catalog): Catalog; next: Catalog }", true],
  ["{ fold<Catalog>(arg: Catalog): Catalog\n next: Catalog }", true],
  ["string extends string ? <Catalog>(x: Catalog) => Catalog : Catalog", true],
  ["string extends infer Catalog ? Catalog : Catalog", true],
  ["{ id: string extends Catalog ? (number | boolean) : null }", true],
  ['{ [K in "a" | "b"]: Catalog }', true],
  ["[Catalog<number>, number]", true]
] as const)("distinguishes a type reference from a name or local binding in %s", async (output, referencesType) => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export type InventoryEditor = { list(): Promise<InventoryOutputs['list']> };",
    "export interface InventoryCommands {\n  list: {};\n}",
    `export interface InventoryOutputs {\n  list: ${output};\n}`,
    `export type Catalog<T = number> = "${"x".repeat(33000)}";`
  ].join("\n");
  const lookup = componentLookup(source, { list: "inventory.list" });
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain(referencesType ? "size; read if needed" : "Exact slice: Inventory.list");
  expect(result.content.includes("list: " + output)).toBe(!referencesType);
});

it.each([
  ["Catalog\n(arg: number): number", false],
  ["value: number\n Catalog\n<T>(arg: T): T", false],
  ["value<Catalog>\n(arg: Catalog): Catalog", false],
  ["value<Catalog>(): keyof\n(Catalog)", false],
  ["value<Catalog>(): Catalog\n<T>(item: T): T", false],
  ["value: Catalog\n(): number", true]
] as const)("only spends the dependency budget on real references in %s", async (members, referencesType) => {
  const lookup = inventoryDeclarations(
    "Source",
    `export interface Source { ${members} }\nexport type Catalog = "${"x".repeat(33000)}";`
  );
  const result = await lookup.query("Inventory.list");
  expect(result.content).toContain(referencesType ? "size; read if needed" : "Exact slice: Inventory.list");
});

it.each([true, false])(
  "qualifies a possible header retry across lookup calls (large method first %s)",
  async (largeFirst) => {
    const inventory = (size: number) =>
      componentLookup(
        [
          "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
          "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };",
          "export interface InventoryCommands {\n  list: {};\n  report: {};\n}",
          `export interface InventoryOutputs {\n  list: string;\n  report: "${"x".repeat(size)}";\n}`
        ].join("\n"),
        { list: "list", report: "report" }
      );
    const sample = inventory(0);
    sample.nextRound((await sample.query("Inventory.list")).content);
    const encoder = new TextEncoder();
    const limit = MAX_READ_RESULT_BYTES - 1024;
    const size = limit - encoder.encode((await sample.query("Inventory.report")).content).byteLength;
    const lookup = inventory(size);
    const keys = largeFirst ? ["Inventory.report", "Inventory.list"] : ["Inventory.list", "Inventory.report"];
    const results = await Promise.all(keys.map((api) => lookup.query(api)));
    const omitted = results[largeFirst ? 0 : 1]!;
    expect(omitted.content).toContain("If another lookup");
    expect(omitted.content).toContain("Inventory.report");
    expect(omitted.content).not.toContain("Omitted due to response budget");
    lookup.nextRound(results.map((result) => result.content).join("\n"));
    const retry = await lookup.query("Inventory.report");
    expect(retry.content).toContain("Exact slice: Inventory.report");
    expect(encoder.encode(retry.content).byteLength).toBe(limit);
    const tooLarge = await inventory(size + 1).query("Inventory.report");
    expect(tooLarge.content).toContain("size; read if needed");
    expect(tooLarge.content).not.toContain("If another lookup");
  }
);

it.each(["'Inventory'", "Other: InventoryEditor; Inventory"])(
  "discovers %s using the registered component keys without a query overload",
  async (key) => {
    const source = [
      `declare global { namespace editor { namespace component { interface RegisteredComponentEditors { ${key}: InventoryEditor; } } } }`,
      "export interface InventoryCommands { list: {}; hidden: {} }",
      "export interface InventoryOutputs { list: { units: number }; hidden: boolean }",
      "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
    ].join("\n");
    const reply = await componentLookup(source, { list: "inventory.list" }).query("Inventory.list", "Inventory.hidden");
    expect(reply.content).toContain("Exact slice: Inventory.list");
    expect(reply.result).toMatchObject({ value: { notFound: ["Inventory.hidden"] } });
  }
);

it.each([
  "InventoryOutputs['history']",
  "Row",
  "InventoryCommands['history']",
  "Row<'history'>",
  "Row<'history' | 'other'>"
])("keeps the full declaration when the selected result needs another member through %s", async (output) => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: {}; history: { cursor: string } }",
    `export interface InventoryOutputs { list: ${output}; history: Item; other: Item }`,
    "export interface Item { units: number }",
    output.startsWith("Row<")
      ? "export type Row<K extends keyof InventoryOutputs> = InventoryOutputs[K];"
      : "export type Row = InventoryOutputs['history'];",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
  ].join("\n");
  const reply = await componentLookup(source, { list: "inventory.list" }).query("Inventory.list");
  expect(reply.content).not.toContain("Exact slice");
  expect(reply.content).toContain("history: Item");
  expect(reply.content).toContain("units: number");
});

it.each([
  ["(keyof InventoryEditor)[]", ""],
  ["Page", "export type Page = Operations[];\nexport type Operations = keyof InventoryEditor;"]
])("preserves the remapped proxy keys visible through %s", async (output, declarations) => {
  const lookup = inventoryDeclarations(output, declarations);
  const reply = await lookup.query("Inventory.list");
  const source = lookupDeclaration(reply.content);
  await checkConsumer(
    [
      source,
      "declare const editor: InventoryEditor;",
      "async function consumer() {",
      "  const operations = await editor.list();",
      "  operations.includes('read');",
      "  // @ts-expect-error The internal command is exposed as read.",
      "  operations.includes('get');",
      "  // @ts-expect-error Other editor methods can also occur.",
      "  const narrowed: 'list'[] = operations;",
      "}"
    ].join("\n")
  );
  lookup.nextRound(reply.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it.each([
  ["{ operation: keyof Proxy }", "number"],
  ["{ operation: string }", "Awaited<ReturnType<Proxy['history']>>"]
])("keeps sibling signatures observed in %s and %s", async (input, output) => {
  const lookup = componentLookup(
    [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: Proxy; } } } }",
      `export interface InventoryCommands { list: ${input}; history: {} }`,
      `export interface InventoryOutputs { list: ${output}; history: number }`,
      "export type Proxy = { [K in keyof InventoryCommands]: (input: InventoryCommands[K]) => Promise<InventoryOutputs[K]> };"
    ].join("\n"),
    { list: "inventory.list", history: "inventory.history" }
  );
  const reply = await lookup.query("Inventory.list");
  const source = lookupDeclaration(reply.content);
  await checkConsumer(
    [
      source,
      "declare const editor: Proxy;",
      "async function consumer() {",
      "  (await editor.list({ operation: 'history' })).toFixed();",
      "  // @ts-expect-error The return type is still number.",
      "  (await editor.list({ operation: 'history' })).toUpperCase();",
      "}"
    ].join("\n")
  );
});

it("can still project a method when only an unrelated type or a local binding names the proxy", async () => {
  const lookup = inventoryDeclarations(
    "<InventoryEditor>(value: InventoryEditor) => keyof InventoryEditor",
    `export type Unused = keyof InventoryEditor;\nexport type Filler = "${"x".repeat(33000)}";`
  );
  expect((await lookup.query("Inventory.list")).content).toContain("Exact slice: Inventory.list");
});

it("does not narrow a shared mapped helper to the row exposed by its proxy", async () => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: {}; history: {} }",
    "export interface InventoryOutputs { list: keyof InventoryEditorMethod; history: number }",
    "export type InventoryEditorMethod = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };",
    "export type InventoryEditor = InventoryEditorMethod;"
  ].join("\n");
  const reply = await componentLookup(source, { list: "list", history: "history" }).query("Inventory.list");
  expect(reply.content).not.toContain("Exact slice");
  expect(reply.content).toContain("history: number");
});

it("supersedes earlier slices only when the full proxy fits", async () => {
  const makeLookup = (padding: number) => inventoryDeclarations("keyof InventoryEditor", "//" + "x".repeat(padding));
  const sample = await makeLookup(0).query("Inventory.list");
  const encoder = new TextEncoder();
  const remaining = MAX_READ_RESULT_BYTES - 1024 - encoder.encode(sample.content).byteLength;
  for (const padding of [remaining, remaining + 1]) {
    const lookup = makeLookup(padding);
    const reply = await lookup.query("Inventory.count", "Inventory.read", "Inventory.list");
    if (padding > remaining) {
      expect(reply.content).toContain("size; read if needed");
      expect(reply.content).toContain("Exact slice: Inventory.count");
      expect(reply.content).toContain("Exact slice: Inventory.read");
    } else {
      expect(reply.result).toMatchObject({
        value: { paths: ["declare/editor/ext/Inventory.d.ts"], alreadyPresent: ["Inventory.count", "Inventory.read"] }
      });
      expect(reply.content).not.toContain("Exact slice:");
      expect(reply.content).toContain("list: keyof InventoryEditor");
      expect([...lookup.claimed]).toEqual(["declare/editor/ext/Inventory.d.ts"]);
    }
    expect(encoder.encode(reply.content).byteLength).toBeLessThanOrEqual(MAX_READ_RESULT_BYTES);
    lookup.nextRound(reply.content);
    expect((await lookup.query("Inventory.count", "Inventory.read")).result).toMatchObject({
      value: { alreadyPresent: ["Inventory.count", "Inventory.read"] }
    });
  }
});

it("preserves the observed command and output key space in a single-method result", async () => {
  const lookup = inventoryDeclarations(
    "{ operations: (keyof InventoryCommands)[]; unavailable: Keys; request: Request<'list'> }",
    [
      "export type Keys = keyof InventoryOutputs;",
      "export type Request<K extends keyof InventoryCommands = keyof InventoryCommands> = K extends keyof InventoryCommands ? InventoryCommands[K] : never;",
      `export type Unrelated = "${"x".repeat(33000)}";`
    ].join("\n")
  );
  const reply = await lookup.query("Inventory.list");
  expect(reply.content).toContain("Exact slice: Inventory.list");
  const slice = lookupDeclaration(reply.content);
  await checkConsumer(
    [
      slice,
      "declare const editor: InventoryEditor;",
      "async function consumer() {",
      "  const result = await editor.list();",
      "  result.operations.includes('count');",
      "  const available: typeof result.unavailable = 'get';",
      "  // @ts-expect-error Unregistered operations are still rejected.",
      "  result.operations.includes('bogus');",
      "}"
    ].join("\n")
  );
});

it.each(["InventoryCommands", "InventoryOutputs"])(
  "preserves modifiers inherited by a DTO mapped over %s",
  async (table) => {
    const lookup = componentLookup(
      [
        "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
        "export interface InventoryCommands { list: {}; readonly history?: {} }",
        "export interface InventoryOutputs { list: Page; readonly history?: number }",
        `export type Labels = { [P in keyof ${table}]: string };`,
        "export type Page<T extends Labels = { list: string }> = { labels: Labels; defaults: T };",
        "export type InventoryEditor = { [K in keyof InventoryCommands]-?: () => Promise<InventoryOutputs[K]> };"
      ].join("\n"),
      { list: "inventory.list", history: "inventory.history" }
    );
    const reply = await lookup.query("Inventory.list");
    await checkConsumer(
      [
        lookupDeclaration(reply.content),
        "declare const editor: InventoryEditor;",
        "async function consumer() {",
        "  const { labels } = await editor.list();",
        "  labels.history?.toUpperCase();",
        "  // @ts-expect-error History is optional.",
        "  labels.history.toUpperCase();",
        "  // @ts-expect-error History is readonly.",
        "  labels.history = 'recent';",
        "}"
      ].join("\n")
    );
  }
);

it.each([
  ["this['count']", "result.toFixed();", "result.toUpperCase();"],
  ["(keyof this)[]", "result.includes('count');", "const subset: 'list'[] = result;"]
])("keeps sibling rows visible through %s", async (output, valid, invalid) => {
  const lookup = inventoryDeclarations(output, "");
  const reply = await lookup.query("Inventory.list");
  await checkConsumer(
    [
      lookupDeclaration(reply.content),
      "declare const editor: InventoryEditor;",
      "async function consumer() {",
      "  const result = await editor.list();",
      valid,
      "  // @ts-expect-error The result type depends on the original table.",
      invalid,
      "}"
    ].join("\n")
  );
});

function lookupDeclaration(content: string) {
  return content.match(/<dependency [^>]+>\n([\s\S]*?)\n<\/dependency>/)![1].replace(/^\d+: /gm, "");
}

// A syntactically valid projection can still change the set of legal callers.
async function checkConsumer(text: string) {
  const ts = await import("typescript");
  const options = { strict: true, types: [], noEmit: true, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile;
  host.getSourceFile = (file, ...args) =>
    file === "/consumer.ts" ? ts.createSourceFile(file, text, options.target, true) : read(file, ...args);
  const program = ts.createProgram(["/consumer.ts"], options, host);
  expect(program.getSemanticDiagnostics(program.getSourceFile("/consumer.ts")).map((d) => d.messageText)).toEqual([]);
}

it.each(["whole", "method", "dependency"])("invalidates a stale %s under the same path", async (change) => {
  const source = [
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: {} }",
    "export interface InventoryOutputs { list: Row }",
    "export interface Row { details: Catalog }",
    "export interface Catalog { quantity: number }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
  ].join("\n");
  const lookup = componentLookup(source, { list: "inventory.list" });
  const first = await lookup.query(change === "whole" ? "Inventory" : "Inventory.list");
  lookup.nextRound(first.content);
  lookup.module.source =
    change === "method" ? source.replace("list: Row", "list: { units: number }") : source.replace("quantity", "units");
  const fresh = await lookup.query("Inventory.list");
  expect(fresh.content).toContain("units: number");
  expect(fresh.content).not.toContain("Already present");
  lookup.nextRound(first.content + "\n" + fresh.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
});

it("restores a shared dependency after its owning sibling is compacted but the header survives", async () => {
  const lookup = componentLookup(
    [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
      "export interface InventoryCommands { list: {}; count: {}; get: {} }",
      "export interface InventoryOutputs { list: Row; count: number; get: Row }",
      "export interface Row { units: number }",
      "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
    ].join("\n"),
    { list: "inventory.list", count: "inventory.count", get: "inventory.get" }
  );
  const result = await lookup.query("Inventory.count", "Inventory.get", "Inventory.list");
  lookup.nextRound(result.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
  lookup.nextRound(result.content.replace(/<dependency path="[^"]*#Inventory\.get">[\s\S]*?<\/dependency>/, ""));
  expect((await lookup.query("Inventory.list")).content).toContain("units: number");
});

it("refreshes imported types even if the component and intermediate declarations are unchanged", async () => {
  const source = [
    'import type { Row } from "./row";',
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
    "export interface InventoryCommands { list: {} }",
    "export interface InventoryOutputs { list: Row }",
    "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
  ].join("\n");
  const stock = { id: "ext/stock.d.ts", source: "export interface Stock { quantity: number }", imports: [] };
  const row = {
    id: "ext/row.d.ts",
    source: 'import type { Stock } from "./stock"; export type Row = Stock;',
    imports: [stock.id]
  };
  const lookup = componentLookup(
    source,
    { list: "inventory.list" },
    { entries: [], modules: [row, stock] },
    { imports: [row.id] }
  );
  const first = await lookup.query("Inventory.list");
  expect(first.content).toContain("quantity: number");
  lookup.nextRound(first.content);
  expect((await lookup.query("Inventory.list")).content).toContain("Already present");
  stock.source = "export interface Stock { units: number }";
  const refreshed = await lookup.query("Inventory.list");
  expect(refreshed.content).toContain("units: number");
});

it("uses the runtime query owner when two extension modules mention the same component", async () => {
  const declaration = (unit: string) =>
    [
      "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { Inventory: InventoryEditor; } } } }",
      "export interface InventoryCommands { list: {} }",
      `export interface InventoryOutputs { list: { ${unit}: number } }`,
      "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
    ].join("\n");
  const owner = { id: "ext/owned.d.ts", source: declaration("units"), imports: [], toolNames: ["inventory.query"] };
  const lookup = componentLookup(
    declaration("decoy"),
    { list: "inventory.list" },
    {
      entries: [{ name: "editor.component.query", description: "Inventory", moduleId: owner.id }],
      modules: [owner]
    }
  );
  const reply = await lookup.query("Inventory.list");
  expect(reply.content).toContain("units: number");
  expect(reply.content).not.toContain("decoy");
});

it.each([
  ["Observed", "export type Observed = keyof InventoryEditor;"],
  ["Inherited", "export interface Inherited extends InventoryCommands {}"],
  ["Lookup", "export type Lookup = InventoryCommands[keyof InventoryCommands];"],
  ["this['count']", ""],
  ["Forward", "export type Forward = InventoryOutputs['count'];"]
])("offers the source when a whole-table dependency %s cannot fit", async (result, declaration) => {
  const lookup = inventoryDeclarations(result, declaration + '\nexport type Filler = "' + "x".repeat(33000) + '";');
  const reply = await lookup.query("Inventory.list");
  expect(reply.content).not.toContain("Exact slice");
  expect(reply.content).toContain("declare/editor/ext/Inventory.d.ts");
  expect(reply.content).toContain("size; read if needed");
});

it("keeps a shared result union when only a sibling consumes its success branch", async () => {
  const source = [
    "export interface InventoryCommands { list: {}; history: {} }",
    "export interface InventoryOutputs { list: number; history: number }",
    "export type Failure = { reason: string };",
    "export type InventoryResult<T> = { ok: true; value: T } | { ok: false; error: Failure };",
    "export interface InventoryEditor {",
    "  list(): Promise<InventoryResult<InventoryOutputs['list']>>;",
    "  history(): Promise<Extract<InventoryResult<number>, { ok: true }>>;",
    "}"
  ].join("\n");
  const lookup = componentLookup(source, { list: "list", history: "history" }, undefined, {
    imports: [],
    toolNames: ["inventory.query"]
  });
  const { content } = await lookup.query("Inventory.list");
  expect(content).toContain("Exact slice: Inventory.list");
  const slice = lookupDeclaration(content);
  await checkConsumer(
    [
      slice,
      "declare const editor: InventoryEditor;",
      "async function consumer() {",
      "  const result = await editor.list();",
      "  // @ts-expect-error A list call can fail.",
      "  result.value;",
      "  if (!result.ok) result.error.reason;",
      "  (await editor.history()).value;",
      "}"
    ].join("\n")
  );
});

it.each(["export type Extract<T, U> = T;", "export type Page = { previous: InventoryResult<number> };"])(
  "retains failures when another binding can observe them via %s",
  async (definition) => {
    const source = [
      definition,
      "export interface InventoryCommands { list: {} }",
      "export interface InventoryOutputs { list: " + (definition.includes("Page") ? "Page" : "number") + " }",
      "export type InventoryResult<T> = { ok: true; value: T } | { ok: false; reason: string };",
      "export interface InventoryEditor { list(): Promise<Extract<InventoryResult<InventoryOutputs['list']>, { ok: true }>> }"
    ].join("\n");
    const lookup = componentLookup(source, { list: "list" }, undefined, {
      imports: [],
      toolNames: ["inventory.query"]
    });
    expect((await lookup.query("Inventory.list")).content).toContain("ok: false");
  }
);

const registeredInventory = [
  "export interface InventoryCommands { list: {}; hidden: {} }",
  "export interface InventoryOutputs { list: Catalog; hidden: number }",
  "export type InventoryEditor = { [K in keyof InventoryCommands]: () => Promise<InventoryOutputs[K]> };"
].join("\n");

it.each([false, true])(
  "binds transitive global declarations and refreshes them after a change (cycle %s)",
  async (cycle) => {
    const catalog = {
      id: "ext/catalog.d.ts",
      source: "export {}; declare global { interface Catalog { units: number } }",
      imports: cycle ? ["ext/bridge.d.ts"] : []
    };
    if (cycle) catalog.source += ' import "./bridge";';
    const bridge = { id: "ext/bridge.d.ts", source: 'import "./catalog";', imports: [catalog.id] };
    const lookup = componentLookup(
      'import "./bridge";\n' + registeredInventory,
      { list: "list" },
      { entries: [], modules: [bridge, catalog] },
      { imports: [bridge.id], toolNames: ["inventory.query"] }
    );
    const first = await lookup.query("Inventory.list");
    expect(first.content).not.toContain("Exact slice");
    expect(first.content.match(/interface Catalog/g)).toHaveLength(1);
    lookup.nextRound(first.content);
    expect((await lookup.query("Inventory.list")).content).toContain("Already present");
    catalog.source = catalog.source.replace("units", "quantity");
    expect((await lookup.query("Inventory.list")).content).toContain("quantity: number");
  }
);

it("does not label unresolved type references as exact", async () => {
  const lookup = componentLookup(registeredInventory, { list: "list" }, undefined, {
    imports: [],
    toolNames: ["inventory.query"]
  });
  const result = await lookup.query("Inventory.list");
  expect(result.content).not.toContain("Exact slice");
  expect(result.content).toContain("declare/editor/ext/Inventory.d.ts");
});

it("uses registered lower-case component keys, aliases and method permissions without shadowing tools", async () => {
  const lookup = componentLookup(
    "declare global { namespace editor { namespace component { interface RegisteredComponentEditors { inventory: InventoryEditor; } } } }\n" +
      registeredInventory.replace("Catalog", "string"),
    { list: "inventory.list" },
    {
      entries: [{ name: "inventory.stats", description: "tool", moduleId: "tools/stats.d.ts" }],
      modules: [{ id: "tools/stats.d.ts", source: "export declare function stats(): number;", imports: [] }]
    },
    { imports: [], toolNames: ["inventory.query"] },
    "inventory"
  );
  const first = await lookup.query("inventory.list", "inventory.hidden", "inventory.stats");
  expect(first.content).toContain("Exact slice: inventory.list");
  expect(first.content).toContain("function stats()");
  expect(first.result).toMatchObject({ value: { notFound: ["inventory.hidden"] } });
  lookup.nextRound(first.content);
  expect((await lookup.query("inventoryEditor.list")).content).toContain("Already present");
  lookup.nextRound("");
  expect((await lookup.query("inventory")).content).toContain("interface InventoryCommands");
});

it.each(["missing", "barrel", "limit"])("declines exact slices across a %s dependency boundary", async (boundary) => {
  const root = boundary === "barrel" ? "index" : "0";
  const modules = Array.from({ length: boundary === "limit" ? 48 : 1 }, (_, index) => ({
    id: "ext/" + (index ? index : root) + ".d.ts",
    source: 'import "./' + (index + 1) + '";',
    imports: ["ext/" + (index + 1) + ".d.ts"]
  }));
  if (boundary !== "missing") {
    modules.push({ id: "ext/" + modules.length + ".d.ts", source: "export type Outside = string;", imports: [] });
  }
  const lookup = componentLookup(
    'import "./' + root + '";\n' + registeredInventory.replace("Catalog", "string"),
    { list: "list" },
    { entries: [], modules },
    { imports: [modules[0].id], toolNames: ["inventory.query"] }
  );
  const { content } = await lookup.query("Inventory.list");
  expect(content).not.toContain("Exact slice");
  expect(content).not.toContain("type Outside");
  expect(content).toContain("declare/editor/ext/Inventory.d.ts");
  expect(new TextEncoder().encode(content).byteLength).toBeLessThanOrEqual(MAX_READ_RESULT_BYTES);
  if (boundary === "barrel") {
    lookup.nextRound(content);
    expect((await lookup.query("Inventory.list")).content).toContain("Already present");
  }
});

it("preserves a pre-existing lower-case tool key that collides with a registered method", async () => {
  const id = "tools/stock.d.ts";
  const lookup = componentLookup(
    registeredInventory.replace("Catalog", "number"),
    { list: "component.list" },
    {
      entries: [{ name: "inventory.list", description: "Independent tool", moduleId: id }],
      modules: [{ id, source: "export declare function stock(): number;", imports: [] }]
    },
    { imports: [], toolNames: ["inventory.query"] },
    "inventory"
  );
  expect((await lookup.query("inventory.list")).content).toContain("function stock()");
});
