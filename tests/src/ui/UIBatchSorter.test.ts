import { UIBatchSorter } from "@galacean/engine-ui/src/component/UIBatchSorter";
import { Camera, Material, RenderElement, Shader, Sprite, Texture2D } from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Image, UICanvas, UITransform } from "@galacean/engine-ui";
import { addImage, addMask, createCustomShader, createFixture, render } from "./uiMaskFixture";
import { Vector4 } from "@galacean/engine-math";
import { describe, expect, it } from "vitest";

function rect(minX: number, minY: number, maxX: number, maxY: number): Vector4 {
  return new Vector4(minX, minY, maxX, maxY);
}

function fakeMask(instanceId: number) {
  return { instanceId };
}

function fakeElement(
  materialId: number,
  textureId: number | null,
  bounds: Vector4,
  mask: ReturnType<typeof fakeMask> | null = null
): any {
  return Object.assign(new RenderElement(), {
    component: { _sortBounds: bounds, _mask: mask },
    material: { instanceId: materialId },
    texture: textureId === null ? null : { instanceId: textureId }
  });
}

function countBatches(elements: any[]): number {
  if (elements.length === 0) return 0;
  let batches = 1;
  for (let i = 1; i < elements.length; i++) {
    const a = elements[i - 1];
    const b = elements[i];
    const at = a.texture ? a.texture.instanceId : 0;
    const bt = b.texture ? b.texture.instanceId : 0;
    if (a.material.instanceId !== b.material.instanceId || at !== bt || a.component._mask !== b.component._mask)
      batches++;
  }
  return batches;
}

describe("UIBatchSorter", () => {
  it("empty input is a no-op", () => {
    const elements: any[] = [];
    expect(() => UIBatchSorter.sort(elements)).to.not.throw();
    expect(elements.length).to.equal(0);
  });

  it("single element is unchanged", () => {
    const elements = [fakeElement(1, 1, rect(0, 0, 10, 10))];
    UIBatchSorter.sort(elements);
    expect(elements.length).to.equal(1);
    expect(elements[0].material.instanceId).to.equal(1);
  });

  it("releases sorted elements and bounds from its reusable storage", () => {
    const items = [2, 1].map((id) => fakeElement(id, 1, rect(0, 0, 10, 10), fakeMask(id)));
    UIBatchSorter.sort(items);
    expect(UIBatchSorter["_entries"].every((entry) => entry.element === null && entry.bounds === null)).toBe(true);
    expect(UIBatchSorter["_grid"].every((row) => row.every((cell) => cell.length === 0))).toBe(true);
    expect(UIBatchSorter["_dirtyCells"]).toHaveLength(0);
  });

  it("non-overlapping interleaved buttons cluster by material", () => {
    // 4 (bg, txt) buttons, non-overlapping → optimal: 2 batches (all bg, all txt)
    const elements = [
      fakeElement(1, 1, rect(0, 0, 100, 100)),
      fakeElement(2, 2, rect(10, 10, 90, 50)),
      fakeElement(1, 1, rect(200, 0, 300, 100)),
      fakeElement(2, 2, rect(210, 10, 290, 50)),
      fakeElement(1, 1, rect(0, 200, 100, 300)),
      fakeElement(2, 2, rect(10, 210, 90, 250)),
      fakeElement(1, 1, rect(200, 200, 300, 300)),
      fakeElement(2, 2, rect(210, 210, 290, 250))
    ];
    UIBatchSorter.sort(elements);
    expect(countBatches(elements)).to.equal(2);
  });

  it("overlapping batch-compatible elements stay in one batch", () => {
    const elements = [
      fakeElement(1, 1, rect(0, 0, 100, 100)),
      fakeElement(1, 1, rect(50, 50, 150, 150)),
      fakeElement(1, 1, rect(80, 80, 180, 180))
    ];
    UIBatchSorter.sort(elements);
    expect(countBatches(elements)).to.equal(1);
  });

  it("identical-material overlap preserves hierarchy order", () => {
    const e0 = fakeElement(1, 1, rect(0, 0, 100, 100));
    const e1 = fakeElement(1, 1, rect(0, 0, 100, 100));
    const e2 = fakeElement(1, 1, rect(0, 0, 100, 100));
    const elements = [e0, e1, e2];
    UIBatchSorter.sort(elements);
    expect(elements).to.deep.equal([e0, e1, e2]);
  });

  it("incompatible overlap forces strict hierarchy order", () => {
    const e0 = fakeElement(1, 1, rect(0, 0, 100, 100));
    const e1 = fakeElement(2, 2, rect(0, 0, 100, 100));
    const e2 = fakeElement(3, 3, rect(0, 0, 100, 100));
    const elements = [e0, e1, e2];
    UIBatchSorter.sort(elements);
    expect(elements).to.deep.equal([e0, e1, e2]);
  });

  it("transitive overlap (A-B, B-C, A∩C=∅) keeps hierarchy", () => {
    const e0 = fakeElement(1, 1, rect(0, 0, 100, 100));
    const e1 = fakeElement(2, 2, rect(50, 0, 150, 100));
    const e2 = fakeElement(3, 3, rect(120, 0, 220, 100));
    const elements = [e0, e1, e2];
    UIBatchSorter.sort(elements);
    expect(elements).to.deep.equal([e0, e1, e2]);
    expect(countBatches(elements)).to.equal(3);
  });

  it("isolated clusters batch independently", () => {
    // (A,B) overlap at left, (C,D) overlap at right; A,C share material; B,D share material
    const elements = [
      fakeElement(1, 1, rect(0, 0, 100, 100)),
      fakeElement(2, 2, rect(0, 0, 100, 100)),
      fakeElement(1, 1, rect(200, 0, 300, 100)),
      fakeElement(2, 2, rect(200, 0, 300, 100))
    ];
    UIBatchSorter.sort(elements);
    expect(countBatches(elements)).to.equal(2);
  });

  it("rect spanning multiple grid cells still detects overlap", () => {
    // canvasLongestEdge=200 → gridSize=20; A (400×400) spans 20×20 cells
    const elements = [fakeElement(1, 1, rect(0, 0, 400, 400)), fakeElement(2, 2, rect(200, 200, 300, 300))];
    UIBatchSorter.sort(elements);
    expect(elements[0].material.instanceId).to.equal(1);
    expect(elements[1].material.instanceId).to.equal(2);
  });

  it("complex 2x3 button grid yields 2 batches", () => {
    const elements: any[] = [];
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 3; c++) {
        const x = c * 200;
        const y = r * 200;
        elements.push(fakeElement(1, 1, rect(x, y, x + 100, y + 100)));
        elements.push(fakeElement(2, 2, rect(x + 10, y + 10, x + 90, y + 50)));
      }
    }
    UIBatchSorter.sort(elements);
    expect(countBatches(elements)).to.equal(2);
  });

  it("clusters identical textures by mask on a shared shelf", () => {
    const masks = [fakeMask(4), fakeMask(5)];
    const elements = [0, 1, 0, 1].map((id, i) => fakeElement(1, 1, rect(i * 20, 0, i * 20 + 10, 10), masks[id]));
    const [a, b, c, d] = elements;
    UIBatchSorter.sort(elements);
    expect(elements).toEqual([a, c, b, d]);
    expect(countBatches(elements)).toBe(2);
  });

  it("preserves hierarchy for overlapping masks with identical material and texture", () => {
    const masks = [fakeMask(4), fakeMask(5)];
    const items = [1, 0, 1, 0].map((id, i) => fakeElement(1, 1, rect(i, 0, i + 20, 10), masks[id]));
    const sorted = items.slice();
    UIBatchSorter.sort(sorted);
    expect(sorted).toEqual(items);
    expect(countBatches(sorted)).toBe(4);
  });

  it("preserves every overlapping pair in a shuffled layout with different textures and masks", () => {
    let seed = 19;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const masks = [1, 2, 3, 4].map(fakeMask);
    const items = Array.from({ length: 64 }, (_, i) => {
      const x = random() % 43,
        y = random() % 47;
      return fakeElement(1, i % 3, rect(x, y, x + 13, y + 13), masks[i % 4]);
    });
    const sorted = items.slice();
    UIBatchSorter.sort(sorted);
    const order = new Map(sorted.map((element, i) => [element, i]));
    for (let i = 0; i < items.length; i++) {
      const a = items[i].component._sortBounds;
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j].component._sortBounds;
        if (a.x < b.z && a.z > b.x && a.y < b.w && a.w > b.y) {
          expect(order.get(items[i])).toBeLessThan(order.get(items[j])!);
        }
      }
    }
  });

  it("batches alternating textures of edge-adjacent tiles in two draws", () => {
    const tiles = [1, 2, 1, 2].map((texture, i) => fakeElement(1, texture, rect(i * 50, 0, (i + 1) * 50, 50)));
    UIBatchSorter.sort(tiles);
    expect(countBatches(tiles)).toBe(2);
  });

  it("missing texture treated as id 0", () => {
    const elements = [fakeElement(1, null, rect(0, 0, 50, 50)), fakeElement(1, null, rect(100, 0, 150, 50))];
    expect(() => UIBatchSorter.sort(elements)).to.not.throw();
    expect(countBatches(elements)).to.equal(1);
  });
});

it("keeps sorting the canvas when a material imports the built-in UI pass", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
  const texture = new Texture2D(f.engine, 1, 1);
  texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  const alternate = new Sprite(f.engine, texture);
  const canvas = f.ui.getComponent(UICanvas)!;
  let first: Image | undefined;
  for (let i = 0; i < 1024; i++) {
    const image = addImage(f, f.ui, 3, 3, (i % 32) * 4 - 62);
    image.entity.transform.position.y = Math.floor(i / 32) * 4 - 62;
    image.sprite = i % 2 === 0 ? f.sprite : alternate;
    first ??= image;
  }
  render(f);
  expect(canvas._batchedRenderElements).toHaveLength(2);

  const original = first!.getMaterial()!.shader.subShaders[0].passes[0];
  const wrapper = Shader.create(`Shader "Test/OverlayUIUsePass" {
    SubShader "Default" { UsePass "2D/UIDefault/Default/Default" }
  }`)!;
  expect(wrapper.subShaders[0].passes[0]).toBe(original);
  first!.setMaterial(new Material(f.engine, wrapper));
  render(f);
  expect(canvas._batchedRenderElements).toHaveLength(3);
});

it("keeps axis-aligned camera frustum boundaries inclusive after a camera move", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  const image = addImage(f, f.ui, 20, 20, 74);
  const canvas = f.ui.getComponent(UICanvas)!;
  render(f);
  expect(canvas._renderElements).toHaveLength(1);
  camera.entity.transform.position.x -= 1;
  render(f);
  expect(canvas._renderElements).toHaveLength(0);
  camera.entity.transform.position.x += 1;
  image.entity.transform.position.z = 20;
  render(f);
  expect(canvas._renderElements).toHaveLength(0);
});

it("keeps earlier camera draws in the same sort space as a masked draw", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const back = addImage(f, f.ui, 40, 40);
  const middle = addImage(f, f.ui, 40, 40);
  const texture = new Texture2D(f.engine, 1, 1);
  texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  middle.sprite = new Sprite(f.engine, texture);
  const mask = addMask(f.ui, 20, 20);
  const front = addImage(f, mask.entity, 40, 40);
  render(f);
  const order = f.ui.getComponent(UICanvas)!._renderElements.map((element) => element.component.instanceId);
  expect(order).toEqual([back.instanceId, middle.instanceId, front.instanceId]);
});

it("preserves camera draw order when a shader can move a disjoint image over its siblings", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const canvas = f.ui.getComponent(UICanvas)!;
  const back = addImage(f, f.ui, 16, 16);
  const middle = addImage(f, f.ui, 16, 16, 32);
  const front = addImage(f, f.ui, 16, 16);
  const shader = createCustomShader("Test/UIDisplacedImage");
  middle.setMaterial(new Material(f.engine, shader));
  render(f);
  expect(canvas._batchedRenderElements).toHaveLength(2);

  shader.subShaders[0].passes[0].setTag("spriteDisableBatching", true);
  render(f);
  const order = canvas._renderElements.map((element) => element.component.instanceId);
  expect(order).toEqual([back.instanceId, middle.instanceId, front.instanceId]);
});

it("keeps spatial sorting for 1024 ordinary images with frustum culling disabled", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  f.root.findByName("camera")!.getComponent(Camera)!.enableFrustumCulling = false;
  const texture = new Texture2D(f.engine, 1, 1);
  texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  const alternate = new Sprite(f.engine, texture);
  for (let i = 0; i < 1024; i++) {
    const image = addImage(f, f.ui, 2, 2, 4 * (i % 32) - 62);
    if (i % 2) image.sprite = alternate;
    image.entity.transform.position.y = 4 * Math.floor(i / 32) - 62;
  }
  render(f);
  const canvas = f.ui.getComponent(UICanvas)!;
  const elements = canvas._renderElements.slice();
  expect(elements).toHaveLength(1024);
  expect(canvas._batchedRenderElements).toHaveLength(2);
  // Replay the grid search using the coplanar bounds prepared by this camera.
  const sorter = UIBatchSorter as unknown as { _rectOverlap(a: Vector4, b: Vector4): boolean };
  const overlaps = sorter._rectOverlap;
  let comparisons = 0;
  sorter._rectOverlap = (a, b) => {
    comparisons++;
    return overlaps(a, b);
  };
  try {
    UIBatchSorter.sort(elements);
    expect(comparisons).toBeGreaterThan(0);
    expect(comparisons).toBeLessThan(16000);
  } finally {
    sorter._rectOverlap = overlaps;
  }
  // Computing bounds for sorting must still submit ordinary geometry behind the camera, with empty sort bounds.
  const offscreen = elements[0].component as Image;
  offscreen.entity.transform.position.z = 30;
  render(f);
  expect(canvas._renderElements.some((element) => element.component === offscreen)).toBe(true);
  expect(offscreen._sortBounds.x).toBeGreaterThan(offscreen._sortBounds.z);
});
