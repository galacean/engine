import { Sprite, SpriteDrawMode, SpriteTileMode, Texture2D } from "@galacean/engine-core";
import { Camera, Vector4, WebGLEngine } from "@galacean/engine";
import { CanvasRenderMode, Image, UICanvas, UITransform } from "@galacean/engine-ui";
import { afterAll, describe, expect, it } from "vitest";

describe("Image", async () => {
  const canvas = document.createElement("canvas");
  const engine = await WebGLEngine.create({ canvas: canvas });
  const webCanvas = engine.canvas;
  webCanvas.setResolution(750, 1334);
  const scene = engine.sceneManager.scenes[0];
  const root = scene.createRootEntity("root");

  const canvasEntity = root.createChild("canvas");
  const image = canvasEntity.addComponent(Image);

  afterAll(() => {
    engine.destroy();
  });

  it("Set and Get", () => {
    // Sprite
    const texture = new Texture2D(engine, 100, 100);
    const sprite = new Sprite(engine, texture);
    image.sprite = sprite;
    expect(image.sprite).to.eq(sprite);
    image.sprite = sprite;
    expect(image.sprite).to.eq(sprite);
    image.sprite = null;
    expect(image.sprite).to.eq(null);

    // Draw Mode
    image.drawMode = SpriteDrawMode.Simple;
    expect(image.drawMode).to.eq(SpriteDrawMode.Simple);
    image.drawMode = SpriteDrawMode.Sliced;
    expect(image.drawMode).to.eq(SpriteDrawMode.Sliced);
    image.drawMode = SpriteDrawMode.Tiled;
    expect(image.drawMode).to.eq(SpriteDrawMode.Tiled);

    // Tile Mode
    image.tileMode = SpriteTileMode.Adaptive;
    expect(image.tileMode).to.eq(SpriteTileMode.Adaptive);
    image.tileMode = SpriteTileMode.Continuous;
    expect(image.tileMode).to.eq(SpriteTileMode.Continuous);

    // Tiled Adaptive Threshold
    image.tiledAdaptiveThreshold = 0.5;
    expect(image.tiledAdaptiveThreshold).to.eq(0.5);
    image.tiledAdaptiveThreshold = -0.5;
    expect(image.tiledAdaptiveThreshold).to.eq(0);
    image.tiledAdaptiveThreshold = 1.5;
    expect(image.tiledAdaptiveThreshold).to.eq(1);
  });

  it("keeps compressed atlas images on top across batching grid boundaries", () => {
    const camera = root.createChild("camera");
    camera.addComponent(Camera);
    const canvas = root.createChild("canvas").addComponent(UICanvas);
    canvas.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
    canvas.referenceResolution.set(750, 1334);
    const texture = new Texture2D(engine, 20, 20);
    const plain = new Sprite(engine, texture);
    const trimmed = new Sprite(engine, texture);

    function addImage(position: number, size: number, sprite: Sprite): Image {
      const entity = canvas.entity.createChild("image");
      const image = entity.addComponent(Image);
      image.sprite = sprite;
      const transform = entity.transform as UITransform;
      transform.setPosition(position, position, 0);
      transform.size.set(size, size);
      return image;
    }

    const back = addImage(-100, 64, plain);
    back.getInstanceMaterial(); // Without overlap, the foreground material would sort first.
    const front = addImage(-100, 16, trimmed);
    // Place the pair at a quarter of the layout extent on both axes.
    for (let i = 0; i < 15; i++) addImage(i % 2 ? -199 : 199, 2, plain);

    try {
      for (const mode of [SpriteDrawMode.Sliced, SpriteDrawMode.Tiled]) {
        front.drawMode = mode;
        // The two 10px margins exceed the 16px image size on one axis.
        for (const offset of [new Vector4(0.25, 0, 0.25, 0), new Vector4(0, 0.25, 0, 0.25)]) {
          trimmed.atlasRegionOffset = offset;
          engine.update();
          const order = canvas._renderElements.map((element) => element.component);
          expect(order).to.include(back);
          expect(order.indexOf(front)).to.be.greaterThan(order.indexOf(back));
        }
      }
    } finally {
      canvas.entity.destroy();
      camera.destroy();
    }
  });

  it.each(["two textures", "middle material first", "front material first"])(
    "keeps the foreground visible over a trimmed middle image with %s",
    (batching) => {
      const camera = root.createChild("camera");
      camera.addComponent(Camera);
      const overlay = root.createChild("overlay").addComponent(UICanvas);
      overlay.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
      overlay.referenceResolution.set(webCanvas.width, webCanvas.height);
      const gl = canvas.getContext("webgl2")!;
      const pixel = new Uint8Array(4);

      function whiteTexture(): Texture2D {
        const texture = new Texture2D(engine, 20, 20, undefined, false);
        texture.setPixelBuffer(new Uint8Array(20 * 20 * 4).fill(255));
        return texture;
      }

      function addImage(texture: Texture2D, r: number, g: number, b: number): Image {
        const image = overlay.entity.createChild("image").addComponent(Image);
        image.sprite = new Sprite(engine, texture);
        image.color.set(r, g, b, 1);
        return image;
      }

      const texture = whiteTexture();
      const back = addImage(texture, 1, 0, 0);
      const shared = batching === "two textures" ? whiteTexture() : texture;
      const middle = addImage(shared, 0, 1, 0);
      const front = addImage(shared, 0, 0, 1);
      if (batching === "middle material first") {
        middle.getInstanceMaterial();
        front.getInstanceMaterial();
      } else if (batching === "front material first") {
        front.getInstanceMaterial();
        middle.getInstanceMaterial();
      }

      try {
        for (const horizontal of [true, false]) {
          // Only the trimmed image overlaps both the background and the foreground.
          const place = (image: Image, center: number, size: number) => {
            const transform = image.entity.transform as UITransform;
            transform.setPosition(horizontal ? center : 0, horizontal ? 0 : center, 0);
            transform.size.set(horizontal ? size : 16, horizontal ? 16 : size);
          };
          place(back, 0, 6);
          place(front, 5, 2);
          middle.sprite!.atlasRegionOffset = horizontal ? new Vector4(0.25, 0, 0.25, 0) : new Vector4(0, 0.25, 0, 0.25);
          const x = webCanvas.width / 2 + (horizontal ? 4 : 0);
          const y = webCanvas.height / 2 + (horizontal ? 0 : 4);
          for (const mode of [SpriteDrawMode.Sliced, SpriteDrawMode.Tiled]) {
            middle.drawMode = mode;
            // Two 10px margins leave reversed, coincident or ordered endpoints.
            for (const size of [16, 20, 24]) {
              place(middle, 0, size);
              engine.update();
              gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
              expect
                .soft([...pixel], `${SpriteDrawMode[mode]} ${horizontal ? "x" : "y"} ${size}`)
                .toEqual([0, 0, 255, 255]);
            }
          }
        }
      } finally {
        overlay.entity.destroy();
        camera.destroy();
      }
    }
  );

  it("Clone", () => {
    const imageEntity = canvasEntity.createChild("Image");
    const image = imageEntity.addComponent(Image);
    const sprite = new Sprite(engine, new Texture2D(engine, 100, 100));
    image.sprite = sprite;
    image.drawMode = SpriteDrawMode.Sliced;
    image.raycastEnabled = false;
    image.raycastPadding.set(1, 1, 1, 1);

    const cloneEntity = imageEntity.clone();
    const cloneImage = cloneEntity.getComponent(Image);

    expect(cloneImage.sprite).to.eq(sprite);
    expect(cloneImage.drawMode).to.eq(SpriteDrawMode.Sliced);
    expect(cloneImage.raycastEnabled).to.eq(false);
    expect(cloneImage.raycastPadding.x).to.eq(1);
    expect(cloneImage.raycastPadding.y).to.eq(1);
    expect(cloneImage.raycastPadding.z).to.eq(1);
    expect(cloneImage.raycastPadding.w).to.eq(1);
  });

  it("sprite refCount: clone acquires, setter churn transfers, destroy releases", () => {
    const entity = canvasEntity.createChild("imageRefSlot");
    const spriteA = new Sprite(engine, new Texture2D(engine, 1, 1));
    const spriteB = new Sprite(engine, new Texture2D(engine, 1, 1));
    entity.addComponent(Image).sprite = spriteA;
    expect(spriteA.refCount).to.eq(1);

    const clone = entity.clone();
    canvasEntity.addChild(clone);
    expect(spriteA.refCount).to.eq(2);

    clone.getComponent(Image).sprite = spriteB;
    expect(spriteA.refCount).to.eq(1);
    expect(spriteB.refCount).to.eq(1);

    clone.destroy();
    expect(spriteB.refCount).to.eq(0);
    expect(spriteA.refCount).to.eq(1);

    entity.destroy();
    expect(spriteA.refCount).to.eq(0);
  });
});
