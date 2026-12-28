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

Place a `UIMask` on a parent UI entity. Its `UITransform` defines the rectangle used by `UIMaskShape.Rect`. For `UIMaskShape.Sprite`, assign a `sprite` and set `alphaThreshold` to control which pixels count as inside. The default mode is `UIMaskMode.VisibleInside`. Use `VisibleOutside` to keep the area outside the shape. Each descendant uses the first eight enabled ancestor masks, counted from its root Canvas toward the descendant. Further masks are ignored. A change to a mask's shape or size does not free its place in the chain. Rendering and picking use the same ancestors. Sprite mask rendering tests alpha, while pointer picking uses the Sprite's trimmed rectangle.

### Clipping and batching

The renderer intersects the mask bounds and applies a single hardware scissor when every active mask is an Inside rectangle aligned with the viewport axes after projection. For camera views, each rectangle must also lie fully within the near and far planes and have constant clip-space W. Images and text under the same mask can batch together when their other render state matches. Different masks use separate batches.

If any mask requires stencil, the entire chain uses stencil. This includes Sprite masks, VisibleOutside masks and rectangles that fail the scissor conditions above. Each active level uses one bit starting at the least significant bit. Two levels use `0x03` and eight use `0xff`. Keep custom stencil values out of those bits while sharing the target. The separate 2D SpriteMask uses a full-byte overlap counter.

Pointer hits use the continuous position on the projected mask. Scissors snap to pixel centers. Stencil geometry uses the GPU's rasterization rules, so hits very close to an edge can differ from the visible samples.

### Targets and custom shaders

For ScreenSpaceCamera and WorldSpace, supply a stencil attachment when rendering complex masks to a custom camera target. Without it, the engine warns and skips affected draws. The engine requests stencil independently for its internal Forward and DepthOnly targets.

ScreenSpaceOverlay uses the screen's stencil attachment when available and clears only the low bits used by the mask chain. Otherwise, consecutive stencil draws share a single-sample layer composited in draw order. Geometry in that layer loses screen MSAA along its edges.

Custom Forward and DepthOnly passes are clipped automatically. Scissor preserves the material's stencil state. When a chain requires stencil, the engine skips passes with their own enabled stencil test to avoid replacing that test. Other compatible passes still render.

## Documentation

For detailed documentation, visit [the official documentation site](https://galacean.antgroup.com/engine).
