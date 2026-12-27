import { Matrix, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Layer } from "../Layer";
import { RenderQueue } from "../RenderPipeline";
import { ContextRendererUpdateFlag } from "../RenderPipeline/RenderContext";
import { Scene } from "../Scene";
import { VirtualCamera } from "../VirtualCamera";
import { EngineObject } from "../base";
import { RenderQueueType, ShaderData, ShaderDataGroup, ShaderMacro } from "../shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { DisorderedArray } from "../utils/DisorderedArray";
import { IUICanvas } from "./IUICanvas";

/**
 * @internal
 * Each engine owns its overlay state so nested draws in another engine cannot overwrite it.
 */
export class OverlayRenderer {
  private static readonly _shouldSRGBCorrect = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");

  private readonly _renderQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _virtualCamera = new VirtualCamera();
  private readonly _viewport = new Vector4(0, 0, 1, 1);
  private readonly _camera = new OverlayCamera();

  render(scene: Scene, uiCanvases: DisorderedArray<IUICanvas>): void {
    const { engine } = scene;
    const { canvas, _renderContext: renderContext, _batcherManager: batcherManager } = engine;
    const { _camera: camera, _virtualCamera: virtualCamera, _renderQueue: queue } = this;
    engine._macroCollection.enable(OverlayRenderer._shouldSRGBCorrect);
    camera.engine = engine;
    camera.scene = scene;
    renderContext.camera = camera as unknown as Camera;
    try {
      const { elements: projectE } = virtualCamera.projectionMatrix;
      const { elements: viewE } = virtualCamera.viewMatrix;
      projectE[0] = 2 / canvas.width;
      projectE[5] = 2 / canvas.height;
      projectE[10] = 0;
      renderContext.setRenderTarget(null, this._viewport, 0);
      for (let i = 0, n = uiCanvases.length; i < n; i++) {
        const uiCanvas = uiCanvases.get(i);
        if (!uiCanvas) continue;

        const { position } = uiCanvas.entity.transform;
        viewE[12] = -position.x;
        viewE[13] = -position.y;
        Matrix.multiply(virtualCamera.projectionMatrix, virtualCamera.viewMatrix, virtualCamera.viewProjectionMatrix);
        renderContext.applyVirtualCamera(virtualCamera, false);
        queue.rendererUpdateFlag |= ContextRendererUpdateFlag.ProjectionMatrix;
        uiCanvas._prepareRender(renderContext);
        const curElements = uiCanvas._batchedRenderElements;
        try {
          for (let j = 0, m = curElements.length; j < m; j++) {
            queue.pushRenderElement(curElements[j]);
          }
          queue.batch(batcherManager);
          batcherManager.uploadBuffer();
          queue.render(renderContext, "Forward");
          engine._renderCount++;
        } finally {
          queue.clear();
        }
      }
    } finally {
      renderContext.camera = null!;
      camera.engine = null;
      camera.scene = null;
      engine._macroCollection.disable(OverlayRenderer._shouldSRGBCorrect);
    }
  }
}

class OverlayCamera {
  // @ts-expect-error Overlay cameras share the engine object ID space.
  instanceId: number = ++EngineObject._instanceIdCounter;
  engine: Engine | null = null;
  scene: Scene | null = null;
  shaderData: ShaderData = new ShaderData(ShaderDataGroup.Camera);
  enableFrustumCulling = true;
  cullingMask: Layer = Layer.Everything;
  _globalShaderMacro: ShaderMacroCollection = new ShaderMacroCollection();
}
