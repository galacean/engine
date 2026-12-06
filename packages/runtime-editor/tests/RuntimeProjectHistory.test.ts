import { describe, expect, it } from "vitest";
import { RuntimeProjectHistory } from "../src/project/runtime-project-history";

describe("RuntimeProjectHistory deduplication and byte budget", () => {
  it("deduplicates adjacent immutable string references while cloning Uint8Array payloads", () => {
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

    // Verify internal adjacent before/after share exact string reference (no duplicate allocation).
    const rawUndo = (history as unknown as { undo: Array<{ before: any[]; after: any[] }> }).undo;
    expect(Object.is(rawUndo[1].before[0].content, rawUndo[0].after[0].content)).toBe(true);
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
