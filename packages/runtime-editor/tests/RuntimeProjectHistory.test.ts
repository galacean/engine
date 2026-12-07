import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild-wasm";
import { describe, expect, it } from "vitest";
import { RuntimeProjectHistory } from "../src/project/runtime-project-history";

describe("RuntimeProjectHistory deduplication and byte budget", () => {
  it("restores adjacent snapshots and isolates binary history from caller mutations", () => {
    const history = new RuntimeProjectHistory();
    const s0 = "A".repeat(1024);
    const s1 = "B".repeat(1024);
    const s1Copy = ("B" + "B".repeat(1023)).slice(0);
    const s2 = "C".repeat(1024);
    const binBefore = new Uint8Array([1, 2, 3]);
    const binAfter = new Uint8Array([4, 5, 6]);

    history.accept(
      "tx-1",
      [{ path: "Scene/Main.scene", content: s0 }, { path: "bin.dat", content: binBefore }],
      [{ path: "Scene/Main.scene", content: s1 }, { path: "bin.dat", content: binAfter }]
    );
    // Mutating caller's Uint8Array after accept must not affect stored history.
    binBefore[0] = 99;
    binAfter[0] = 88;

    history.accept(
      "tx-2",
      [{ path: "Scene/Main.scene", content: s1Copy }],
      [{ path: "Scene/Main.scene", content: s2 }]
    );

    const undo2 = history.patch({ direction: "undo", transactionIds: ["tx-2"] });
    const undo1 = history.patch({ direction: "undo", transactionIds: ["tx-2", "tx-1"] });
    expect(undo2[0]).toMatchObject({ path: "Scene/Main.scene", content: s1 });
    expect(undo1.find((i) => "path" in i && i.path === "Scene/Main.scene")).toMatchObject({ content: s0 });
    expect(undo1.find((i) => "path" in i && i.path === "bin.dat")).toMatchObject({
      content: new Uint8Array([1, 2, 3])
    });

  });

  it("loads immutable assets into the execution patch without retaining them after undo and redo", async () => {
    const history = new RuntimeProjectHistory({ maxBytes: 3 });
    const asset = { virtualPath: "asset.bin", path: "remote.bin", type: "Buffer" as const };
    const previous = Uint8Array.of(1, 2, 3, 4);
    const replacement = Uint8Array.of(5);
    const undo = { direction: "undo" as const, transactionIds: ["replace"] };
    const redo = { direction: "redo" as const, transactionIds: undo.transactionIds };
    history.accept(
      "replace",
      [{ path: asset.virtualPath, file: asset }],
      [{ path: asset.virtualPath, content: replacement }]
    );

    const patch = await history.resolve(undo, async () => previous);
    expect(patch).toEqual([{ path: asset.virtualPath, file: asset, content: previous }]);
    const [resolved] = patch;
    if (!("path" in resolved)) throw new Error("Expected a resolved asset");
    expect(resolved.content).not.toBe(previous);
    history.accept("undo", [], [], undo);
    expect(history.patch(redo)).toEqual([{ path: asset.virtualPath, content: replacement }]);
    history.accept("redo", [], [], redo);

    expect(history.patch(undo)).toEqual([{ path: asset.virtualPath, file: asset }]);
    expect(await history.resolve(undo, async () => previous)).toEqual(patch);
    await expect(
      history.resolve(undo, async () => {
        history.accept("interleaved", [{ path: "next.json" }], [{ path: "next.json", content: "" }]);
        return previous;
      })
    ).rejects.toThrow(/contiguous next transaction IDs/);
  });

  it("shares heap storage for independently parsed equal strings across asset paths", async () => {
    const { outputFiles } = await build({
      stdin: {
        resolveDir: fileURLToPath(new URL(".", import.meta.url)),
        contents: `
          import { RuntimeProjectHistory } from "../src/project/runtime-project-history.ts";

          const history = new RuntimeProjectHistory();
          const assetCount = 40;
          const payload = JSON.stringify("x".repeat(1024 * 1024));
          global.gc();
          const baseline = process.memoryUsage().heapUsed;
          for (let i = 0; i < assetCount; i++) {
            const path = "asset-" + i + ".json";
            history.accept("tx-" + i, [{ path }], [{ path, content: JSON.parse(payload) }]);
          }
          global.gc();
          const retainedBytes = process.memoryUsage().heapUsed - baseline;
          const total = history.query().undo.length;
          process.stdout.write(JSON.stringify({ total, retainedBytes }));
        `
      },
      bundle: true,
      format: "esm",
      platform: "node",
      write: false
    });
    const result = execFileSync(process.execPath, ["--expose-gc", "--input-type=module"], {
      input: outputFiles![0]!.text,
      encoding: "utf8",
      timeout: 10_000
    });
    const { total, retainedBytes } = JSON.parse(result) as { total: number; retainedBytes: number };

    // All entries must survive. The heap ceiling allows GC noise but rules out 40 separate 1 MiB allocations.
    expect(total).toBe(40);
    expect(retainedBytes).toBeLessThan(8 * 1024 * 1024);
  });

  it("evicts oldest undo entries beyond maxBytes while always keeping at least one entry", () => {
    // Each unique string is 1000 chars * 2 bytes = 2000 bytes.
    // With deduplication: N transactions share intermediate strings -> (N + 1) unique strings.
    // Budget 6500 bytes fits 3 unique strings (2 transactions: s0->s1, s1->s2 = 6000 bytes),
    // and evicts tx-1 when tx-3 (s2->s3 -> 8000 bytes) arrives.
    const history = new RuntimeProjectHistory({ maxEntries: 50, maxBytes: 6500 });
    const mk = (ch: string) => ch.repeat(1000);

    history.accept("tx-1", [{ path: "Scene/Main.scene", content: mk("a") }], [{ path: "Scene/Main.scene", content: mk("b") }]);
    history.accept("tx-2", [{ path: "Scene/Main.scene", content: mk("b") }], [{ path: "Scene/Main.scene", content: mk("c") }]);
    expect(history.query().undo.map((e) => e.transactionId)).toEqual(["tx-2", "tx-1"]);

    history.accept("tx-3", [{ path: "Scene/Main.scene", content: mk("c") }], [{ path: "Scene/Main.scene", content: mk("d") }]);
    expect(history.query().undo.map((e) => e.transactionId)).toEqual(["tx-3", "tx-2"]);

    // Even a single entry larger than maxBytes is retained so the latest edit remains undoable.
    const tinyBudget = new RuntimeProjectHistory({ maxEntries: 50, maxBytes: 100 });
    tinyBudget.accept("tx-big", [{ path: "Scene/Main.scene", content: mk("x") }], [{ path: "Scene/Main.scene", content: mk("y") }]);
    expect(tinyBudget.query().undo.map((e) => e.transactionId)).toEqual(["tx-big"]);
  });
});
