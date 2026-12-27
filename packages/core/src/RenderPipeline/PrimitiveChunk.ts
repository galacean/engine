import type { Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import {
  Buffer,
  BufferBindFlag,
  BufferUsage,
  IndexBufferBinding,
  IndexFormat,
  MeshTopology,
  Primitive,
  SetDataOptions,
  SubMesh,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat
} from "../graphic";
import { ReturnableObjectPool } from "../utils/ReturnableObjectPool";
import { SubPrimitiveChunk } from "./SubPrimitiveChunk";
import { VertexArea } from "./VertexArea";

/**
 * @internal
 */
export class PrimitiveChunk {
  static areaPool = new ReturnableObjectPool(VertexArea, 10);
  static subChunkPool = new ReturnableObjectPool(SubPrimitiveChunk, 10);
  static subMeshPool = new ReturnableObjectPool(SubMesh, 10);

  primitive: Primitive;
  vertices: Float32Array;
  indices: Uint16Array;

  updateVertexStart = Number.MAX_SAFE_INTEGER;
  updateVertexEnd = Number.MIN_SAFE_INTEGER;
  updateIndexLength = 0;

  vertexFreeAreas: Array<VertexArea>;

  private _extraVertex4?: { attribute: string; data: Float32Array; start: number; end: number };

  constructor(engine: Engine, maxVertexCount: number) {
    const primitive = new Primitive(engine);

    // Vertex elements
    primitive.addVertexElement(new VertexElement("POSITION", 0, VertexElementFormat.Vector3, 0));
    primitive.addVertexElement(new VertexElement("TEXCOORD_0", 12, VertexElementFormat.Vector2, 0));
    primitive.addVertexElement(new VertexElement("COLOR_0", 20, VertexElementFormat.Vector4, 0));
    primitive._addReferCount(1);

    // Vertices
    const vertexStride = 36;
    const vertexBuffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      maxVertexCount * vertexStride,
      BufferUsage.Dynamic,
      true
    );
    primitive.setVertexBufferBinding(0, new VertexBufferBinding(vertexBuffer, vertexStride));

    // Indices
    const indexBuffer = new Buffer(engine, BufferBindFlag.IndexBuffer, maxVertexCount * 8, BufferUsage.Dynamic, true);
    primitive.setIndexBufferBinding(new IndexBufferBinding(indexBuffer, IndexFormat.UInt16));

    this.primitive = primitive;
    this.vertices = new Float32Array(vertexBuffer.data!.buffer);
    this.indices = new Uint16Array(indexBuffer.data!.buffer);
    this.vertexFreeAreas = [new VertexArea(0, maxVertexCount * 9)];
  }

  allocateSubChunk(vertexCount: number): SubPrimitiveChunk | null {
    const area = this._allocateArea(vertexCount * 9);
    if (area) {
      const subChunk = PrimitiveChunk.subChunkPool.get();
      subChunk.chunk = this;
      subChunk.vertexArea = area;

      const subMesh = PrimitiveChunk.subMeshPool.get();
      subMesh.topology = MeshTopology.Triangles;
      subChunk.subMesh = subMesh;
      return subChunk;
    }

    return null;
  }

  freeSubChunk(subChunk: SubPrimitiveChunk): void {
    this._freeArea(subChunk.vertexArea);
    PrimitiveChunk.subMeshPool.return(subChunk.subMesh);
    PrimitiveChunk.subChunkPool.return(subChunk);
  }

  /** Write a constant float4 to a vertex range, allocating the extra stream on first use. */
  setExtraVertex4(attribute: string, area: VertexArea, value: Vector4): void {
    let stream = this._extraVertex4;
    if (!stream) {
      const primitive = this.primitive;
      const buffer = new Buffer(
        primitive.engine,
        BufferBindFlag.VertexBuffer,
        (this.vertices.length / 9) * 16,
        BufferUsage.Dynamic,
        true
      );
      primitive.engine.resourceManager.addContentRestorer({
        resource: buffer,
        restoreContent: () => buffer.setData(buffer.data!)
      });
      primitive.addVertexElement(new VertexElement(attribute, 0, VertexElementFormat.Vector4, 1));
      primitive.setVertexBufferBinding(1, new VertexBufferBinding(buffer, 16));
      stream = this._extraVertex4 = { attribute, data: new Float32Array(buffer.data!.buffer), start: Infinity, end: 0 };
    } else if (stream.attribute !== attribute) {
      throw new Error(`Vertex buffer slot 1 is already bound to ${stream.attribute}.`);
    }

    const { data } = stream;
    const x = Math.fround(value.x),
      y = Math.fround(value.y),
      z = Math.fround(value.z),
      w = Math.fround(value.w);
    let start = (area.start / 9) * 4;
    const end = start + (area.size / 9) * 4;
    // A reused range can span several previous allocations, especially for glyphs.
    while (
      start < end &&
      data[start] === x &&
      data[start + 1] === y &&
      data[start + 2] === z &&
      data[start + 3] === w
    ) {
      start += 4;
    }
    if (start === end) return;
    for (let i = start; i < end; i += 4) value.copyToArray(data, i);
    stream.start = Math.min(stream.start, start);
    stream.end = Math.max(stream.end, end);
  }

  uploadBuffer(): void {
    // Set data option use Discard, or will resulted in performance slowdown when open antialias and cross-rendering of 3D and 2D elements.
    // Device: iphone X(16.7.2)、iphone 15 pro max(17.1.1)、iphone XR(17.1.2) etc.
    const { primitive, updateVertexStart, updateVertexEnd } = this;
    if (updateVertexStart !== Number.MAX_SAFE_INTEGER && updateVertexEnd !== Number.MIN_SAFE_INTEGER) {
      primitive.vertexBufferBindings[0]!.buffer.setData(
        this.vertices,
        updateVertexStart * 4,
        updateVertexStart,
        updateVertexEnd - updateVertexStart,
        SetDataOptions.Discard
      );

      this.updateVertexStart = Number.MAX_SAFE_INTEGER;
      this.updateVertexEnd = Number.MIN_SAFE_INTEGER;
    }

    const stream = this._extraVertex4;
    if (stream && stream.end > stream.start) {
      const { data, start, end } = stream;
      // A partial upload must preserve unchanged ranges in this stream.
      primitive.vertexBufferBindings[1]!.buffer.setData(data, start * 4, start, end - start);
      stream.start = Infinity;
      stream.end = 0;
    }

    if (this.updateIndexLength > 0) {
      primitive.indexBufferBinding!.buffer.setData(this.indices, 0, 0, this.updateIndexLength, SetDataOptions.Discard);
      this.updateIndexLength = 0;
    }
  }

  destroy(): void {
    this.primitive._addReferCount(-1);
    this.primitive.destroy();
    this.primitive = null!;
    this.vertices = null!;
    this._extraVertex4 = undefined;
    this.indices = null!;
  }

  private _allocateArea(needSize: number): VertexArea | null {
    const areas = this.vertexFreeAreas;
    const pool = PrimitiveChunk.areaPool;
    for (let i = 0, n = areas.length; i < n; ++i) {
      const area = areas[i];
      const size = area.size;
      if (size > needSize) {
        const newArea = pool.get();
        newArea.start = area.start;
        newArea.size = needSize;
        area.start += needSize;
        area.size -= needSize;
        return newArea;
      } else if (size === needSize) {
        areas.splice(i, 1);
        return area;
      }
    }
    return null;
  }

  private _freeArea(area: VertexArea): void {
    const { start, size } = area;
    const freeAreas = this.vertexFreeAreas;
    const end = start + size;
    const pool = PrimitiveChunk.areaPool;
    for (let i = 0, areaLen = freeAreas.length; i < areaLen; ++i) {
      const curFreeArea = freeAreas[i];
      const curStart = curFreeArea.start;
      const curEnd = curStart + curFreeArea.size;

      if (end < curStart) {
        // The area to be freed is to the left of the current free area and is not connected
        freeAreas.splice(i, 0, area);
        return;
      } else if (end === curStart) {
        // The area to be freed is to the left of the current free area and is connected
        curFreeArea.start = start;
        curFreeArea.size += size;
        pool.return(area);
        return;
      } else if (start === curEnd) {
        // The area to be freed is to the right of the current free area and is connected
        curFreeArea.size += size;
        pool.return(area);
        const nextIndex = i + 1;
        if (nextIndex < areaLen) {
          const nextFreeArea = freeAreas[nextIndex];
          if (end === nextFreeArea.start) {
            // The cur free area after merge is to the left of the next free area and is connected
            curFreeArea.size += nextFreeArea.size;
            freeAreas.splice(nextIndex, 1);
            pool.return(nextFreeArea);
          }
        }
        return;
      }
    }

    // The area to be freed is to the right of the last free area and is not connected or free areas is empty
    freeAreas.push(area);
  }
}
