import { GraphicsResource } from "../asset/GraphicsResource";
import { TypedArray } from "../base";
import { Engine } from "../Engine";
import { IPlatformBuffer } from "../renderingHardwareInterface";
import { UpdateFlagManager } from "../UpdateFlagManager";
import type { VertexElement } from "./VertexElement";
import { BufferBindFlag } from "./enums/BufferBindFlag";
import { BufferUsage } from "./enums/BufferUsage";
import { SetDataOptions } from "./enums/SetDataOptions";

/**
 * Fields written across all vertices. Valid only during synchronous dispatch.
 * @internal
 */
export interface VertexBufferWrite {
  readonly stride: number;
  readonly vertexCount: number;
  readonly elements: readonly VertexElement[];
  readonly elementCount: number;
}

/**
 * Buffer.
 */
export class Buffer extends GraphicsResource {
  /** @internal */
  _dataUpdateManager: UpdateFlagManager = new UpdateFlagManager();
  /** @internal */
  _platformBuffer: IPlatformBuffer;

  // Restorable streams remember only the byte columns changed since the source was loaded.
  private _sourceStride = 0;
  private _editedColumns?: Uint8Array;
  private _type: BufferBindFlag;
  private _byteLength: number;
  private _bufferUsage: BufferUsage;
  private _readable: boolean;
  private _data: Uint8Array | null;

  /**
   * Buffer binding flag.
   */
  get type(): BufferBindFlag {
    return this._type;
  }

  /**
   * Byte length.
   */
  get byteLength(): number {
    return this._byteLength;
  }

  /**
   * Buffer usage.
   */
  get bufferUsage(): BufferUsage {
    return this._bufferUsage;
  }

  /**
   * If buffer is readable.
   */
  get readable(): boolean {
    return this._readable;
  }

  /**
   * Buffer data cache.
   *
   * @remarks
   * Buffer must be readable.
   * If the data you get is modified, must call `setData()` to update buffer to GPU.
   */
  get data(): Uint8Array | null {
    if (this._readable) {
      return this._data;
    } else {
      throw "Buffer is not readable.";
    }
  }

  /**
   * Create Buffer.
   * @param engine - Engine
   * @param type - Buffer binding flag
   * @param byteLength - Byte length
   * @param bufferUsage - Buffer usage
   * @param readable - If buffer is readable
   */
  constructor(engine: Engine, type: BufferBindFlag, byteLength: number, bufferUsage?: BufferUsage, readable?: boolean);

  /**
   * Create Buffer.
   * @param engine - Engine
   * @param type - Buffer binding flag
   * @param data - Buffer data, if `readable` is true, the`data` property will store a copy of this
   * @param bufferUsage - Buffer usage
   * @param readable - If buffer is readable
   */
  constructor(
    engine: Engine,
    type: BufferBindFlag,
    data: ArrayBuffer | ArrayBufferView,
    bufferUsage?: BufferUsage,
    readable?: boolean
  );

  constructor(
    engine: Engine,
    type: BufferBindFlag,
    byteLengthOrData: number | ArrayBuffer | ArrayBufferView,
    bufferUsage: BufferUsage = BufferUsage.Static,
    readable: boolean = false
  ) {
    super(engine);
    this._engine = engine;
    this._type = type;
    this._bufferUsage = bufferUsage;
    this._readable = readable;

    if (typeof byteLengthOrData === "number") {
      this._byteLength = byteLengthOrData;
      this._platformBuffer = engine._hardwareRenderer.createPlatformBuffer(type, byteLengthOrData, bufferUsage);
      if (readable) {
        this._data = new Uint8Array(byteLengthOrData);
      }
    } else {
      const data = byteLengthOrData;
      const byteLength = data.byteLength;
      this._byteLength = byteLength;
      this._platformBuffer = engine._hardwareRenderer.createPlatformBuffer(type, byteLength, bufferUsage, data);
      if (readable) {
        const buffer =
          data.constructor === ArrayBuffer
            ? data.slice(0)
            : (<ArrayBufferView>data).buffer.slice(
                (<ArrayBufferView>data).byteOffset,
                (<ArrayBufferView>data).byteOffset + byteLength
              );
        this._data = new Uint8Array(buffer);
      }
    }

    if (!engine._isDeviceLost) {
      engine._renderingStatistics._bufferMemory += this._byteLength;
    }
  }

  /**
   * Bind buffer.
   */
  bind(): void {
    this._platformBuffer.bind();
  }

  /**
   * Set buffer data.
   * @param data - Input buffer data
   */
  setData(data: ArrayBuffer | ArrayBufferView): void;

  /**
   * Set buffer data.
   * @param data - Input buffer data
   * @param bufferByteOffset - buffer byte offset
   */
  setData(data: ArrayBuffer | ArrayBufferView, bufferByteOffset: number): void;

  /**
   * Set buffer data.
   * @param data - Input buffer data
   * @param bufferByteOffset - Buffer byte offset
   * @param dataOffset - Buffer byte offset
   * @param dataLength - Data length
   */
  setData(data: ArrayBuffer | ArrayBufferView, bufferByteOffset: number, dataOffset: number, dataLength?: number): void;

  /**
   * Set buffer data.
   * @param data - Input buffer data
   * @param bufferByteOffset - Buffer byte offset
   * @param dataOffset - Buffer byte offset
   * @param dataLength - Data length
   * @param options - Update strategy: None/Discard/NoOverwrite
   */
  setData(
    data: ArrayBuffer | ArrayBufferView,
    bufferByteOffset: number,
    dataOffset: number,
    dataLength: number | undefined,
    options: SetDataOptions
  ): void;

  setData(
    data: ArrayBuffer | ArrayBufferView,
    bufferByteOffset?: number,
    dataOffset?: number,
    dataLength?: number,
    options?: SetDataOptions
  ): void {
    this._setData(data, "bytes", bufferByteOffset, dataOffset, dataLength, options);
  }

  /**
   * @internal
   */
  _setData(
    data: ArrayBuffer | ArrayBufferView,
    change: "bytes" | "restore" | VertexBufferWrite,
    bufferByteOffset: number = 0,
    dataOffset: number = 0,
    dataLength?: number,
    options: SetDataOptions = SetDataOptions.None
  ): void {
    const byteSize = (<TypedArray>data).BYTES_PER_ELEMENT || 1;
    const length = dataLength || data.byteLength / byteSize - dataOffset;
    const dataByteLength = length * byteSize;
    this._platformBuffer.setData(this._byteLength, data, bufferByteOffset, dataOffset, length, options);
    if (this._readable) {
      const isView = ArrayBuffer.isView(data);
      const source = isView ? data.buffer : data;
      const offset = (isView ? data.byteOffset : 0) + dataOffset * byteSize;
      const cache = this._data!;
      if (cache.buffer !== source || offset !== cache.byteOffset + bufferByteOffset) {
        cache.set(new Uint8Array(source, offset, dataByteLength), bufferByteOffset);
      }
      // Discard replaces the whole store. Copy first, since data may alias the cache.
      if (options === SetDataOptions.Discard) {
        cache.fill(0, 0, bufferByteOffset);
        cache.fill(0, bufferByteOffset + dataByteLength);
      }
    }
    if (change === "restore") {
      this._isContentLost = false;
      this._dataUpdateManager.dispatch(0, this._editedColumns ?? 0);
      this._editedColumns = undefined;
    } else if (options === SetDataOptions.Discard) {
      this._notifyWrite(0, this._byteLength);
    } else {
      this._notifyWrite(bufferByteOffset, change === "bytes" ? dataByteLength : change);
    }
  }

  /** @internal */
  _trackSource(stride: number): void {
    this._sourceStride = stride;
  }

  /**
   * Get buffer data.
   * @param data - Output buffer data
   */
  getData(data: ArrayBufferView): void;

  /**
   * Get buffer data.
   * @param data - Output buffer data
   * @param bufferByteOffset - Buffer byte offset
   */
  getData(data: ArrayBufferView, bufferByteOffset: number): void;

  /**
   * Get buffer data.
   * @param data - Output buffer data
   * @param bufferByteOffset - Buffer byte offset
   * @param dataOffset - Output data offset
   * @param dataLength - Output data length
   */
  getData(data: ArrayBufferView, bufferByteOffset: number, dataOffset: number, dataLength: number): void;

  getData(data: ArrayBufferView, bufferByteOffset: number = 0, dataOffset: number = 0, dataLength?: number): void {
    this._platformBuffer.getData(data, bufferByteOffset, dataOffset, dataLength);
  }

  /**
   * Copy data from another buffer on the GPU.
   * @param srcBuffer - Source buffer
   * @param srcByteOffset - Byte offset in the source buffer
   * @param dstByteOffset - Byte offset in this buffer
   * @param byteLength - Number of bytes to copy
   */
  copyFromBuffer(srcBuffer: Buffer, srcByteOffset: number, dstByteOffset: number, byteLength: number): void {
    if (!byteLength) return;
    this._platformBuffer.copyFromBuffer(srcBuffer._platformBuffer, srcByteOffset, dstByteOffset, byteLength);
    if (this._readable) {
      const data = this._data!;
      if (srcBuffer._readable)
        data.set(srcBuffer._data!.subarray(srcByteOffset, srcByteOffset + byteLength), dstByteOffset);
      else this.getData(data, dstByteOffset, dstByteOffset, byteLength);
    }
    this._notifyWrite(dstByteOffset, byteLength);
  }

  /**
   * Release the readable data cache.
   */
  markAsUnreadable(): void {
    this._data = null;
    this._readable = false;
  }

  /**
   * @internal
   */
  override _rebuild(): void {
    const platformBuffer = this._engine._hardwareRenderer.createPlatformBuffer(
      this._type,
      this._byteLength,
      this._bufferUsage
    );
    this._platformBuffer = platformBuffer;
    this._engine._renderingStatistics._bufferMemory += this._byteLength;
  }

  /**
   * @internal
   */
  protected override _onDestroy() {
    super._onDestroy();
    if (!this._engine._isDeviceLost) {
      this._engine._renderingStatistics._bufferMemory -= this._byteLength;
    }
    this._platformBuffer.destroy();
  }

  private _notifyWrite(offset: number, change: number | VertexBufferWrite): void {
    this._isContentLost = false;
    if (!change) return;
    const stride = this._sourceStride;
    if (stride) {
      const columns = (this._editedColumns ??= new Uint8Array(stride));
      if (typeof change === "number") {
        markColumns(columns, offset, change);
      } else if (change.stride === stride) {
        const elements = change.elements;
        for (let i = 0; i < change.elementCount; i++) {
          const element = elements[i];
          markColumns(columns, element.offset, element._formatMetaInfo.byteLength);
        }
      } else columns.fill(1);
    }
    this._dataUpdateManager.dispatch(offset, change);
  }
}

function markColumns(columns: Uint8Array, offset: number, length: number): void {
  const stride = columns.length;
  const start = offset % stride;
  columns.fill(1, start, start + length);
  if (start + length > stride) columns.fill(1, 0, start + length - stride);
}
