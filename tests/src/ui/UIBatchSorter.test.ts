import { UIBatchSorter } from "@galacean/engine-ui/src/component/UIBatchSorter";
import { Camera, Material, Shader, Sprite, Texture2D } from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Image, UICanvas, UITransform } from "@galacean/engine-ui";
import { addImage, addMask, createFixture, render } from "./uiMaskFixture";
import { Vector4 } from "@galacean/engine-math";
import { describe, expect, it } from "vitest";

function rect(minX: number, minY: number, maxX: number, maxY: number): Vector4 {
  return new Vector4(minX, minY, maxX, maxY);
}

function fakeElement(materialId: number, textureId: number | null, bounds: Vector4, scope?: { id: number }): any {
  return {
    _uiClip: scope,
    component: { _projectedBounds: bounds },
    material: { instanceId: materialId },
    texture: textureId === null ? null : { instanceId: textureId }
  };
}

function countBatches(elements: any[]): number {
  if (elements.length === 0) return 0;
  let batches = 1;
  for (let i = 1; i < elements.length; i++) {
    const a = elements[i - 1];
    const b = elements[i];
    const at = a.texture ? a.texture.instanceId : 0;
    const bt = b.texture ? b.texture.instanceId : 0;
    if (a.material.instanceId !== b.material.instanceId || at !== bt || a._uiClip !== b._uiClip) batches++;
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

  it("releases sorted elements, bounds and clip scopes from its reusable storage", () => {
    const items = [2, 1].map((id) => fakeElement(id, 1, rect(0, 0, 10, 10), { id }));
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

  it("clusters identical textures by clip scope on a shared shelf", () => {
    const scopes = [{ id: 4 }, { id: 5 }];
    const elements = [0, 1, 0, 1].map((id, i) => fakeElement(1, 1, rect(i * 20, 0, i * 20 + 10, 10), scopes[id]));
    const [a, b, c, d] = elements;
    UIBatchSorter.sort(elements);
    expect(elements).toEqual([a, c, b, d]);
    expect(countBatches(elements)).toBe(2);
  });

  it("preserves hierarchy for overlapping scopes with identical material and texture", () => {
    const scopes = [{ id: 4 }, { id: 5 }];
    const items = [1, 0, 1, 0].map((id, i) => fakeElement(1, 1, rect(i, 0, i + 20, 10), scopes[id]));
    const sorted = items.slice();
    UIBatchSorter.sort(sorted);
    expect(sorted).toEqual(items);
    expect(countBatches(sorted)).toBe(4);
  });

  it("batches alternating textures of edge-adjacent tiles in two draws", () => {
    const tiles = [1, 2, 1, 2].map((texture, i) => fakeElement(1, texture, rect(i * 50, 0, (i + 1) * 50, 50)));
    UIBatchSorter.sort(tiles);
    expect(countBatches(tiles)).toBe(2);
  });

  it("batches a coplanar button grid on a 30-degree rotated canvas in two draws", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    f.ui.transform.setRotation(0, 0, 30);
    const parent = addMask(f.ui, 128, 128).entity;
    const texture = new Texture2D(f.engine, 1, 1);
    texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
    const label = new Sprite(f.engine, texture);
    for (const y of [-14, 14]) {
      for (const x of [-22, 0, 22]) {
        for (const sprite of [f.sprite, label]) {
          const image = parent.createChild().addComponent(Image);
          image.sprite = sprite;
          (image.entity.transform as UITransform).size.set(sprite === label ? 18 : 20, sprite === label ? 24 : 26);
          image.entity.transform.setPosition(x, y, 0);
        }
      }
    }
    render(f);
    const canvas = f.ui.getComponent(UICanvas)!;
    expect(canvas._renderElements).toHaveLength(12);
    expect(canvas._batchedRenderElements).toHaveLength(2);
  });

  it.each([0, 1])("keeps a clipped canvas rect of width -%i on shelf zero", async (gap) => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    f.ui.transform.setRotation(0, 0, 45);
    const background = addImage(f, f.ui, 120, 120);
    background.setMaterial(background.getMaterial()!.clone());
    const mask = addMask(f.ui, 32, 80);
    const clipped = addImage(f, mask.entity, 32, 80, 32 + gap);
    render(f);
    const rect = clipped._canvasBounds;
    expect(rect.x - rect.z).toBe(gap);
    // The large background covers the empty rect's coordinates. Its higher material ID sorts last.
    expect(f.ui.getComponent(UICanvas)!._renderElements.map((e) => e.component)).toEqual([clipped, background]);
  });

  it("preserves order when disjoint local rectangles overlap along a perspective ray", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    camera.farClipPlane = 512;
    camera.entity.transform.setPosition(64, 64, 128);
    const back = addImage(f, f.ui, 12, 24, 32);
    const near = addImage(f, f.ui, 6, 12, 16);
    near.entity.transform.position.z = 64;
    const texture = new Texture2D(f.engine, 1, 1);
    texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
    near.sprite = new Sprite(f.engine, texture);
    const front = addImage(f, f.ui, 12, 24, 32);
    render(f);
    const canvas = f.ui.getComponent(UICanvas)!;
    expect(canvas._renderElements.map((element) => element.component)).toEqual([back, near, front]);
    expect(canvas._batchedRenderElements).toHaveLength(3);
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

it("keeps spatial sorting for 1024 ordinary images with frustum culling disabled", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  f.root.findByName("camera")!.getComponent(Camera)!.enableFrustumCulling = false;
  for (let i = 0; i < 1024; i++) {
    const image = addImage(f, f.ui, 2, 2, 4 * (i % 32) - 62);
    image.entity.transform.position.y = 4 * Math.floor(i / 32) - 62;
  }
  render(f);
  const canvas = f.ui.getComponent(UICanvas)!;
  const elements = canvas._renderElements.slice();
  expect(elements).toHaveLength(1024);
  // Replay the grid search using the coplanar bounds prepared by this camera.
  const sorter = UIBatchSorter as unknown as { _rectOverlap(a: Vector4, b: Vector4): boolean };
  const overlaps = sorter._rectOverlap;
  let comparisons = 0;
  sorter._rectOverlap = (a, b) => {
    comparisons++;
    return overlaps(a, b);
  };
  try {
    UIBatchSorter.sort(elements, true);
    expect(comparisons).toBeGreaterThan(0);
    expect(comparisons).toBeLessThan(16000);
  } finally {
    sorter._rectOverlap = overlaps;
  }
  // Computing bounds for sorting must still submit ordinary geometry behind the camera.
  const offscreen = elements[0].component;
  offscreen.entity.transform.position.z = 30;
  render(f);
  expect(canvas._renderElements.some((element) => element.component === offscreen)).toBe(true);
});
