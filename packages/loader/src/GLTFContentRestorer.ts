import {
  AssetPromise,
  BlendShape,
  Buffer,
  ContentRestorer,
  ModelMesh,
  RequestConfig,
  Texture2D,
  TypedArray,
  request
} from "@galacean/engine-core";
import { Vector2, Vector3 } from "@galacean/engine-math";
import { GLTFResource } from "./gltf/GLTFResource";
import type { AccessorComponentType, IBufferView } from "./gltf/GLTFSchema";
import { GLTFUtils } from "./gltf/GLTFUtils";
import { EXT_meshopt_compression } from "./gltf/extensions/EXT_meshopt_compression";
import type { IEXTMeshoptCompressionSchema } from "./gltf/extensions/GLTFExtensionSchema";
import { ImageDecoder } from "./ImageDecoder";
import { KTX2Loader } from "./ktx2/KTX2Loader";

/**
 * @internal
 */
export class GLTFContentRestorer extends ContentRestorer<GLTFResource> {
  isGLB: boolean;
  bufferRequests: BufferRequestInfo[] = [];
  glbBufferSlices: Vector2[] = [];
  bufferTextures: BufferTextureRestoreInfo[] = [];
  meshes: ModelMeshRestoreInfo[] = [];

  override restoreContent(): AssetPromise<GLTFResource> {
    return AssetPromise.resolve(this._restoreContent());
  }

  private async _restoreContent(): Promise<GLTFResource> {
    const { bufferIndices, meshoptViews } = this._getRestoreSources();
    const buffers: ArrayBuffer[] = [];
    // Keep original buffer indices even when animation data or meshopt fallbacks are skipped.
    if (this.isGLB && bufferIndices.size > 0) {
      const { url, config } = this.bufferRequests[0];
      const glb = await request<ArrayBuffer>(url, config);
      for (const index of bufferIndices) {
        const { x, y } = this.glbBufferSlices[index];
        buffers[index] = glb.slice(x, x + y);
      }
    } else {
      await AssetPromise.all(
        Array.from(bufferIndices, async (index) => {
          const { url, config } = this.bufferRequests[index];
          buffers[index] = await request<ArrayBuffer>(url, config);
        })
      );
    }

    await AssetPromise.all(
      this.bufferTextures.map(async ({ texture, bufferView, mimeType }) => {
        const data = new Uint8Array(buffers[bufferView.buffer], bufferView.byteOffset ?? 0, bufferView.byteLength);
        if (mimeType === "image/ktx2") {
          const { result } = await KTX2Loader._parseBuffer(data, texture.engine);
          const mipmaps = result.faces[0];
          for (let i = 0; i < mipmaps.length; i++) {
            texture.setPixelBuffer(mipmaps[i].data, i);
          }
        } else {
          const image = await ImageDecoder._decode(data, this.resource.url, mimeType);
          texture.setImageSource(image);
          texture.generateMipmaps();
        }
      })
    );

    const decoded = new Map<IBufferView, Uint8Array>();
    await AssetPromise.all(
      Array.from(meshoptViews, async (source) => {
        decoded.set(source, await EXT_meshopt_compression.decodeBufferView(source, buffers[source.buffer]));
      })
    );

    for (const { mesh, vertexBuffers, indexBuffer, blendShapes } of this.meshes) {
      for (const { buffer, data } of vertexBuffers) {
        buffer.setData(data.read(buffers, decoded));
      }
      if (indexBuffer) {
        mesh.setIndices(indexBuffer.read(buffers, decoded) as Uint8Array | Uint16Array | Uint32Array);
      }
      for (const { blendShape, position, normal, tangent } of blendShapes) {
        const frame = blendShape.frames[0];
        frame.deltaPositions = position.read(buffers, decoded);
        if (normal) frame.deltaNormals = normal.read(buffers, decoded);
        if (tangent) frame.deltaTangents = tangent.read(buffers, decoded);
      }
      mesh.uploadData(true);
    }
    return this.resource;
  }

  private _getRestoreSources() {
    const bufferIndices = new Set<number>();
    const meshoptViews = new Set<IEXTMeshoptCompressionSchema>();

    function addSource(source?: IBufferView | IEXTMeshoptCompressionSchema): void {
      if (!source) return;
      bufferIndices.add(source.buffer);
      if ("mode" in source && source.mode !== undefined) meshoptViews.add(source);
    }

    function addData({ main, sparseIndices, sparseValues }: BufferDataRestoreInfo): void {
      addSource(main.source);
      addSource(sparseIndices?.source);
      addSource(sparseValues?.source);
    }

    for (const { bufferView } of this.bufferTextures) bufferIndices.add(bufferView.buffer);
    for (const { vertexBuffers, indexBuffer, blendShapes } of this.meshes) {
      for (const { data } of vertexBuffers) addData(data);
      if (indexBuffer) addData(indexBuffer);
      for (const { position, normal, tangent } of blendShapes) {
        addData(position.buffer);
        if (normal) addData(normal.buffer);
        if (tangent) addData(tangent.buffer);
      }
    }
    return { bufferIndices, meshoptViews };
  }
}

/**
 * @internal
 */
export class BufferRequestInfo {
  constructor(
    public url: string,
    public config: RequestConfig
  ) {}
}

/**
 * @internal
 */
export class BufferTextureRestoreInfo {
  constructor(
    public texture: Texture2D,
    public bufferView: IBufferView,
    public mimeType: string
  ) {}
}

/**
 * @internal
 */
export class ModelMeshRestoreInfo {
  public mesh: ModelMesh;
  public vertexBuffers: BufferRestoreInfo[] = [];
  public indexBuffer: BufferDataRestoreInfo;
  public blendShapes: BlendShapeRestoreInfo[] = [];
}

/**
 * @internal
 */
export class BufferRestoreInfo {
  constructor(
    public buffer: Buffer,
    public data: BufferDataRestoreInfo
  ) {}
}

/**
 * @internal
 */
export class BufferDataRestoreInfo {
  constructor(
    public main: RestoreDataAccessor,
    public sparseIndices?: RestoreDataAccessor,
    public sparseValues?: RestoreDataAccessor
  ) {}

  read(buffers: ArrayBuffer[], decoded: Map<IBufferView, Uint8Array>): TypedArray {
    const data = this.main.read(buffers, decoded);
    if (!this.sparseIndices) return data;
    return this.applySparse(data, this.sparseIndices.read(buffers, decoded), this.sparseValues!.read(buffers, decoded));
  }

  applySparse(data: TypedArray, indices: TypedArray, values: TypedArray): TypedArray {
    // A backed accessor may share its bufferView with other accessors
    const result = this.main.source ? data.slice() : data;
    const size = values.length / indices.length;
    for (let i = 0; i < indices.length; i++) {
      const offset = indices[i] * size;
      for (let j = 0; j < size; j++) {
        result[offset + j] = values[i * size + j];
      }
    }
    return result;
  }
}

/**
 * @internal
 */
export class RestoreDataAccessor {
  constructor(
    public source: IBufferView | IEXTMeshoptCompressionSchema | undefined,
    public TypedArray:
      | Uint8ArrayConstructor
      | Int8ArrayConstructor
      | Int16ArrayConstructor
      | Uint16ArrayConstructor
      | Uint32ArrayConstructor
      | Float32ArrayConstructor,
    public byteOffset: number | undefined,
    public length: number
  ) {}

  createView(buffer: ArrayBufferLike, viewOffset = 0): TypedArray {
    return new this.TypedArray(buffer, viewOffset + (this.byteOffset ?? 0), this.length);
  }

  read(buffers: ArrayBuffer[], decoded: Map<IBufferView, Uint8Array>): TypedArray {
    const { source } = this;
    if (!source) return new this.TypedArray(this.length);
    const view = decoded.get(source);
    return view
      ? this.createView(view.buffer, view.byteOffset)
      : this.createView(buffers[source.buffer], source.byteOffset);
  }
}

/**
 * @internal
 */
export class BlendShapeRestoreInfo {
  constructor(
    public blendShape: BlendShape,
    public position: BlendShapeDataRestoreInfo,
    public normal?: BlendShapeDataRestoreInfo | null,
    public tangent?: BlendShapeDataRestoreInfo | null
  ) {}
}

/**
 * @internal
 */
export class BlendShapeDataRestoreInfo {
  constructor(
    public buffer: BufferDataRestoreInfo,
    public byteOffset: number,
    public count: number,
    public normalized: boolean | undefined,
    public componentType: AccessorComponentType
  ) {}

  read(buffers: ArrayBuffer[], decoded: Map<IBufferView, Uint8Array>): Vector3[] {
    const { buffer, byteOffset, count, normalized, componentType } = this;
    return GLTFUtils.bufferToVector3Array(buffer.read(buffers, decoded), byteOffset, count, normalized, componentType);
  }
}
