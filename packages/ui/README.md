# @galacean/engine-ui

`@galacean/engine-ui` is a UI library designed for the `@galacean/engine`, this library enables developers to create and manage user interfaces efficiently within their **Galacean-based** applications. It is important to note that it is currently in an **experimental version**.

## Features

- **Rendering components**: Includes `Image` and `Text`.
- **Interactive Components**: Include `Button`, as well as other planned basic rendering components to be added in the future.
- **Event Handling**: Supports the dispatch and bubbling of events such as `onPointerEnter`, `onPointerExit`,`onPointerDown`, `onPointerUp`, `onPointerClick`, `onPointerDrag` and `onPointerDrop`.
- **Optimized Performance**: Designed to run smoothly with the Galacean engine.

## Installation

To use `@galacean/engine-ui` in your project, install it via npm:

```bash
npm install @galacean/engine-ui
```

## Getting Started

Here is a simple example to help you get started:

```typescript
import { AssetType, Camera, Sprite, Texture2D, Vector3, WebGLEngine } from "@galacean/engine";
import { CanvasRenderMode, Image, ResolutionAdaptationMode, UICanvas } from "@galacean/engine-ui";

// Initialize engine and scene
const engine = await WebGLEngine.create({ canvas: "canvas" });
const scene = engine.sceneManager.activeScene;
const rootEntity = scene.createRootEntity();

// Create camera
const cameraEntity = rootEntity.createChild("Camera");
cameraEntity.transform.position = new Vector3(0, 0, 10);
const camera = cameraEntity.addComponent(Camera);
camera.farClipPlane = 200;
camera.nearClipPlane = 0.3;

// Create canvas
const canvasEntity = rootEntity.createChild("canvas");
const canvas = canvasEntity.addComponent(UICanvas);
canvas.renderMode = CanvasRenderMode.ScreenSpaceCamera;
canvas.resolutionAdaptationMode = ResolutionAdaptationMode.HeightAdaptation;
canvas.distance = 100;
canvas.renderCamera = camera;

// Create Image
const imageEntity = canvasEntity.createChild("image");
const image = imageEntity.addComponent(Image);
engine.resourceManager
  .load({
    url: "https://xxx.png",
    type: AssetType.Texture
  })
  .then((texture) => {
    image.sprite = new Sprite(engine, <Texture2D>texture);
  });

// Run the engine
engine.run();
```

Easier operations in the [Editor](https://galacean.antgroup.com/editor/).

## UI masks

Place a `UIMask` on a parent UI entity. Its `UITransform` defines the rectangle used by `UIMaskShape.Rect`. For `UIMaskShape.Sprite`, assign a `sprite` and set `alphaThreshold` to control which pixels count as inside. By default, `maskInteraction` is `UIMaskInteraction.VisibleInside`. Set it to `UIMaskInteraction.VisibleOutside` to keep the area outside the shape. Rendering and picking use the same ancestors. Sprite mask rendering tests alpha, while pointer picking uses the Sprite's trimmed rectangle.

### Clipping and batching

The renderer intersects all `VisibleInside` rectangles aligned with the viewport axes after projection and applies a single hardware scissor. For camera views, each rectangle must also lie fully within the near and far planes and have constant clip-space W. Images and text under the same mask can batch together when their other render state matches. Different masks use separate batches.

Sprite masks, `VisibleOutside` masks and other rectangles use stencil alongside the scissor. Each stencil mask uses one bit starting at the least significant bit. The renderer uses the first eight stencil masks from the root Canvas down and ignores deeper stencil masks. Scissor rectangles use no bits and still apply at any depth. Keep custom stencil values out of the bits used by UI masks. The separate 2D SpriteMask uses a full-byte overlap counter.

In every Canvas mode, axis-aligned rectangles use the same whole-pixel boundaries for `VisibleInside` and `VisibleOutside`, even with MSAA. Other stencil shapes use the GPU's rasterization rules. Pointer hits use the continuous position on the projected mask, so hits very close to an edge can differ from the visible samples.

### Targets and custom shaders

For ScreenSpaceCamera and WorldSpace, supply a stencil attachment when rendering complex masks to a custom camera target. Without it, the engine warns and skips affected draws. The engine requests stencil for its internal Forward target when needed.

ScreenSpaceOverlay uses the screen's stencil attachment when available and clears only the low bits used by the mask chain. Otherwise, consecutive stencil draws share a single-sample layer composited in draw order. Geometry in that layer loses screen MSAA along its edges.

The offscreen layer starts transparent and uses source-over compositing. Custom blends such as Multiply and Additive see only colors already drawn into that layer. To blend with the scene behind the UI, use ScreenSpaceCamera with a stencil attachment.

Only Forward passes apply scissor or stencil clipping. Scissor preserves the material's stencil state. When a chain requires stencil, the engine skips passes with their own enabled stencil test to avoid replacing that test. Other compatible passes still render.

## Documentation

For detailed documentation, visit [the official documentation site](https://galacean.antgroup.com/engine).
