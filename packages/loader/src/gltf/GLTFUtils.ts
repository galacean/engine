import {
  AssetPromise,
  IndexFormat,
  Logger,
  Texture2D,
  TextureFilterMode,
  TypedArray,
  Utils,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine-core";
import { Color, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { BufferDataRestoreInfo, RestoreDataAccessor } from "../GLTFContentRestorer";
import { ImageDecoder } from "../ImageDecoder";
import {
  AccessorComponentType,
  AccessorType,
  IAccessor,
  IBufferView,
  IGLTF,
  ISampler,
  ISamplerInfo,
  TextureMagFilter,
  TextureMinFilter
} from "./GLTFSchema";
import { GLTFTextureParser } from "./parser";
import { BufferInfo, GLTFParserContext, GLTFParserType } from "./parser/GLTFParserContext";

/**
 * @internal
 */
export class GLTFUtils {
  public static floatBufferToVector2Array(buffer: Float32Array): Vector2[] {
    const bufferLen = buffer.length;
    const array = new Array<Vector2>(bufferLen / 2);
    for (let i = 0; i < bufferLen; i += 2) {
      array[i / 2] = new Vector2(buffer[i], buffer[i + 1]);
    }
    return array;
  }

  public static floatBufferToVector3Array(buffer: Float32Array): Vector3[] {
    const bufferLen = buffer.length;
    const array = new Array<Vector3>(bufferLen / 3);
    for (let i = 0; i < bufferLen; i += 3) {
      array[i / 3] = new Vector3(buffer[i], buffer[i + 1], buffer[i + 2]);
    }
    return array;
  }

  public static floatBufferToVector4Array(buffer: Float32Array): Vector4[] {
    const bufferLen = buffer.length;
    const array = new Array<Vector4>(bufferLen / 4);
    for (let i = 0; i < bufferLen; i += 4) {
      array[i / 4] = new Vector4(buffer[i], buffer[i + 1], buffer[i + 2], buffer[i + 3]);
    }
    return array;
  }

  public static floatBufferToColorArray(buffer: Float32Array, isColor3: boolean): Color[] {
    const bufferLen = buffer.length;
    const colors = new Array<Color>(bufferLen / (isColor3 ? 3 : 4));

    if (isColor3) {
      for (let i = 0; i < bufferLen; i += 3) {
        colors[i / 3] = new Color(buffer[i], buffer[i + 1], buffer[i + 2], 1.0);
      }
    } else {
      for (let i = 0; i < bufferLen; i += 4) {
        colors[i / 4] = new Color(buffer[i], buffer[i + 1], buffer[i + 2], buffer[i + 3]);
      }
    }

    return colors;
  }

  /**
   * Get the number of bytes occupied by accessor type.
   */
  static getAccessorTypeSize(accessorType: AccessorType): number {
    switch (accessorType) {
      case AccessorType.SCALAR:
        return 1;
      case AccessorType.VEC2:
        return 2;
      case AccessorType.VEC3:
        return 3;
      case AccessorType.VEC4:
        return 4;
      case AccessorType.MAT2:
        return 4;
      case AccessorType.MAT3:
        return 9;
      case AccessorType.MAT4:
        return 16;
    }
  }

  /**
   * Get the TypedArray corresponding to the component type.
   */
  static getComponentType(componentType: AccessorComponentType) {
    switch (componentType) {
      case AccessorComponentType.BYTE:
        return Int8Array;
      case AccessorComponentType.UNSIGNED_BYTE:
        return Uint8Array;
      case AccessorComponentType.SHORT:
        return Int16Array;
      case AccessorComponentType.UNSIGNED_SHORT:
        return Uint16Array;
      case AccessorComponentType.UNSIGNED_INT:
        return Uint32Array;
      case AccessorComponentType.FLOAT:
        return Float32Array;
    }
  }

  static getNormalizedComponentScale(componentType: AccessorComponentType) {
    // Reference: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_mesh_quantization#encoding-quantized-data
    switch (componentType) {
      case AccessorComponentType.BYTE:
        return 1 / 127;
      case AccessorComponentType.UNSIGNED_BYTE:
        return 1 / 255;
      case AccessorComponentType.SHORT:
        return 1 / 32767;
      case AccessorComponentType.UNSIGNED_SHORT:
        return 1 / 65535;
      default:
        throw new Error("Galacean.GLTFLoader: Unsupported normalized accessor component type.");
    }
  }

  static getAccessorBuffer(
    context: GLTFParserContext,
    bufferViews: IBufferView[] | undefined,
    accessor: IAccessor,
    vertex?: { index: number; element: VertexElement }
  ): AssetPromise<BufferInfo> {
    const { componentType, count, bufferView: viewIndex, byteOffset = 0 } = accessor;
    const TypedArray = GLTFUtils.getComponentType(componentType);
    const bytes = TypedArray.BYTES_PER_ELEMENT;
    const size = GLTFUtils.getAccessorTypeSize(accessor.type);
    const targetSize = vertex?.element._formatMetaInfo.size ?? size;
    const bufferView = viewIndex !== undefined ? bufferViews![viewIndex] : undefined;
    const byteStride = bufferView?.byteStride ?? size * bytes;
    const stride = byteStride / bytes;
    const expandColor = size === 3 && targetSize === 4 && vertex?.element.attribute.startsWith("COLOR_");

    // Strided attributes may need repacking even without sparse edits or RGB expansion.
    const key = vertex && stride !== size ? `${vertex.index}:${targetSize}:${expandColor}` : undefined;
    const cached = key && context.packedVertexBuffers[key];
    if (cached) return cached;

    const createBuffer = (view?: Uint8Array): BufferInfo => {
      if (viewIndex !== undefined && !view) throw new Error(`Failed to load glTF buffer view ${viewIndex}.`);
      const source = view && context.getBufferViewSource(bufferView!, view);
      // Only share complete bindings. Sparse replacements belong to a single accessor.
      if (view && stride !== size && !accessor.sparse && !expandColor) {
        const start = byteOffset - (byteOffset % byteStride);
        const end = byteOffset + targetSize * bytes;
        // If the last stride lacks padding, shift the whole record to the same 4-byte aligned start.
        const maxOffset = view.byteLength - count * byteStride;
        const alignedStart = Math.min(start, Math.floor(maxOffset / 4) * 4);
        const offset = Math.max(0, alignedStart, end - byteStride);
        if (offset <= maxOffset) {
          const key = viewIndex + ":" + componentType + ":" + offset + ":" + count;
          const cached = context.accessorBufferCache[key];
          if (cached) return cached;
          const main = new RestoreDataAccessor(source, TypedArray, offset, count * stride);
          const info = new BufferInfo(main.createView(view.buffer, view.byteOffset), true, byteStride);
          info.restoreInfo = new BufferDataRestoreInfo(main);
          context.accessorBufferCache[key] = info;
          return info;
        }
      }

      // The last source element need not include padding for the GPU format or stride.
      const length = (count - 1) * stride + size;
      const main = new RestoreDataAccessor(source, TypedArray, byteOffset, length);
      if (stride !== size || targetSize !== size) {
        main.packing = { count, size, stride, targetSize };
        if (expandColor) {
          main.packing.alpha = accessor.normalized ? 1 / GLTFUtils.getNormalizedComponentScale(componentType) : 1;
        }
      }
      const info = new BufferInfo(main.createView(view?.buffer, view?.byteOffset), false, targetSize * bytes);
      info.restoreInfo = new BufferDataRestoreInfo(main);
      return info;
    };

    const promise =
      viewIndex === undefined
        ? AssetPromise.resolve(createBuffer())
        : context.get<Uint8Array>(GLTFParserType.BufferView, viewIndex).then(createBuffer);

    const result = accessor.sparse
      ? promise.then((bufferInfo) =>
          GLTFUtils.processingSparseData(context, accessor, bufferInfo).then(() => bufferInfo)
        )
      : promise;
    if (key) context.packedVertexBuffers[key] = result;
    return result;
  }

  static bufferToVector3Array(
    buffer: TypedArray,
    byteOffset: number,
    count: number,
    normalized: boolean | undefined,
    componentType: AccessorComponentType
  ): Vector3[] {
    const baseOffset = byteOffset / buffer.BYTES_PER_ELEMENT;
    const stride = buffer.length / count;
    const vertices = new Array<Vector3>(count);

    const factor = normalized ? GLTFUtils.getNormalizedComponentScale(componentType) : 1;
    for (let i = 0; i < count; i++) {
      const index = baseOffset + i * stride;
      vertices[i] = new Vector3(buffer[index] * factor, buffer[index + 1] * factor, buffer[index + 2] * factor);
    }
    return vertices;
  }

  static getBufferViewData(bufferView: IBufferView, buffers: ArrayBuffer[]): ArrayBuffer {
    const { byteOffset = 0 } = bufferView;
    const arrayBuffer = buffers[bufferView.buffer];

    return arrayBuffer.slice(byteOffset, byteOffset + bufferView.byteLength);
  }

  /**
   * Get accessor data.
   */
  static processingSparseData(context: GLTFParserContext, accessor: IAccessor, bufferInfo: BufferInfo) {
    const { restoreInfo } = bufferInfo;
    const bufferViews = context.glTF.bufferViews;
    const accessorTypeSize = GLTFUtils.getAccessorTypeSize(accessor.type);
    const TypedArray = GLTFUtils.getComponentType(accessor.componentType);
    const { count, indices, values } = accessor.sparse!;

    return AssetPromise.all([
      context.get<Uint8Array>(GLTFParserType.BufferView, indices.bufferView),
      context.get<Uint8Array>(GLTFParserType.BufferView, values.bufferView)
    ])
      .then(([indexView, valueView]) => {
        const IndexArray = GLTFUtils.getComponentType(indices.componentType);
        const valueCount = count * accessorTypeSize;
        const indexSource = context.getBufferViewSource(bufferViews![indices.bufferView], indexView);
        const valueSource = context.getBufferViewSource(bufferViews![values.bufferView], valueView);
        restoreInfo.sparseIndices = new RestoreDataAccessor(indexSource, IndexArray, indices.byteOffset, count);
        restoreInfo.sparseValues = new RestoreDataAccessor(valueSource, TypedArray, values.byteOffset, valueCount);
        bufferInfo.data = restoreInfo.applySparse(
          bufferInfo.data,
          restoreInfo.sparseIndices.createView(indexView.buffer, indexView.byteOffset),
          restoreInfo.sparseValues.createView(valueView.buffer, valueView.byteOffset)
        );
      })
      .catch((e) => {
        Logger.error("GLTFUtil processingSparseData error", e);
      });
  }

  static getIndexFormat(type: AccessorComponentType): IndexFormat | undefined {
    switch (type) {
      case AccessorComponentType.UNSIGNED_BYTE:
        return IndexFormat.UInt8;
      case AccessorComponentType.UNSIGNED_SHORT:
        return IndexFormat.UInt16;
      case AccessorComponentType.UNSIGNED_INT:
        return IndexFormat.UInt32;
    }
  }

  static getElementFormat(
    type: AccessorComponentType,
    size: number,
    normalized: boolean = false
  ): VertexElementFormat | undefined {
    if (type == AccessorComponentType.FLOAT) {
      switch (size) {
        case 1:
          return VertexElementFormat.Float;
        case 2:
          return VertexElementFormat.Vector2;
        case 3:
          return VertexElementFormat.Vector3;
        case 4:
          return VertexElementFormat.Vector4;
      }
    }

    if (type == AccessorComponentType.SHORT) {
      switch (size) {
        case 2:
          return normalized ? VertexElementFormat.NormalizedShort2 : VertexElementFormat.Short2;
        case 3:
        case 4:
          return normalized ? VertexElementFormat.NormalizedShort4 : VertexElementFormat.Short4;
      }
    }

    if (type == AccessorComponentType.UNSIGNED_SHORT) {
      switch (size) {
        case 2:
          return normalized ? VertexElementFormat.NormalizedUShort2 : VertexElementFormat.UShort2;
        case 3:
        case 4:
          return normalized ? VertexElementFormat.NormalizedUShort4 : VertexElementFormat.UShort4;
      }
    }

    if (type == AccessorComponentType.BYTE) {
      switch (size) {
        case 2:
        case 3:
        case 4:
          return normalized ? VertexElementFormat.NormalizedByte4 : VertexElementFormat.Byte4;
      }
    }

    if (type == AccessorComponentType.UNSIGNED_BYTE) {
      switch (size) {
        case 2:
        case 3:
        case 4:
          return normalized ? VertexElementFormat.NormalizedUByte4 : VertexElementFormat.UByte4;
      }
    }
  }

  /**
   * Load image buffer
   */
  static loadImageBuffer(imageBuffer: TypedArray, type: string): Promise<HTMLImageElement> {
    return Promise.resolve(ImageDecoder._decode(imageBuffer, type, type));
  }

  /**
   * Parse the glb format.
   */
  static parseGLB(
    context: GLTFParserContext,
    originBuffer: ArrayBuffer
  ): {
    glTF?: IGLTF;
    buffers?: ArrayBuffer[];
    originBuffer?: ArrayBuffer;
  } | null {
    const UINT32_LENGTH = 4;
    const GLB_HEADER_MAGIC = 0x46546c67; // 'glTF'
    const GLB_HEADER_LENGTH = 12;
    const GLB_CHUNK_TYPES = { JSON: 0x4e4f534a, BIN: 0x004e4942 };

    const dataView = new DataView(originBuffer);

    // Read header
    const header = {
      magic: dataView.getUint32(0, true),
      version: dataView.getUint32(UINT32_LENGTH, true),
      length: dataView.getUint32(2 * UINT32_LENGTH, true)
    };

    // Return the original buffer if it is not a glb
    if (header.magic !== GLB_HEADER_MAGIC) {
      return { originBuffer };
    }

    // Read main data
    let chunkLength = dataView.getUint32(GLB_HEADER_LENGTH, true);
    let chunkType = dataView.getUint32(GLB_HEADER_LENGTH + UINT32_LENGTH, true);

    // Read glTF json
    if (chunkType !== GLB_CHUNK_TYPES.JSON) {
      console.error("Invalid glb chunk type. Expected 0x4E4F534A, found 0x" + chunkType.toString(16));
      return null;
    }

    const glTFData = new Uint8Array(originBuffer, GLB_HEADER_LENGTH + 2 * UINT32_LENGTH, chunkLength);
    const glTF = <IGLTF>JSON.parse(Utils.decodeText(glTFData));

    // Read all buffers
    const buffers: ArrayBuffer[] = [];
    let byteOffset = GLB_HEADER_LENGTH + 2 * UINT32_LENGTH + chunkLength;

    const restoreGLBBufferSlice = context.contentRestorer.glbBufferSlices;
    while (byteOffset < header.length) {
      chunkLength = dataView.getUint32(byteOffset, true);
      chunkType = dataView.getUint32(byteOffset + UINT32_LENGTH, true);

      if (chunkType !== GLB_CHUNK_TYPES.BIN) {
        console.error("Invalid glb chunk type. Expected 0x004E4942, found 0x" + chunkType.toString(16));
        return null;
      }

      const currentOffset = byteOffset + 2 * UINT32_LENGTH;
      const buffer = originBuffer.slice(currentOffset, currentOffset + chunkLength);
      buffers.push(buffer);
      restoreGLBBufferSlice.push(new Vector2(currentOffset, chunkLength));

      byteOffset += chunkLength + 2 * UINT32_LENGTH;
    }

    return {
      glTF,
      buffers
    };
  }

  static parseSampler(texture: Texture2D, samplerInfo: ISamplerInfo): void {
    const { filterMode, wrapModeU, wrapModeV } = samplerInfo;

    if (filterMode !== undefined) {
      texture.filterMode = filterMode;
    }

    if (wrapModeU !== undefined) {
      texture.wrapModeU = wrapModeU;
    }

    if (wrapModeV !== undefined) {
      texture.wrapModeV = wrapModeV;
    }
  }

  static getSamplerInfo(sampler: ISampler): ISamplerInfo {
    const { minFilter, magFilter, wrapS, wrapT } = sampler;
    const info = <ISamplerInfo>{};

    if (minFilter || magFilter) {
      info.mipmap = minFilter !== undefined && minFilter >= TextureMinFilter.NEAREST_MIPMAP_NEAREST;

      if (magFilter === TextureMagFilter.NEAREST) {
        info.filterMode = TextureFilterMode.Point;
      } else {
        if (minFilter !== undefined && minFilter <= TextureMinFilter.LINEAR_MIPMAP_NEAREST) {
          info.filterMode = TextureFilterMode.Bilinear;
        } else {
          info.filterMode = TextureFilterMode.Trilinear;
        }
      }
    }

    if (wrapS) {
      info.wrapModeU = GLTFTextureParser._wrapMap[wrapS];
    }

    if (wrapT) {
      info.wrapModeV = GLTFTextureParser._wrapMap[wrapT];
    }

    return info;
  }
}
