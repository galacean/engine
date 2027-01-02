import { expect, it, vi } from "vitest";
import {
  SeedWorldViewSnapshots,
  buildViewEntityTree,
  createViewAnnotation,
  rasterizeViewRegion,
  type ViewFrame,
  type ViewAnnotation,
  type ViewRegion
} from "../src/world/SeedWorldViewSnapshot";

const polygon: ViewRegion = {
  kind: "polygon",
  points: [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 2 },
    { x: 0, y: 2 }
  ]
};
const annotation: ViewAnnotation = {
  points: [
    { x: 0, y: 0 },
    { x: 1, y: 1 }
  ],
  width: 0.3, color: "#71e6ff"
};
function fixture() {
  const pixels = [1, 1, 2, 2, 1, 1, 2, 2, 0, 0, 2, 2, 0, 0, 0, 0];
  const refs = [
    { entityId: 10, componentId: 11, componentType: "SkinnedMeshRenderer" },
    { entityId: 20, componentId: 21, componentType: "MeshRenderer" }
  ];
  return {
    image: { texture: {} as import("@galacean/engine").Texture2D, width: 2, height: 2, dispose: vi.fn(),
      export: vi.fn(async (marks: readonly ViewAnnotation[]) => ({ width: 2, height: 2,
        blob: new Blob([JSON.stringify(marks)], { type: "image/jpeg" }) })) }, width: 4, height: 4,
    identities: { identityBits: 14, estimatedPosition: () => undefined,
      byteLength: 64,
      read: vi.fn((x: number, y: number, width: number, height: number) => {
        const out = new Uint8Array(width * height * 4);
        for (let iy = 0; iy < height; iy++) for (let ix = 0; ix < width; ix++)
          out[(iy * width + ix) * 4] = pixels[(y + iy) * 4 + x + ix]!;
        return out;
      }),
      resolve: (id: number) => refs[id - 1], dispose: vi.fn()
    }
  } satisfies ViewFrame;
}

it("never exports during capture, pinning, editing or undo; caches each submitted immutable revision", async () => {
  const frame = fixture(), views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const shot = await views.capture();
  views.setAttachment(shot.snapshotId, [annotation]);
  views.setAttachment(shot.snapshotId, []);
  views.setAttachment(shot.snapshotId, [annotation]);
  expect(frame.image.export).not.toHaveBeenCalled();
  expect(frame.identities.read).not.toHaveBeenCalled();
  expect(views.budget.stats.image).toBe(0);
  const selected = views.acquireAttachments()!;
  expect(frame.image.export).not.toHaveBeenCalled();
  const first = await selected.export();
  const again = await selected.export();
  expect(first[0].image.blob).toBe(again[0].image.blob);
  expect(frame.image.export).toHaveBeenCalledOnce();
  views.acquireImage(first[0].imagePath!).release();
  views.setAttachment(shot.snapshotId, []);
  views.setAttachment(shot.snapshotId, [annotation]);
  const redo = views.acquireAttachments()!;
  expect((await redo.export())[0].imagePath).toBe(first[0].imagePath);
  expect(frame.image.export).toHaveBeenCalledOnce();
  selected.release(); redo.release(); views.dispose();
  expect(frame.image.dispose).toHaveBeenCalledOnce();
  await Promise.resolve(); // Deferred GPU destruction settles before returning its reservation.
  expect(views.budget.stats.total).toBe(0);
});

it("reconnects an incomplete hit path in either order and exposes an unresolved parent", () => {
  const root = { entityId: 1, name: "parent", components: [] };
  const branch = { entityId: 2, name: "branch", components: [] };
  const leaf = { entityId: 3, name: "leaf", components: ["MeshRenderer"] };
  const shallow = { entityId: 1, componentId: 4, componentType: "MeshRenderer", entityPath: [root] };
  const deep = {
    entityId: 3,
    componentId: 5,
    componentType: "MeshRenderer",
    entityPath: [{ ...branch, parentId: 1 }, leaf]
  };
  expect(buildViewEntityTree([deep])).toMatchObject([{ entityId: 2, parentId: 1 }]);
  const expected = [{ entityId: 1, name: "parent", children: [{ entityId: 2, name: "branch", children: [leaf] }] }];
  expect(buildViewEntityTree([deep, shallow])).toEqual(expected);
  expect(buildViewEntityTree([shallow, deep])).toEqual(expected);
});

it("keeps the requested region page when disjoint branches exceed the entity tree budget", async () => {
  const count = 100;
  const frame = fixture();
  const views = new SeedWorldViewSnapshots(() => ({
    ...frame,
    width: count,
    height: 1,
    image: {
      ...frame.image,
      width: count,
      height: 1,
      export: async () => ({ width: count, height: 1, blob: new Blob(["img"], { type: "image/jpeg" }) })
    },
    identities: {
      ...frame.identities,
      byteLength: count * 4,
      read(x, _y, width) {
        const pixels = new Uint8Array(width * 4);
        for (let i = 0; i < width; i++) pixels[i * 4] = x + i + 1;
        return pixels;
      },
      resolve(id) {
        const entityId = id * 100;
        return {
          entityId,
          componentId: entityId + 1,
          componentType: "MeshRenderer",
          entityPath: Array.from({ length: 16 }, (_, i) => ({
            entityId: entityId - 15 + i,
            name: `asset-node-${id}-${i}`,
            components: i === 15 ? ["MeshRenderer"] : []
          }))
        };
      }
    }
  }), () => "a");
  try {
    const shot = await views.snapshot(new AbortController().signal);
    const input = {
      file_path: shot.imagePath!,
      region: {
        kind: "polygon" as const,
        points: [{ x: 0, y: 0 }, { x: count, y: 0 }, { x: count, y: 1 }, { x: 0, y: 1 }]
      }
    };
    const smallPage = views.pick({ ...input, limit: 20 });
    expect(smallPage).toMatchObject({ matchedCount: count, nextOffset: 20, complete: false });
    expect(smallPage).toHaveProperty("entityTree");
    const fullPage = views.pick({ ...input, limit: count }) as Record<string, unknown>;
    expect(fullPage).toMatchObject({ matchedCount: count, complete: true, entityTreeTruncated: true });
    expect(fullPage.items).toHaveLength(count);
    expect(fullPage).not.toHaveProperty("entityTree");
  } finally {
    views.dispose();
  }
});

it("freezes marks at submission and retains textures while an unpinned export is still pending", async () => {
  const frame = fixture(), views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const shot = await views.capture();
  views.setAttachment(shot.snapshotId, [annotation]);
  let resolve!: (image: Awaited<ReturnType<typeof frame.image.export>>) => void;
  frame.image.export.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const selected = views.acquireAttachments()!, pending = selected.export();
  views.setAttachment(shot.snapshotId, []);
  views.removeAttachment(shot.snapshotId);
  views.beginTurn(100);
  expect(frame.image.dispose).not.toHaveBeenCalled();
  resolve({ width: 2, height: 2, blob: new Blob(["first"], {type:"image/jpeg"}) });
  const result = await pending;
  expect(result[0].metadata).not.toHaveProperty("annotations");
  expect(frame.image.export).toHaveBeenCalledWith([annotation]);
  selected.release();
  expect(frame.image.dispose).toHaveBeenCalledOnce();
  await Promise.resolve(); // Deferred GPU destruction settles before returning its reservation.
  expect(views.budget.stats.total).toBe(0);
});

it("releases a cancelled submission after its in-flight export and never resurrects disposed resources", async () => {
  for (const dispose of [false, true]) {
    const frame = fixture(), views = new SeedWorldViewSnapshots(() => frame, () => "a");
    const shot = await views.capture(); views.setAttachment(shot.snapshotId, []);
    let resolve!: (image: Awaited<ReturnType<typeof frame.image.export>>) => void;
    frame.image.export.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const selected = views.acquireAttachments()!, pending = selected.export();
    const assertion = expect(pending).rejects.toThrow();
    views.removeAttachment(shot.snapshotId); selected.release();
    if (dispose) views.dispose();
    resolve({width:2,height:2,blob:new Blob(["late"],{type:"image/jpeg"})});
    await assertion;
    expect(frame.image.dispose).toHaveBeenCalledOnce();
    await Promise.resolve(); // Deferred GPU destruction settles before returning its reservation.
  expect(views.budget.stats.total).toBe(0);
  }
});

it("can retry a failed export without losing the pinned photograph", async () => {
  const frame = fixture(), views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const shot = await views.capture(); views.setAttachment(shot.snapshotId, []);
  frame.image.export.mockRejectedValueOnce(new Error("readback failed"));
  const selected = views.acquireAttachments()!;
  await expect(selected.export()).rejects.toThrow("readback failed");
  expect(frame.image.dispose).not.toHaveBeenCalled();
  expect((await selected.export())[0].image.width).toBe(2);
  selected.release(); views.dispose();
  await Promise.resolve(); // Deferred GPU destruction settles before returning its reservation.
  expect(views.budget.stats.total).toBe(0);
});

async function submission(views: SeedWorldViewSnapshots) {
  const lease = views.acquireAttachments()!;
  const observations = await lease.export();
  for (const observation of observations) expect(observation.metadata).not.toHaveProperty("annotations");
  return { ...lease, observations };
}

it("queries the captured pixels after camera, catalog and world changes, with image-to-buffer mapping", async () => {
  let revision = "a",
    calls = 0;
  const views = new SeedWorldViewSnapshots(
    () => {
      calls++;
      return fixture();
    },
    () => revision
  );
  const { snapshotId } = await views.capture();
  const points = [
    { x: 0.25, y: 0.25 },
    { x: 1.25, y: 0.25 },
    { x: 0.25, y: 1.25 },
    { x: 2, y: 0 }
  ];
  const before = views.hitPoints(snapshotId, points);
  expect(before.hits.map((h) => h.status)).toEqual(["hit", "hit", "no-registered-hit", "outside-image"]);
  expect(before.hits[0]!.hit).toMatchObject({ ref: { entityId: 10 } });
  revision = "b";
  expect(views.hitPoints(snapshotId, points)).toEqual({ ...before, currentScene: false });
  expect(calls).toBe(1);
});
it("enumerates all visible identities, pages without losing counts and filters after visibility", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a"),
    id = (await views.capture()).snapshotId;
  const first = views.queryRegion(id, polygon, undefined, 0, 1);
  expect(first).toMatchObject({
    matchedCount: 2,
    selectedPixels: 16,
    unregisteredPixels: 6,
    complete: false,
    nextOffset: 1
  });
  expect(first.items[0]).toMatchObject({ ref: { entityId: 20 }, visiblePixels: 6 });
  const second = views.queryRegion(id, polygon, undefined, 1, 1);
  expect(second).toMatchObject({ complete: true, items: [{ ref: { entityId: 10 }, visiblePixels: 4 }] });
  expect(views.queryRegion(id, polygon, { componentTypes: ["SkinnedMeshRenderer"] }).items).toEqual(second.items);
  expect(views.queryRegion(id, polygon, { componentTypes: ["UnknownRenderer"] }).matchedCount).toBe(0);
});
it("keeps attachments pinned during task replacement and explicitly expires released observations", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a"),
    id = (await views.capture()).snapshotId;
  views.setAttachment(id, [annotation]);
  const task = await submission(views);
  views.clearAttachments();
  for (let i = 0; i < 4; i++) await views.capture();
  expect(views.hitPoints(id, [{ x: 0, y: 0 }]).hits[0]!.status).toBe("hit");
  expect(task.observations[0]!.imagePath).toContain(id);
  task.release();
  task.release();
  views.beginTurn(3);
  expect(() => views.hitPoints(id, [])).toThrow("SNAPSHOT_EXPIRED");
  views.dispose();
});
it("preserves open, near-closed and closed gestures exactly as freehand marks", async () => {
  for (const points of [
    [
      { x: 20, y: 20 },
      { x: 120, y: 20 },
      { x: 120, y: 120 },
      { x: 20, y: 120 },
      { x: 22, y: 25 }
    ],
    [
      { x: 20, y: 20 },
      { x: 120, y: 20 },
      { x: 120, y: 120 }
    ],
    [{ x: 20, y: 20 }],
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 0 }
    ]
  ]) {
    const mark = createViewAnnotation(points, 2);
    expect(mark).toEqual({ points, width: 6, color: "#71e6ff" });
    points[0]!.x += 1;
    expect(mark.points[0]!.x).not.toBe(points[0]!.x);
  }
});
it("rasterizes an open stroke as a capsule rather than closing a triangle", async () => {
  const mask = rasterizeViewRegion(
    {
      kind: "stroke",
      points: [
        { x: 2, y: 2 },
        { x: 8, y: 2 },
        { x: 8, y: 8 }
      ],
      radius: 1
    },
    10,
    10,
    10,
    10
  );
  expect(mask[2 * 10 + 5]).toBe(1);
  expect(mask[5 * 10 + 7]).toBe(1);
  expect(mask[4 * 10 + 5]).toBe(0);
  expect(() =>
    rasterizeViewRegion({ kind: "stroke", points: [{ x: NaN, y: 0 }], radius: 1 }, 10, 10, 10, 10)
  ).toThrow();
});

it("rejects oversized local vector history before replacing a usable attachment", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a");
  const id = (await views.capture()).snapshotId;
  views.setAttachment(id, [annotation]);
  const longStroke: ViewAnnotation = {
    width: 1, color: "#ff453a",
    points: Array.from({ length: 5000 }, () => ({ x: 1, y: 1 }))
  };
  expect(() => views.setAttachment(id, [longStroke])).toThrow("65536");
  const task = await submission(views);
  expect(JSON.parse(await task.observations[0]!.image.blob.text())).toEqual([annotation]);
  task.release();
});

it("attaches visual hints without automatically selecting refs or querying a region, even after the world changes", async () => {
  let revision = "a";
  const views = new SeedWorldViewSnapshots(fixture, () => revision);
  const id = (await views.capture()).snapshotId;
  const query = vi.spyOn(views, "queryRegion");
  revision = "b";
  views.setAttachment(id, [annotation]);
  const task = await submission(views);
  expect(query).not.toHaveBeenCalled();
  expect(await task.observations[0]!.image.blob.text()).toBe(JSON.stringify([annotation]));
  expect(task.observations[0]!.metadata).toMatchObject({
    capturedWorldState: "a",
    queryTool: "pick"
  });
  expect(task.observations[0]!.metadata).not.toHaveProperty("items");
  expect(task.observations[0]!.metadata).not.toHaveProperty("region");
  expect(views.hitPoints(id, [{ x: 0, y: 0 }]).hits[0]!.hit!.ref.entityId).toBe(10);
  task.release();
});
it("accepts an unmarked screenshot and retains the original image", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a");
  const id = (await views.capture()).snapshotId;
  views.setAttachment(id, []);
  const task = await submission(views);
  expect(await task.observations[0]!.image.blob.text()).toBe("[]");
  expect(task.observations[0]!.metadata).toMatchObject({ imageAnnotation: "none" });
  task.release();
});

it("retains a captured runtime identity without business classification and reports region screen bounds", async () => {
  const frame = fixture();
  const entityPath = [
    {
      entityId: 1,
      name: "PondRockB",
      components: ["PlaceModel"],
      authoring: {
        scene: "Main.scene",
        entityId: "authored-rock-b",
        componentQuery: { scene: "Main.scene", entityId: "authored-rock-b" }
      }
    },
    { entityId: 10, name: "stone_largeD", components: ["SkinnedMeshRenderer"] }
  ];
  const baseResolve = frame.identities.resolve;
  frame.identities.resolve = (id: number) => {
    const ref = baseResolve(id);
    return id === 1 && ref ? { ...ref, entityPath } : ref;
  };

  const views = new SeedWorldViewSnapshots(() => frame, () => "same-authoring-state");
  const id = (await views.capture()).snapshotId;
  const hit = views.hitPoints(id, [{ x: 0.25, y: 0.25 }]).hits[0]!.hit!;
  expect(hit.ref).toEqual({
    entityId: 10,
    componentId: 11,
    componentType: "SkinnedMeshRenderer",
    entityPath
  });
  expect(views.queryRegion(id, polygon, { componentTypes: ["SkinnedMeshRenderer"] }).items).toEqual([
    {
      ...hit,
      visiblePixels: 4,
      screenBounds: [0, 0, 1, 1],
      screenCenter: [0.5, 0.5]
    }
  ]);
  expect(views.queryRegion(id, polygon, { componentTypes: ["MeshRenderer"] }).items).toEqual([
    {
      ref: { entityId: 20, componentId: 21, componentType: "MeshRenderer" },
      visiblePixels: 6,
      screenBounds: [1, 0, 2, 1.5],
      screenCenter: [1.5, 0.8]
    }
  ]);
});

it("does not read any identity pixels at capture and coalesces nearby pointers", async () => {
  const frame = fixture(), views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const id = (await views.capture()).snapshotId;
  expect(frame.identities.read).not.toHaveBeenCalled();
  views.hitPoints(id, [{ x: 0, y: 0 }, { x: 1, y: 0 }]);
  expect(frame.identities.read).toHaveBeenCalledTimes(1);
  views.dispose();
  expect(frame.identities.dispose).toHaveBeenCalledTimes(1);
});
it("disposes evicted GPU frames and refuses to evict screenshots held by running tasks", async () => {
  const frames: ReturnType<typeof fixture>[] = [];
  const capture = vi.fn(() => { const frame = fixture(); frames.push(frame); return frame; });
  const views = new SeedWorldViewSnapshots(capture, () => "a", { memoryLimit: 4 * 72 });
  const old = (await views.capture()).snapshotId;
  await views.capture(); await views.capture();
  expect(frames[0]!.identities.dispose).toHaveBeenCalledTimes(1);
  expect(() => views.hitPoints(old, [])).toThrow("SNAPSHOT_EXPIRED");
  const releases: (() => void)[] = [];
  for (let i = 0; i < 4; i++) releases.push(views.pin((await views.capture()).snapshotId));
  const calls = capture.mock.calls.length;
  await expect(views.capture()).rejects.toThrow("IMAGE_MEMORY_LIMIT");
  expect(capture.mock.calls.length).toBe(calls + 1);
  releases.forEach(release => release());
  views.dispose();
  expect(frames.every(frame => frame.identities.dispose.mock.calls.length === 1)).toBe(true);
});
it("bounds total frozen texture bytes and releases a rejected allocation", async () => {
  const frame = fixture(); frame.identities.byteLength = 9 * 1024 * 1024;
  const views = new SeedWorldViewSnapshots(() => frame, () => "a", { memoryLimit: 8 * 1024 * 1024 });
  await expect(views.capture()).rejects.toThrow("IMAGE_MEMORY_LIMIT");
  expect(frame.identities.dispose).toHaveBeenCalledTimes(1);
});

it("keeps ordered independent photos, edits in place, and pins every submitted image until task completion", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a");
  const first = (await views.capture()).snapshotId;
  views.setAttachment(first, [annotation]);
  const second = (await views.capture()).snapshotId;
  views.setAttachment(second, []);
  const submitted = await submission(views);
  expect(submitted.observations.map(view => view.imagePath!.split("/")[2])).toEqual([first, second]);
  views.setAttachment(first, []);
  const edited = await submission(views);
  expect(edited.observations[0].imagePath).toContain(first);
  expect(JSON.parse(await submitted.observations[0].image.blob.text())).toEqual([annotation]);
  expect(JSON.parse(await edited.observations[0].image.blob.text())).toEqual([]);
  edited.release();
  views.removeAttachment(first);
  views.removeAttachment(second);
  expect(views.acquireAttachments()).toBeUndefined();
  for (let i = 0; i < 4; i++) await views.capture();
  expect(views.hitPoints(first, [{ x: 0, y: 0 }]).hits[0].status).toBe("hit");
  expect(views.hitPoints(second, [{ x: 0, y: 0 }]).hits[0].status).toBe("hit");
  submitted.release(); submitted.release();
  views.beginTurn(3);
  expect(() => views.hitPoints(first, [])).toThrow("SNAPSHOT_EXPIRED");
  expect(() => views.hitPoints(second, [])).toThrow("SNAPSHOT_EXPIRED");
});

it("enforces a shared configurable photo limit without replacing earlier references", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a", { maxPhotos: 4 });
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    const id = (await views.capture()).snapshotId;
    views.setAttachment(id, []);
    ids.push(id);
  }
  const extra = (await views.capture()).snapshotId;
  const releaseExtra = views.pin(extra);
  expect(() => views.setAttachment(extra, [])).toThrow("最多保留 4 张");
  const batch = await submission(views);
  expect(batch.observations.map(view => view.imagePath!.split("/")[2])).toEqual(ids);
  batch.release();
  views.removeAttachment(ids[1]);
  views.setAttachment(extra, []);
  const after = await submission(views);
  expect(after.observations.map(view => view.imagePath!.split("/")[2])).toEqual([ids[0], ids[2], ids[3], extra]);
  after.release(); releaseExtra(); views.dispose();
});


it("retains each stroke color and rejects alpha colors without replacing the attachment", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a");
  const id = (await views.capture()).snapshotId;
  const red = createViewAnnotation([{ x: 1, y: 1 }], 1, "#ff453a");
  const blue = createViewAnnotation([{ x: 0, y: 0 }], 1, "#4285ff");
  views.setAttachment(id, [red, blue]);
  expect(() => createViewAnnotation([{ x: 1, y: 1 }], 1, "#ff453a80")).toThrow("color");
  expect(() => views.setAttachment(id, [{ ...red, color: "rgba(255,0,0,0.5)" }])).toThrow("annotations");
  const task = await submission(views);
  expect(JSON.parse(await task.observations[0].image.blob.text())).toEqual([red, blue]);
  task.release(); views.dispose();
});


it("releases a late frame after cancellation or store disposal", async () => {
  for (const dispose of [false, true]) {
    let deliver!: (frame: ViewFrame) => void;
    const frame = fixture();
    const views = new SeedWorldViewSnapshots(() => new Promise(resolve => { deliver = resolve; }), () => "a");
    const controller = new AbortController();
    const result = views.capture(controller.signal);
    if (dispose) views.dispose(); else controller.abort();
    deliver(frame);
    await expect(result).rejects.toThrow();
    expect(frame.identities.dispose).toHaveBeenCalledTimes(1);
  }
});

it("retains an unpinned photo for two conversation turns, expires on the third, and waits for active leases", async () => {
  const frame = fixture(), views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const shot = await views.capture();
  views.setAttachment(shot.snapshotId, []);
  views.beginTurn(1);
  (await submission(views)).release();
  const task = views.acquireImage(shot.imagePath!);
  views.removeAttachment(shot.snapshotId);
  task.release();
  views.beginTurn(2);
  expect(views.hasImage(shot.imagePath!)).toBe(true);
  views.beginTurn(3);
  expect(views.hasImage(shot.imagePath!)).toBe(true);
  // A task that actually reads the picture refreshes its last-used turn.
  const active = views.acquireImage(shot.imagePath!);
  views.beginTurn(6);
  expect(frame.identities.dispose).not.toHaveBeenCalled();
  active.release();
  expect(frame.identities.dispose).toHaveBeenCalledOnce();
  expect(views.hasImage(shot.imagePath!)).toBe(false);
  await Promise.resolve(); // Deferred GPU destruction settles before returning its reservation.
  expect(views.budget.stats.total).toBe(0);
  expect(() => views.acquireImage(shot.imagePath!)).toThrow(/已过期/);
});

it("retains pinned photos indefinitely and expires untouched unpinned photos exactly at turn +3", async () => {
  const views = new SeedWorldViewSnapshots(fixture, () => "a");
  const first = await views.capture();
  views.setAttachment(first.snapshotId, []);
  views.beginTurn(1);
  (await submission(views)).release();
  views.acquireImage(first.imagePath!).release();
  views.beginTurn(20);
  expect(views.hasImage(first.imagePath!)).toBe(true);
  views.acquireImage(first.imagePath!).release();
  views.removeAttachment(first.snapshotId);
  views.beginTurn(21); views.beginTurn(22);
  expect(views.hasImage(first.imagePath!)).toBe(true);
  views.beginTurn(23);
  expect(views.hasImage(first.imagePath!)).toBe(false);
  await Promise.resolve(); // Deferred GPU destruction settles before returning its reservation.
  expect(views.budget.stats.total).toBe(0);
});

it("versions annotations without rewriting old messages or identity pixels and accounts all binary versions", async () => {
  const frame = fixture(), views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const shot = await views.capture();
  views.setAttachment(shot.snapshotId, [annotation]);
  views.beginTurn(1);
  const first = await submission(views);
  const oldId = first.observations[0].imagePath!;
  views.acquireImage(oldId).release();
  first.release();
  views.setAttachment(shot.snapshotId, [{...annotation,color:"#0000ff"}]);
  const second = await submission(views);
  expect(second.observations[0].imagePath).not.toBe(oldId);
  const old = views.acquireImage(oldId);
  expect(await old.observation.image.blob.text()).toBe(JSON.stringify([annotation]));
  expect(await second.observations[0].image.blob.text()).toBe(JSON.stringify([{...annotation,color:"#0000ff"}]));
  expect(old.observation.imagePath).toContain(shot.snapshotId);
  expect(frame.identities.read).not.toHaveBeenCalled();
  expect(views.budget.stats.image).toBe(first.observations[0].image.blob.size + second.observations[0].image.blob.size);
  old.release(); second.release(); views.removeAttachment(shot.snapshotId);
  views.beginTurn(4);
  await Promise.resolve(); // Deferred GPU destruction settles before returning its reservation.
  expect(views.budget.stats.total).toBe(0);
});

it("Agent snapshot uses the same captured frame and timestamp as user photos", async () => {
  const metadata = { capturedAt: "2026-11-04T09:30:00.000Z", viewer: { position: [1, 2, 3], forward: [0, 0, -1] } };
  const frame = {...fixture(), metadata}, capture = vi.fn(() => frame);
  const views = new SeedWorldViewSnapshots(capture, () => "a");
  const image = await views.snapshot(new AbortController().signal);
  expect(image.metadata).toMatchObject(metadata);
  expect(image.imagePath).toMatch(/^\.ai\/snapshots\//);
  expect(capture).toHaveBeenCalledOnce();
  expect(frame.identities.read).not.toHaveBeenCalled();
  expect(views.pick({file_path:image.imagePath!, points:[{x:0,y:0}]})).toMatchObject({...metadata,hits:[{status:"hit"}]});
  views.dispose(); await Promise.resolve(); expect(views.budget.stats.total).toBe(0);
});

it("bounds local vector history before accepting marks and does not leak leases at its byte limit", async () => {
  const views = new SeedWorldViewSnapshots(() => {
    const frame = fixture();
    frame.image.width = 768; frame.image.height = 432;
    return frame;
  }, () => "a");
  const first = await views.capture();
  views.setAttachment(first.snapshotId, []);
  const second = await views.capture();
  let low = 1, high = 5000;
  while (low < high) {
    const count = Math.ceil((low + high) / 2);
    try {
      views.setAttachment(second.snapshotId, [{ points: Array.from({ length: count }, (_, i) => ({ x: i % 2 ? 700 : 20, y: 50 + i % 200 })), width: 1, color: "#ff0000" }]);
      low = count;
    } catch { high = count - 1; }
  }
  views.setAttachment(second.snapshotId, [{ points: Array.from({ length: low }, (_, i) => ({ x: i % 2 ? 700 : 20, y: 50 + i % 200 })), width: 1, color: "#ff0000" }]);
  let failure: unknown;
  try { views.acquireAttachments()?.release(); } catch (error) { failure = error; }
  views.clearAttachments();
  await Promise.resolve();
  expect({ failure: failure ? String(failure) : null, snapshots: views.resourceStats.snapshots, total: views.budget.stats.total })
    .toEqual({ failure: null, snapshots: [], total: 0 });
});

it("preserves capture pose and time when a stored photo is exported or read again", async () => {
  const metadata = { capturedAt: "2026-11-04T09:30:00.000Z", viewer: { position: [1, 2, 3], forward: [0, 0, -1] } };
  const views = new SeedWorldViewSnapshots(() => ({ ...fixture(), metadata }), () => "a");
  const shot = await views.capture();
  views.setAttachment(shot.snapshotId, []);
  const lease = views.acquireAttachments()!;
  const [observation] = await lease.export();
  expect(observation.metadata).toMatchObject(metadata);
  const reread = views.acquireImage(observation.imagePath!);
  expect(reread.observation.metadata).toMatchObject(metadata);
  reread.release(); lease.release(); views.dispose();
});

it("reclaims only the least recently used unpinned frame and retries after deferred release", async () => {
  const frames: ReturnType<typeof fixture>[] = [];
  const views = new SeedWorldViewSnapshots(() => { const frame = fixture(); frames.push(frame); return frame; }, () => "a", {memoryLimit:140});
  const a = await views.snapshot(new AbortController().signal);
  const b = await views.snapshot(new AbortController().signal);
  views.acquireImage(a.imagePath!).release(); // A was used most recently.
  const c = await views.snapshot(new AbortController().signal);
  expect(views.hasImage(a.imagePath!)).toBe(true);
  expect(views.hasImage(b.imagePath!)).toBe(false);
  expect(views.hasImage(c.imagePath!)).toBe(true);
  expect(frames[0].identities.dispose).not.toHaveBeenCalled();
  expect(frames[1].identities.dispose).toHaveBeenCalledOnce();
  expect(views.budget.stats.total).toBeLessThanOrEqual(140);
  expect(views.budget.stats.peak).toBeLessThanOrEqual(140);
  views.dispose(); await Promise.resolve(); expect(views.budget.stats.total).toBe(0);
});

it("quantizes floating-point annotation coordinates cleanly so multi-circle freehand marks stay well below the 64 KiB cap", async () => {
  const hdFixture = () => {
    const base = fixture();
    return { ...base, image: { ...base.image, width: 768, height: 480 } };
  };
  const views = new SeedWorldViewSnapshots(hdFixture, () => "a");
  const { snapshotId } = await views.capture();
  // Verify 0.1px quantization preserves integer boundaries (never rounds past [0, width]) and avoids -0.
  const edgeMark = createViewAnnotation(
    [
      { x: -0.0, y: 0.049 },
      { x: 767.96, y: 479.94 }
    ],
    1.3333333333333333,
    "#ff453a"
  );
  expect(Object.is(edgeMark.points[0]!.x, -0)).toBe(false);
  expect(edgeMark.points).toEqual([
    { x: 0, y: 0 },
    { x: 768, y: 479.9 }
  ]);
  expect(edgeMark.width).toBe(4);
  expect(() => views.setAttachment(snapshotId, [edgeMark])).not.toThrow();

  // Simulate 6 full circles drawn with realistic unrounded IEEE-754 pointer coordinates at scale * 2 spacing (~380 pts/circle).
  const fullCircleMarks: ViewAnnotation[] = Array.from({ length: 6 }, (_, strokeIdx) => {
    const cx = 180 + (strokeIdx % 3) * 195.371293;
    const cy = 150 + Math.floor(strokeIdx / 3) * 180.618472;
    const pts = Array.from({ length: 380 }, (_, i) => {
      const a = (i / 380) * Math.PI * 2;
      return {
        x: cx + Math.cos(a) * 112.8371928371,
        y: cy + Math.sin(a) * 112.8371928371
      };
    });
    return createViewAnnotation(pts, 0.837219, "#ff453a");
  });
  const saved = views.setAttachment(snapshotId, fullCircleMarks);
  const serializedBytes = new TextEncoder().encode(JSON.stringify(saved)).byteLength;
  expect(saved.annotations).toHaveLength(6);
  expect(serializedBytes).toBeLessThan(65536);
  views.dispose();
});

it("merges pick entityPath chains into a single pruned entityTree, caps default region limit at 20, and bounds payload bytes", async () => {
  const authoring = {
    scene: "Main.scene",
    entityId: "building-group:1",
    componentQuery: { scene: "Main.scene", entityId: "building-group:1" }
  };
  const sharedPrefix = [
    { entityId: 1, name: "Seed World Runtime", components: ["SeedDemoFrame"] },
    { entityId: 2, name: "Seed World 1910587121", components: [] },
    { entityId: 3, name: "BuildingGroup", components: ["BuildingOutputOwner"], authoring }
  ];
  // 8x8 identity buffer holding 50 distinct visible entities sharing the same ancestor prefix.
  const refs = Array.from({ length: 50 }, (_, i) => ({
    entityId: 100 + i,
    componentId: 200 + i,
    componentType: "MeshRenderer",
    entityPath: [...sharedPrefix, { entityId: 100 + i, name: `wall-part-${i}`, components: ["MeshRenderer"] }]
  }));
  const frame: ViewFrame = {
    image: {
      texture: {} as import("@galacean/engine").Texture2D,
      width: 80,
      height: 80,
      dispose: vi.fn(),
      export: vi.fn(async () => ({ width: 80, height: 80, blob: new Blob(["img"], { type: "image/jpeg" }) }))
    },
    width: 8,
    height: 8,
    identities: {
      identityBits: 14,
      estimatedPosition: () => [1, 2, 3],
      byteLength: 256,
      read: (x, y, w, h) => {
        const out = new Uint8Array(w * h * 4);
        for (let iy = 0; iy < h; iy++)
          for (let ix = 0; ix < w; ix++) {
            const idx = (y + iy) * 8 + (x + ix);
            out[(iy * w + ix) * 4] = idx < 50 ? idx + 1 : 0;
          }
        return out;
      },
      resolve: (id) => refs[id - 1],
      dispose: vi.fn()
    }
  };
  const views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const shot = await views.snapshot(new AbortController().signal);

  // 1. Multi-point pick hitting the same entity 16 times emits entityTree once and strips entityPath from each hit.ref.
  const repeatedPoints = Array.from({ length: 16 }, () => ({ x: 5, y: 5 }));
  const pointsPick = views.pick({ file_path: shot.imagePath!, points: repeatedPoints }) as Record<string, unknown>;
  const hits = pointsPick.hits as Array<{ hit: { ref: Record<string, unknown> } }>;
  expect(hits).toHaveLength(16);
  expect(hits.every((h) => !("entityPath" in h.hit.ref))).toBe(true);
  expect(pointsPick.entityTree).toEqual([
    {
      entityId: 1,
      name: "Seed World Runtime",
      components: ["SeedDemoFrame"],
      children: [
        {
          entityId: 2,
          name: "Seed World 1910587121",
          children: [
            {
              entityId: 3,
              name: "BuildingGroup",
              components: ["BuildingOutputOwner"],
              authoring,
              children: [{ entityId: 100, name: "wall-part-0", components: ["MeshRenderer"] }]
            }
          ]
        }
      ]
    }
  ]);
  expect(JSON.stringify(pointsPick).length).toBeLessThan(3000);

  // 2. Region pick defaults to limit=20 (paginated), merges shared ancestors once, and stays compact.
  const regionPick = views.pick({
    file_path: shot.imagePath!,
    region: { kind: "polygon", points: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 80 }, { x: 0, y: 80 }] }
  }) as Record<string, unknown>;
  const items = regionPick.items as Array<{ ref: Record<string, unknown> }>;
  expect(regionPick.matchedCount).toBe(50);
  expect(items).toHaveLength(20);
  expect(regionPick.complete).toBe(false);
  expect(regionPick.nextOffset).toBe(20);
  expect(items.every((it) => !("entityPath" in it.ref))).toBe(true);
  const tree = regionPick.entityTree as Array<{ children: Array<{ children: Array<{ children: unknown[] }> }> }>;
  expect(tree).toHaveLength(1);
  expect(tree[0]!.children[0]!.children[0]!.children).toHaveLength(20);
  expect(JSON.stringify(regionPick).length).toBeLessThan(8000);

  views.dispose();
});

it("samples region estimatedPosition from an actual visible pixel of each object even when its centroid is occluded", async () => {
  // 3x3 buffer: outer 8 pixels are terrain (id=1), center pixel (1,1) is an occluding house (id=2).
  // Terrain's centroid is (1,1), which belongs to the house; queryRegion must sample an actual terrain pixel.
  const grid = [
    1, 1, 1,
    1, 2, 1,
    1, 1, 1
  ];
  const refs = [
    { entityId: 101, componentId: 201, componentType: "TerrainRenderer" },
    { entityId: 102, componentId: 202, componentType: "MeshRenderer" }
  ];
  const frame: ViewFrame = {
    image: {
      texture: {} as import("@galacean/engine").Texture2D,
      width: 30,
      height: 30,
      dispose: vi.fn(),
      export: vi.fn(async () => ({ width: 30, height: 30, blob: new Blob(["img"], { type: "image/jpeg" }) }))
    },
    width: 3,
    height: 3,
    identities: {
      identityBits: 14,
      estimatedPosition: (pixels, offset, x, y) => [pixels[offset]!, x, y],
      byteLength: 36,
      read: (x, y, w, h) => {
        const out = new Uint8Array(w * h * 4);
        for (let iy = 0; iy < h; iy++)
          for (let ix = 0; ix < w; ix++) out[(iy * w + ix) * 4] = grid[(y + iy) * 3 + (x + ix)]!;
        return out;
      },
      resolve: (id) => refs[id - 1],
      dispose: vi.fn()
    }
  };
  const views = new SeedWorldViewSnapshots(() => frame, () => "a");
  const shot = await views.snapshot(new AbortController().signal);
  const res = views.pick({
    file_path: shot.imagePath!,
    region: {
      kind: "polygon",
      points: [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
        { x: 30, y: 30 },
        { x: 0, y: 30 }
      ]
    }
  }) as {
    items: Array<{
      ref: { entityId: number };
      visiblePixels: number;
      estimatedPosition?: [number, number, number];
    }>;
  };
  expect(res.items).toHaveLength(2);
  const terrainItem = res.items.find((i) => i.ref.entityId === 101)!;
  const houseItem = res.items.find((i) => i.ref.entityId === 102)!;
  expect(terrainItem.visiblePixels).toBe(8);
  expect(terrainItem.estimatedPosition?.[0]).toBe(1);
  expect(terrainItem.estimatedPosition?.slice(1)).not.toEqual([1, 1]);
  expect(houseItem.visiblePixels).toBe(1);
  expect(houseItem.estimatedPosition).toEqual([2, 1, 1]);
  views.dispose();
});
