import { Engine } from "../Engine";
import { PrimitiveChunk } from "./PrimitiveChunk";
import { SubPrimitiveChunk } from "./SubPrimitiveChunk";

/**
 * @internal
 */
export class PrimitiveChunkManager {
  /** 连续空闲多少帧后回收 chunk（60fps 下约 2 秒） */
  static IDLE_FRAMES_BEFORE_DESTROY = 120;

  primitiveChunks = new Array<PrimitiveChunk>();

  constructor(
    public engine: Engine,
    /**
     * 单个 chunk 的顶点容量。chunk 合批只合并位于同一 chunk 的相邻元素，
     * 因此这个值就是一个 draw call 内能合并的精灵数量上限（每个精灵 4 个顶点）。
     * @defaultValue 16384 —— 即每个 draw call 合并 4096 个四边形。取值不越过 65535，
     * 因为索引缓冲使用 IndexFormat.UInt16，而一个四边形 4 个顶点需要 6 个索引
     *（16384 * 1.5 = 24576 个索引，远低于 65536 上限）。
     * 顶点内存：每个 chunk 16384 * 36 字节 ≈ 576KB。
     */
    public maxVertexCount = 16384
  ) {}

  allocateSubChunk(vertexCount: number): SubPrimitiveChunk | null {
    const primitiveChunks = this.primitiveChunks;
    const length = primitiveChunks.length;
    let subChunk: SubPrimitiveChunk | null = null;
    for (let i = 0; i < length; ++i) {
      subChunk = primitiveChunks[i].allocateSubChunk(vertexCount);
      if (subChunk) {
        return subChunk;
      }
    }

    const data = (primitiveChunks[length] ||= new PrimitiveChunk(this.engine, this.maxVertexCount));
    subChunk = data.allocateSubChunk(vertexCount);
    return subChunk;
  }

  freeSubChunk(subChunk: SubPrimitiveChunk): void {
    subChunk.chunk.freeSubChunk(subChunk);
  }

  uploadBuffer(): void {
    const { primitiveChunks } = this;
    for (let i = 0, n = primitiveChunks.length; i < n; ++i) {
      primitiveChunks[i].uploadBuffer();
    }
    this._trimIdleChunks();
  }

  /**
   * 回收长期完全空闲的 chunk。
   * @remarks
   * chunk 只增不建（见 allocateSubChunk），一个 chunk 占 16384 顶点 ≈ 576KB 顶点缓冲 + 128KB 索引缓冲。
   * 2D MMORPG 常见场景是「大图里几千个精灵 → 切到小场景只剩几十个」或者 UI 面板反复开关，
   * 多出来的 chunk 会一直占着显存。这里在连续空闲 IDLE_FRAMES_BEFORE_DESTROY 帧后销毁，
   * 用帧数而不是立即销毁，避免「一帧空、一帧满」的抖动反复创建缓冲。
   * 至少保留一个 chunk，避免每帧重建。
   */
  private _trimIdleChunks(): void {
    const chunks = this.primitiveChunks;
    for (let i = chunks.length - 1; i >= 0; --i) {
      if (chunks.length <= 1) {
        return;
      }
      const chunk = chunks[i];
      if (chunk.isFullyFree) {
        if (++chunk.idleFrameCount >= PrimitiveChunkManager.IDLE_FRAMES_BEFORE_DESTROY) {
          chunk.destroy();
          chunks.splice(i, 1);
        }
      } else {
        chunk.idleFrameCount = 0;
      }
    }
  }

  destroy(): void {
    const { primitiveChunks } = this;
    for (let i = 0, n = primitiveChunks.length; i < n; ++i) {
      primitiveChunks[i].destroy();
    }
    primitiveChunks.length = 0;
    this.primitiveChunks = null!;
    this.engine = null!;
  }
}
