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
import { Vector2 } from "@galacean/engine-math";
import { GLTFResource } from "./gltf/GLTFResource";
import type { AccessorComponentType, IBufferView } from "./gltf/GLTFSchema";
import { GLTFUtils } from "./gltf/GLTFUtils";
import { decodeMeshoptBufferView } from "./gltf/extensions/EXT_meshopt_compression";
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
    // Keep glTF buffer indices even when a meshopt fallback buffer was never requested
    let buffers = await Promise.all(this.bufferRequests.map(({ url, config }) => request<ArrayBuffer>(url, config)));
    if (this.isGLB) {
      const glb = buffers[0];
      buffers = this.glbBufferSlices.map(({ x, y }) => glb.slice(x, x + y));
    }

    await Promise.all(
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
    await Promise.all(
      Array.from(this._getMeshoptViews(), async (view) => {
        const schema: IEXTMeshoptCompressionSchema = view.extensions!.EXT_meshopt_compression;
        decoded.set(view, await decodeMeshoptBufferView(schema, buffers[schema.buffer]));
      })
    );

    const readDelta = ({ buffer, byteOffset, count, normalized, componentType }: BlendShapeDataRestoreInfo) =>
      GLTFUtils.bufferToVector3Array(buffer.read(buffers, decoded), byteOffset, count, normalized, componentType);

    for (const { mesh, vertexBuffers, indexBuffer, blendShapes } of this.meshes) {
      for (const { buffer, data } of vertexBuffers) {
        buffer.setData(data.read(buffers, decoded));
      }
      if (indexBuffer) {
        mesh.setIndices(indexBuffer.read(buffers, decoded) as Uint8Array | Uint16Array | Uint32Array);
      }
      for (const { blendShape, position, normal, tangent } of blendShapes) {
        const frame = blendShape.frames[0];
        frame.deltaPositions = readDelta(position);
        if (normal) frame.deltaNormals = readDelta(normal);
        if (tangent) frame.deltaTangents = readDelta(tangent);
      }
      mesh.uploadData(true);
    }
    return this.resource;
  }

  private _getMeshoptViews(): Set<IBufferView> {
    const views = new Set<IBufferView>();
    function add(view?: IBufferView) {
      if (view?.extensions?.EXT_meshopt_compression) views.add(view);
    }
    function collect(info: BufferDataRestoreInfo) {
      add(info.main.bufferView);
      add(info.sparseIndices?.bufferView);
      add(info.sparseValues?.bufferView);
    }

    for (const { vertexBuffers, indexBuffer, blendShapes } of this.meshes) {
      for (const { data } of vertexBuffers) collect(data);
      if (indexBuffer) collect(indexBuffer);
      for (const { position, normal, tangent } of blendShapes) {
        collect(position.buffer);
        if (normal) collect(normal.buffer);
        if (tangent) collect(tangent.buffer);
      }
    }
    return views;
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
    const result = this.main.bufferView ? data.slice() : data;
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
    public bufferView: IBufferView | undefined,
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
    const { bufferView } = this;
    if (!bufferView) return new this.TypedArray(this.length);
    const view = decoded.get(bufferView);
    return view
      ? this.createView(view.buffer, view.byteOffset)
      : this.createView(buffers[bufferView.buffer], bufferView.byteOffset);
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
}
