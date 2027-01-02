import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { historyFixture } from "./runtime-history-fixture";
vi.hoisted(() => {
  (globalThis as any).window ??= {};
});
afterEach(() => vi.restoreAllMocks());

const child = "main.scene.meta/legacy.txt";
async function setup(documents: Record<string, string> = {}) {
  const f = await historyFixture(new Map(), documents);
  onTestFinished(f.dispose);
  return f;
}

it("replays partial and complete legacy cleanup in order, including an earlier unrelated edit", async () => {
  const sibling = "main.scene.meta/another.txt";
  const initial = { [child]: "old", [sibling]: "kept", "note.txt": "before" };
  const f = await setup(initial);
  const note = f.editor.beginEdit("note", f.signal);
  await note.documents!.write("note.txt", "after");
  await f.commit(note);
  for (const path of [child, sibling]) {
    const edit = f.editor.beginEdit(path, f.signal);
    await edit.documents!.delete(path);
    await f.commit(edit);
    // The host copy must not share path evidence with the history stack.
    edit.captureUndo()[0].legacyMetadataPaths?.splice(0);
  }
  async function move(direction: "undo" | "redo", transactionIds: string[]) {
    const tx = f.editor.beginEdit(crypto.randomUUID(), f.signal);
    await tx.moveHistory({ direction, transactionIds });
    await f.commit(tx);
  }
  await move("undo", [sibling]);
  expect(f.project.projectPackage.documents).toEqual({ [sibling]: "kept", "note.txt": "after" });
  await move("undo", [child, "note"]);
  expect(f.project.projectPackage.documents).toEqual(initial);
  await move("redo", ["note", child, sibling]);
  expect(f.project.projectPackage.documents).toEqual({ "note.txt": "after" });
});

it("restores serialized host patches only for the recorded child paths", async () => {
  const f = await setup({ [child]: "old" });
  const cleanup = f.editor.beginEdit("cleanup", f.signal);
  await cleanup.documents!.delete(child);
  await f.commit(cleanup);
  const patch = JSON.parse(JSON.stringify(cleanup.captureUndo()));
  const next = await setup(f.project.projectPackage.documents);
  for (const invalid of [
    [{ document: child, content: "old" }],
    [...patch, { document: "main.scene.meta/new.txt", content: "new" }]
  ]) {
    const tx = next.editor.beginEdit(crypto.randomUUID(), next.signal);
    await tx.restoreUndo(invalid);
    await expect(next.commit(tx)).rejects.toThrow("main.scene.meta");
    tx.discard();
    expect(next.project.history.query().undo).toEqual([]);
    expect(next.project.projectPackage.documents).toEqual({});
  }
  const restore = next.editor.beginEdit("restore", next.signal);
  await restore.restoreUndo(patch);
  await next.commit(restore);
  expect(next.project.projectPackage.documents).toEqual({ [child]: "old" });
});

it("never introduces a collision with an asset first created by a runtime owner after cleanup", async () => {
  const path = "config.json.meta/legacy.txt";
  const f = await setup({ [path]: "old" });
  const cleanup = f.editor.beginEdit("cleanup", f.signal);
  await cleanup.documents!.delete(path);
  await f.commit(cleanup);
  const owner = f.project.ownRuntimeAsset(
    { virtualPath: "config.json", type: "JSON", path: "runtime-world:config" },
    "project"
  );
  try {
    await owner.update(() => ({ content: "{}", value: 1 }));
    const before = f.project.history.query();
    const undo = f.editor.beginEdit("undo", f.signal);
    await undo.moveHistory({ direction: "undo", transactionIds: ["cleanup"] });
    await expect(f.commit(undo)).rejects.toThrow("config.json.meta");
    undo.discard();
    expect(f.project.history.query()).toEqual(before);
    expect(f.project.projectPackage.documents).toEqual({});
    expect(f.project.projectPackage.contents["config.json"]).toBe("{}");
  } finally {
    owner.dispose();
  }
});
