import { WebGLEngine } from "@galacean/engine";
import { Camera, Font, TextRenderer } from "@galacean/engine-core";
import { Vector3 } from "@galacean/engine-math";
import { assert, describe, beforeAll, expect, it, afterAll } from "vitest";

describe("Font", function () {
  let engine: WebGLEngine;
  let textRenderer: TextRenderer;

  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });

    const rootEntity = engine.sceneManager.activeScene.createRootEntity("root");
    const camera = rootEntity.addComponent(Camera);
    rootEntity.transform.setPosition(0, 0, 10);
    rootEntity.transform.lookAt(new Vector3(0, 0, 0));

    textRenderer = rootEntity.createChild("TextRenderer").addComponent(TextRenderer);

    engine.run();
  });

  it("Font constructor", () => {
    // Test that Font constructor works correctly.
    expect(() => {
      new Font(engine, "TestFont");
      new Font(engine);
      new Font(engine, undefined);
    }).not.to.throw();
  });

  it("Font createFromOS", () => {
    // Test that createFromOS returns null, while the name is empty string or undefined.
    expect(Font.createFromOS(engine, "")).to.be.null;
    expect(Font.createFromOS(engine, undefined)).to.be.null;

    const sysFont = Font.createFromOS(engine, "Arial");
    const sysFont2 = Font.createFromOS(engine, "Arial Black");
    const sysFont3 = Font.createFromOS(engine, "Rockwell");

    // Test that fonts are same object, while call createFromOS with same parameter.
    expect(Font.createFromOS(engine, "Arial")).to.be.eq(sysFont);
    expect(Font.createFromOS(engine, "Arial Black")).to.be.eq(sysFont2);
    expect(Font.createFromOS(engine, "Rockwell")).to.be.eq(sysFont3);

    // Test font name is right.
    expect(sysFont.name).to.eq("Arial");
    expect(sysFont2.name).to.eq("Arial Black");
    expect(sysFont3.name).to.eq("Rockwell");
  });

  it("releases the renderer's font and evicts the destroyed instance from the cache", () => {
    const font = Font.createFromOS(engine, "FontLifetime");
    assert.isNotNull(font);
    textRenderer.font = font;
    expect(font.destroy()).toBe(false);

    textRenderer.entity.destroy();
    expect(font.destroy()).toBe(true);
    expect(font.destroyed).toBe(true);
    const replacement = Font.createFromOS(engine, "FontLifetime");
    assert.isNotNull(replacement);
    expect(replacement).not.toBe(font);
  });

  afterAll(() => {
    engine.destroy();
  });
});
