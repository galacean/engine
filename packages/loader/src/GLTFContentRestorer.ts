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
  bufferTextures: EmbeddedTextureRestorer[] = [];
  meshes: ModelMeshRestoreInfo[] = [];

  override restoreContent(): AssetPromise<GLTFResource> {
    return AssetPromise.resolve(this._restoreContent());
  }

  addBufferTexture(texture: Texture2D, view: IBufferView, mimeType: string): void {
    const source = this.bufferRequests[this.isGLB ? 0 : view.buffer];
    const offset = this.isGLB ? this.glbBufferSlices[view.buffer].x : 0;
    const restorer = new EmbeddedTextureRestorer(texture, view, mimeType, source, offset);
    // Device loss can occur before the rest of the model finishes loading.
    texture.engine.resourceManager.addContentRestorer(restorer);
    this.bufferTextures.push(restorer);
  }

  private async _restoreContent(): Promise<GLTFResource> {
    // Keep glTF buffer indices even when a meshopt fallback buffer was never requested
    let buffers = await AssetPromise.all(
      this.bufferRequests.map(({ url, config }) => request<ArrayBuffer>(url, config))
    );
    if (this.isGLB) {
      const glb = buffers[0];
      buffers = this.glbBufferSlices.map(({ x, y }) => glb.slice(x, x + y));
    }

    await AssetPromise.all(
      this.bufferTextures.map((info) => info.restore(buffers[info.bufferView.buffer], this.resource.url))
    );

    const decoded = new Map<IBufferView, Uint8Array>();
    await AssetPromise.all(
      Array.from(this._getMeshoptViews(), async (source) => {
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

  private _getMeshoptViews(): Set<IEXTMeshoptCompressionSchema> {
    const views = new Set<IEXTMeshoptCompressionSchema>();
    for (const { vertexBuffers, indexBuffer, blendShapes } of this.meshes) {
      for (const { data } of vertexBuffers) data.collectMeshoptViews(views);
      indexBuffer?.collectMeshoptViews(views);
      for (const { position, normal, tangent } of blendShapes) {
        position.buffer.collectMeshoptViews(views);
        normal?.buffer.collectMeshoptViews(views);
        tangent?.buffer.collectMeshoptViews(views);
      }
    }
    return views;
  }
}

/**
 * @internal
 */
export class BufferRequestInfo {
  private _pending?: AssetPromise<ArrayBuffer>;

  constructor(
    public url: string,
    public config: RequestConfig
  ) {}

  // Textures sharing a buffer can be restored independently in the same device recovery.
  requestBuffer(): AssetPromise<ArrayBuffer> {
    return (this._pending ??= request<ArrayBuffer>(this.url, this.config).finally(() => {
      this._pending = undefined;
    }));
  }
}

// A texture may outlive the model. Retain only its own source and view.
class EmbeddedTextureRestorer extends ContentRestorer<Texture2D> {
  constructor(
    texture: Texture2D,
    readonly bufferView: IBufferView,
    private readonly mimeType: string,
    private readonly source: BufferRequestInfo,
    private readonly offset: number
  ) {
    super(texture);
  }

  override restoreContent(): AssetPromise<Texture2D> {
    return this.source.requestBuffer().then((buffer) => this.restore(buffer, this.source.url, this.offset));
  }

  async restore(buffer: ArrayBuffer, url: string, offset = 0): Promise<Texture2D> {
    const { resource: texture, bufferView, mimeType } = this;
    const data = new Uint8Array(buffer, offset + (bufferView.byteOffset ?? 0), bufferView.byteLength);
    if (mimeType === "image/ktx2") {
      const { result } = await KTX2Loader._parseBuffer(data, texture.engine);
      if (texture.destroyed) return texture;
      const mipmaps = result.faces[0];
      for (let i = 0; i < mipmaps.length; i++) {
        texture.setPixelBuffer(mipmaps[i].data, i);
      }
    } else {
      const image = await ImageDecoder._decode(data, url, mimeType);
      if (texture.destroyed) return texture;
      texture.setImageSource(image);
      texture.generateMipmaps();
    }
    return texture;
  }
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

  collectMeshoptViews(views: Set<IEXTMeshoptCompressionSchema>): void {
    this.main.collectMeshoptView(views);
    this.sparseIndices?.collectMeshoptView(views);
    this.sparseValues?.collectMeshoptView(views);
  }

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

  collectMeshoptView(views: Set<IEXTMeshoptCompressionSchema>): void {
    const meshopt = this.source as IEXTMeshoptCompressionSchema | undefined;
    if (meshopt?.mode !== undefined) views.add(meshopt);
  }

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
