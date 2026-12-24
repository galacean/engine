import { Engine } from "../Engine";
import { Renderer } from "../Renderer";
import { InstanceBuffer } from "./InstanceBuffer";
import { PrimitiveChunkManager } from "./PrimitiveChunkManager";
import { RenderElement } from "./RenderElement";

/**
 * @internal
 */
export class BatcherManager {
  private _primitiveChunkManager2D: PrimitiveChunkManager;
  private _primitiveChunkManagerMask: PrimitiveChunkManager;
  private _primitiveChunkManagerUI: PrimitiveChunkManager;
  private _instanceBuffer: InstanceBuffer;

  constructor(public engine: Engine) {}

  get instanceBuffer(): InstanceBuffer {
    return (this._instanceBuffer ||= new InstanceBuffer(this.engine));
  }

  get primitiveChunkManager2D(): PrimitiveChunkManager {
    return (this._primitiveChunkManager2D ||= new PrimitiveChunkManager(this.engine));
  }

  get primitiveChunkManagerMask(): PrimitiveChunkManager {
    // 遮罩使用独立的 chunk，避免它的合并区间与 2D/UI 的 chunk 混在一起。
    // 1024 顶点 = 每个 draw call 256 个遮罩四边形；原来的 128 顶点会把遮罩较多的场景
    // 拆成每 32 个四边形就一个 draw call。
    return (this._primitiveChunkManagerMask ||= new PrimitiveChunkManager(this.engine, 1024));
  }

  get primitiveChunkManagerUI(): PrimitiveChunkManager {
    return (this._primitiveChunkManagerUI ||= new PrimitiveChunkManager(this.engine));
  }

  destroy() {
    if (this._primitiveChunkManager2D) {
      this._primitiveChunkManager2D.destroy();
      this._primitiveChunkManager2D = null!;
    }
    if (this._primitiveChunkManagerMask) {
      this._primitiveChunkManagerMask.destroy();
      this._primitiveChunkManagerMask = null!;
    }
    if (this._primitiveChunkManagerUI) {
      this._primitiveChunkManagerUI.destroy();
      this._primitiveChunkManagerUI = null!;
    }
    if (this._instanceBuffer) {
      this._instanceBuffer.destroy();
      this._instanceBuffer = null!;
    }
  }

  batch(input: RenderElement[], output: RenderElement[]): void {
    let preElement: RenderElement | null | undefined;
    let preRenderer!: Renderer;
    let preConstructor!: Function;
    for (let i = 0, n = input.length; i < n; ++i) {
      const curElement = input[i];

      // Already-batched leaders (e.g. produced by UICanvas pre-batching) are terminal —
      // each carries an opaque, self-contained draw range that must not be merged again.
      // Flush any pending pre and pass the leader straight through
      if (curElement._isBatched) {
        preElement && (BatcherManager._flush(output, preElement), (preElement = null));
        output.push(curElement);
        continue;
      }

      const renderer = curElement.component;
      const constructor = renderer.constructor;
      if (preElement && preConstructor === constructor && preRenderer!._canBatch(preElement, curElement)) {
        preRenderer!._batch(preElement, curElement);
      } else {
        preElement && BatcherManager._flush(output, preElement);
        preElement = curElement;
        preRenderer = renderer;
        preConstructor = constructor;
        renderer._batch(null, curElement);
      }
    }
    preElement && BatcherManager._flush(output, preElement);
  }

  private static _flush(output: RenderElement[], element: RenderElement): void {
    element._isBatched = true;
    output.push(element);
  }

  uploadBuffer() {
    this._primitiveChunkManager2D?.uploadBuffer();
    this._primitiveChunkManagerMask?.uploadBuffer();
    this._primitiveChunkManagerUI?.uploadBuffer();
  }
}
