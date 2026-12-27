import { Entity, EntityModifyFlags, WebGLEngine } from "@galacean/engine";
import { Image, UICanvas, UIGroup } from "@galacean/engine-ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("UI hierarchy notifications", () => {
  let engine: WebGLEngine;
  let canvas: UICanvas;
  let row: Entity;

  beforeEach(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    canvas = engine.sceneManager.activeScene.createRootEntity().addComponent(UICanvas);
    row = canvas.entity.createChild("row");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  function order(): string[] {
    return canvas["_getRenderers"]().map((renderer) => renderer.entity.name);
  }

  it("invalidates once per reorder, including after reading the order in the same frame", () => {
    const images = ["a", "b", "c"].map((name) => row.createChild(name).addComponent(Image));
    expect(order()).toEqual(["a", "b", "c"]);
    const invalidate = vi.spyOn(row, "_updateUIHierarchyVersion");

    images[2].entity.siblingIndex = 0;
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(order()).toEqual(["c", "a", "b"]);
    images[0].entity.siblingIndex = 2;
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(order()).toEqual(["c", "b", "a"]);

    for (const image of images) image.enabled = false;
    expect(order()).toEqual([]);
    invalidate.mockClear();
    row.createChild("empty");
    expect(invalidate).not.toHaveBeenCalled();
    for (const image of images) image.enabled = true;
    expect(order()).toEqual(["c", "b", "a"]);
    invalidate.mockClear();
    images[0].entity.siblingIndex = 0;
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(order()).toEqual(["a", "c", "b"]);
  });

  it("preserves the position of an observer that reads the canvas during dispatch", () => {
    row.createChild("a").addComponent(Image);
    const b = row.createChild("b");
    expect(order()).toEqual(["a"]);
    const read = vi.fn(() => order());
    row._registerModifyListener(read);
    b.addComponent(Image);
    expect(order()).toEqual(["a", "b"]);

    // b's listeners were registered last and must invalidate before read runs.
    b.siblingIndex = 0;
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveReturnedWith(["b", "a"]);
    row._unRegisterModifyListener(read);
    row._unRegisterModifyListener(read);
    const invalidate = vi.spyOn(row, "_updateUIHierarchyVersion");
    b.siblingIndex = 1;
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(order()).toEqual(["a", "b"]);
  });

  it("dispatches Child to overridden listeners", () => {
    const onChild = vi.fn();
    class CustomImage extends Image {
      override _rootCanvasListener(flag: number, entity: Entity): void {
        if (flag === EntityModifyFlags.Child) onChild(entity);
        super._rootCanvasListener(flag, entity);
      }
    }
    row.createChild("a").addComponent(Image);
    const b = row.createChild("b").addComponent(CustomImage);
    expect(order()).toEqual(["a", "b"]);
    b.entity.siblingIndex = 0;
    expect(onChild).toHaveBeenCalledTimes(1);
    expect(onChild).toHaveBeenCalledWith(row);
    expect(order()).toEqual(["b", "a"]);
  });

  it("rebinds every renderer when the parent canvas and group change", () => {
    const images = ["a", "b"].map((name) => row.createChild(name).addComponent(Image));
    expect(order()).toEqual(["a", "b"]);
    const other = engine.sceneManager.activeScene.createRootEntity().addComponent(UICanvas);
    const group = other.entity.addComponent(UIGroup);
    group.alpha = 0.25;

    row.parent = other.entity;
    expect(order()).toEqual([]);
    expect(other["_getRenderers"]()).toEqual(images);
    for (const image of images) {
      expect(image._getRootCanvas()).toBe(other);
      expect(image._getGlobalAlpha()).toBe(0.25);
    }
    group.enabled = false;
    for (const image of images) expect(image._getGlobalAlpha()).toBe(1);
  });
});
