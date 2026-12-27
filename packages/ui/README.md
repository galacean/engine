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

Pointer hits use the pointer's continuous position on the projected mask. On a single-sample camera target, axis-aligned rectangular masks that lie within the camera's depth range use the same pixel-center edge rule for Shader and Stencil clipping. For tilted masks, Sprite geometry, and multisampled targets, Stencil rasterization uses the GPU's subpixel grid. Samples next to those edges can differ from a pointer hit at the same position.

Built-in `Image` and `Text` passes use Shader clipping for up to three effective rectangles and one Sprite. Compatible inside rectangles can share one slot. For larger chains on camera render targets, supply a stencil attachment. Each active level uses one bit starting at the least significant bit. Two levels use `0x03` and eight levels use `0xff`. Keep custom stencil values out of these bits while sharing the target. SpriteMask uses the original full-byte overlap counter.

In all three Canvas modes, built-in Image and Text shaders can batch draws across Inside rectangles that remain axis-aligned after projection. Each vertex carries the intersection of its ancestor rectangles. The vertex shader aligns the edges to the active viewport and accounts for perspective and render target orientation. Other supported shapes, custom passes and Overlay framebuffers with a different resolution from the canvas use uniforms for Shader clipping.

For larger chains, ScreenSpaceOverlay uses the screen's stencil attachment when available. It clears the low bits used by the chain before use and on release, preserving the other bits and screen depth. If the screen has no known stencil attachment, consecutive built-in draws share a single-sample layer that is composited in draw order. Geometry drawn into this fallback layer loses screen MSAA along its edges.

### Custom shaders under UIMask

Keep the mask chain within the Shader capacity. Add the `uiMask = "Shader"` tag to each custom Pass that participates in the masked draw. In ScreenSpaceOverlay, keep all transparent Forward passes of the element on the Shader path.

In a transparent Forward pass, add the tag and include below. If your pass already has a `Tags` block, add `uiMask` to that block.

```glsl
Tags { pipelineStage = "Forward", uiMask = "Shader" }
#include "ShaderLibrary/UI/MaskClip.glsl"
```

Call `clipUI()` after texture samples that use implicit LOD and other operations that depend on derivatives, before writing the fragment output. The conditional `discard` in `clipUI()` can make subsequent derivatives undefined. The engine enables the macro and supplies the clip data for a masked draw.

```glsl
#ifdef RENDERER_UI_MASK
  clipUI();
#endif
```

Apply the same tag and fragment call to a custom `DepthOnly` pass when it should write masked depth. Use the render state appropriate for your Shader pass. Automatic Stencil fallback is available through the built-in `Image` and `Text` passes. A masked custom Forward or DepthOnly pass is skipped when it omits the tag or the clip exceeds Shader capacity. In Overlay, a masked element is skipped as a whole when its transparent Forward passes cannot use a single clipping mode.

## Documentation

For detailed documentation, visit [the official documentation site](https://galacean.antgroup.com/engine).
