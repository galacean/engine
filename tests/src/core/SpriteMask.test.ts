import {
  Camera,
  RendererUpdateFlags,
  Sprite,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteMaskLayer,
  SpriteRenderer,
  Texture2D
} from "@galacean/engine-core";
import { Rect, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { beforeEach, describe, expect, it } from "vitest";

describe("SpriteMask", async () => {
  const canvas = document.createElement("canvas");
  const engine = await WebGLEngine.create({ canvas: canvas });
  const scene = engine.sceneManager.activeScene;

  engine.run();

  beforeEach(() => {
    scene.createRootEntity("root");
  });

  it("Constructor", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);

    expect(spriteMask instanceof SpriteMask).to.eq(true);
    expect(spriteMask.sprite).to.eq(null);
    expect(spriteMask.flipX).to.eq(false);
    expect(spriteMask.flipY).to.eq(false);
  });

  it("get set sprite", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    const texture = new Texture2D(engine, 100, 100, undefined, undefined, false);
    const sprite = new Sprite(engine, texture);
    spriteMask.sprite = sprite;
    expect(spriteMask.sprite).to.eq(sprite);
    spriteMask.sprite = sprite;
    expect(spriteMask.sprite).to.eq(sprite);
    spriteMask.sprite = null;
    expect(spriteMask.sprite).to.eq(null);
  });

  it("get set size", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    expect(spriteMask.width).to.eq(0);
    expect(spriteMask.height).to.eq(0);

    const texture2d = new Texture2D(engine, 100, 200, undefined, undefined, false);
    const sprite = new Sprite(engine, texture2d);
    spriteMask.sprite = sprite;
    expect(spriteMask.width).to.eq(1);
    expect(spriteMask.height).to.eq(2);

    spriteMask.sprite = null;
    expect(spriteMask.width).to.eq(0);
    expect(spriteMask.height).to.eq(0);

    spriteMask.width = 10;
    spriteMask.height = 20;
    expect(spriteMask.width).to.eq(10);
    expect(spriteMask.height).to.eq(20);
  });

  it("get set alphaCutoff", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    spriteMask.alphaCutoff = 1.0;

    expect(spriteMask.alphaCutoff).to.eq(1.0);
  });

  it("get set flip", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    spriteMask.flipX = true;
    spriteMask.flipY = true;

    expect(spriteMask.flipY).to.eq(true);
    expect(spriteMask.flipY).to.eq(true);
  });

  it("get set maskLayer", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    spriteMask.influenceLayers = SpriteMaskLayer.Layer10;
    expect(spriteMask.influenceLayers).to.eq(SpriteMaskLayer.Layer10);
  });

  it("counts a mask only once across receivers using different layers that it influences", async () => {
    const engine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      graphicDeviceOptions: { stencil: true }
    });
    try {
      engine.canvas.setResolution(32, 32);
      const root = engine.sceneManager.activeScene.createRootEntity();
      const camera = root.createChild().addComponent(Camera);
      camera.isOrthographic = true;
      camera.orthographicSize = 1;
      camera.entity.transform.setPosition(0, 0, 10);
      const texture = new Texture2D(engine, 1, 1);
      texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
      const sprite = new Sprite(engine, texture);
      const mask = root.createChild().addComponent(SpriteMask);
      mask.sprite = sprite;
      mask.width = mask.height = 2;
      mask.influenceLayers = SpriteMaskLayer.Layer0 | SpriteMaskLayer.Layer1;

      for (let i = 0; i < 3; i++) {
        const receiver = root.createChild().addComponent(SpriteRenderer);
        receiver.sprite = sprite;
        receiver.width = receiver.height = 2;
        receiver.priority = i;
        receiver.maskLayer = 1 << i;
        receiver.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
        receiver.color.set(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0, 1);
      }
      engine.update();
      const gl = engine._hardwareRenderer.gl;
      const pixel = new Uint8Array(4);
      gl.readPixels(16, 16, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      expect(Array.from(pixel)).toEqual([0, 255, 0, 255]);
    } finally {
      engine.destroy();
    }
  });

  it("get spriteMask bounds", () => {
    const rootEntity = scene.getRootEntity();
    const texture2D = new Texture2D(engine, 200, 300, undefined, undefined, false);
    const sprite = new Sprite(engine, texture2D);
    const spriteMask = rootEntity.addComponent(SpriteMask);
    expect(Vector3.equals(spriteMask.bounds.min, new Vector3(0, 0, 0))).to.eq(true);
    expect(Vector3.equals(spriteMask.bounds.max, new Vector3(0, 0, 0))).to.eq(true);
    spriteMask.sprite = sprite;
    spriteMask.width = 4;
    spriteMask.height = 5;
    sprite.pivot = new Vector2(0.5, 0.5);
    expect(Vector3.equals(spriteMask.bounds.min, new Vector3(-2, -2.5, 0))).to.eq(true);
    expect(Vector3.equals(spriteMask.bounds.max, new Vector3(2, 2.5, 0))).to.eq(true);
    sprite.pivot = new Vector2(0, 0);
    expect(Vector3.equals(spriteMask.bounds.min, new Vector3(0, 0, 0))).to.eq(true);
    expect(Vector3.equals(spriteMask.bounds.max, new Vector3(4, 5, 0))).to.eq(true);
    sprite.pivot = new Vector2(1, 1);
    expect(Vector3.equals(spriteMask.bounds.min, new Vector3(-4, -5, 0))).to.eq(true);
    expect(Vector3.equals(spriteMask.bounds.max, new Vector3(0, 0, 0))).to.eq(true);
  });

  it("DirtyFlag", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    const texture2d = new Texture2D(engine, 100, 200, undefined, undefined, false);
    const sprite = new Sprite(engine);
    spriteMask.sprite = sprite;
    // @ts-ignore
    const property = SpriteMask._textureProperty;
    expect(spriteMask.shaderData.getTexture(property)).to.eq(null);
    sprite.texture = texture2d;
    expect(spriteMask.shaderData.getTexture(property)).to.eq(texture2d);

    // @ts-ignore
    spriteMask._dirtyUpdateFlag &= ~RendererUpdateFlags.WorldVolume;
    sprite.width = 10;
    // @ts-ignore
    expect(!!(spriteMask._dirtyUpdateFlag & RendererUpdateFlags.WorldVolume)).to.eq(true);

    // @ts-ignore
    spriteMask._dirtyUpdateFlag &= ~SpriteMaskUpdateFlags.WorldVolumeAndUV;
    sprite.region = new Rect();
    // @ts-ignore
    expect(!!(spriteMask._dirtyUpdateFlag & SpriteMaskUpdateFlags.WorldVolumeAndUV)).to.eq(true);

    // @ts-ignore
    spriteMask._dirtyUpdateFlag &= ~SpriteMaskUpdateFlags.WorldVolumeAndUV;
    sprite.atlasRegionOffset = new Vector4();
    // @ts-ignore
    expect(!!(spriteMask._dirtyUpdateFlag & SpriteMaskUpdateFlags.WorldVolumeAndUV)).to.eq(true);

    // @ts-ignore
    spriteMask._dirtyUpdateFlag &= ~SpriteMaskUpdateFlags.UV;
    sprite.atlasRegion = new Rect();
    // @ts-ignore
    expect(!!(spriteMask._dirtyUpdateFlag & SpriteMaskUpdateFlags.UV)).to.eq(true);

    // @ts-ignore
    spriteMask._dirtyUpdateFlag &= ~SpriteMaskUpdateFlags.WorldVolumeAndUV;
    sprite.pivot = new Vector2(0.3, 0.2);
    // @ts-ignore
    expect(!!(spriteMask._dirtyUpdateFlag & SpriteMaskUpdateFlags.WorldVolumeAndUV)).to.eq(true);
  });

  it("clone", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    const texture2d = new Texture2D(engine, 100, 200, undefined, undefined, false);
    const sprite = new Sprite(engine, texture2d);
    spriteMask.sprite = sprite;

    const rootEntityClone = rootEntity.clone();
    const spriteMaskClone = rootEntityClone.getComponents(SpriteMask, []);
    expect(spriteMaskClone[spriteMaskClone.length - 1].sprite).to.deep.eq(spriteMask.sprite);
  });

  it("destroy", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    spriteMask.sprite = new Sprite(engine, new Texture2D(engine, 100, 200, undefined, undefined, false));
    spriteMask.destroy();
    expect(spriteMask.sprite).to.eq(null);
  });

  it("_render", () => {
    const rootEntity = scene.getRootEntity();
    const spriteMask = rootEntity.addComponent(SpriteMask);
    const texture2d = new Texture2D(engine, 100, 200, undefined, undefined, false);
    const context = { camera: { engine: { _maskManager: { addSpriteMask: () => {} } } } };
    // @ts-ignore
    spriteMask._render(context);
    // @ts-ignore
    const subChunk = spriteMask._subChunk;
    const vertices = subChunk.chunk.vertices;
    const positions: Array<Vector3> = [];
    const uvs: Array<Vector2> = [];
    let index = subChunk.vertexArea.start;
    for (let i = 0; i < 4; ++i) {
      positions.push(new Vector3(vertices[index], vertices[index + 1], vertices[index + 2]));
      uvs.push(new Vector2(vertices[index + 3], vertices[index + 4]));
      index += 9;
    }
    expect(positions[0]).to.deep.eq(new Vector3(0, 0, 0));
    expect(positions[1]).to.deep.eq(new Vector3(0, 0, 0));
    expect(positions[2]).to.deep.eq(new Vector3(0, 0, 0));
    expect(positions[3]).to.deep.eq(new Vector3(0, 0, 0));

    expect(uvs[0]).to.deep.eq(new Vector2(0, 0));
    expect(uvs[1]).to.deep.eq(new Vector2(0, 0));
    expect(uvs[2]).to.deep.eq(new Vector2(0, 0));
    expect(uvs[3]).to.deep.eq(new Vector2(0, 0));
    expect(spriteMask.bounds.min).to.deep.eq(new Vector3(0, 0, 0));
    expect(spriteMask.bounds.max).to.deep.eq(new Vector3(0, 0, 0));

    const sprite = new Sprite(engine, texture2d);
    spriteMask.sprite = sprite;
    // @ts-ignore
    spriteMask._render(context);
    positions.length = 0;
    uvs.length = 0;
    index = subChunk.vertexArea.start;
    for (let i = 0; i < 4; ++i) {
      positions.push(new Vector3(vertices[index], vertices[index + 1], vertices[index + 2]));
      uvs.push(new Vector2(vertices[index + 3], vertices[index + 4]));
      index += 9;
    }
    expect(positions[0]).to.deep.eq(new Vector3(-0.5, -1, 0));
    expect(positions[1]).to.deep.eq(new Vector3(0.5, -1, 0));
    expect(positions[2]).to.deep.eq(new Vector3(-0.5, 1, 0));
    expect(positions[3]).to.deep.eq(new Vector3(0.5, 1, 0));
    expect(uvs[0]).to.deep.eq(new Vector2(0, 1));
    expect(uvs[1]).to.deep.eq(new Vector2(1, 1));
    expect(uvs[2]).to.deep.eq(new Vector2(0, 0));
    expect(uvs[3]).to.deep.eq(new Vector2(1, 0));
    expect(spriteMask.bounds.min).to.deep.eq(new Vector3(-0.5, -1, 0));
    expect(spriteMask.bounds.max).to.deep.eq(new Vector3(0.5, 1, 0));
  });
});

/**
 * @remarks Extends `RendererUpdateFlags`.
 */
enum SpriteMaskUpdateFlags {
  /** UV. */
  UV = 0x2,
  /** Automatic Size. */
  AutomaticSize = 0x4,
  /** WorldVolume and UV. */
  WorldVolumeAndUV = 0x3,
  /** All. */
  All = 0x7
}
