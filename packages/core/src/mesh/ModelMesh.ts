import { Color, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { DataType, TypedArray } from "../base";
import { Buffer } from "../graphic/Buffer";
import { IndexBufferBinding } from "../graphic/IndexBufferBinding";
import { Mesh } from "../graphic/Mesh";
import { VertexBufferBinding } from "../graphic/VertexBufferBinding";
import { VertexElement } from "../graphic/VertexElement";
import { BufferBindFlag } from "../graphic/enums/BufferBindFlag";
import { BufferUsage } from "../graphic/enums/BufferUsage";
import { IndexFormat } from "../graphic/enums/IndexFormat";
import { VertexElementFormat } from "../graphic/enums/VertexElementFormat";
import { BlendShape } from "./BlendShape";
import { BlendShapeManager } from "./BlendShapeManager";
import { MeshTangentUtils } from "./MeshTangentUtils";
import { VertexAttribute } from "./enums/VertexAttribute";

/**
 * Mesh containing common vertex elements of the model.
 * Define draw ranges with `addSubMesh()` and assign a material to each corresponding MeshRenderer slot.
 */
export class ModelMesh extends Mesh {
  /** @internal */
  _blendShapeManager: BlendShapeManager;
  /** @internal */
  _internalVertexBufferIndex: number = -1;

  private _vertexCount: number = 0;
  private _vertexCountDirty: boolean = false;
  private _dataVersionCounter: number = 0;
  private _positionVersion = -1;
  private _indicesVersion = -1;
  private _positionBindingVersion = -1;

  private _positions: Vector3[] | null = null;
  private _normals: Vector3[] | null = null;
  private _colors: Color[] | null = null;
  private _tangents: Vector4[] | null = null;
  private _uv: Vector2[] | null = null;
  private _uv1: Vector2[] | null = null;
  private _uv2: Vector2[] | null = null;
  private _uv3: Vector2[] | null = null;
  private _uv4: Vector2[] | null = null;
  private _uv5: Vector2[] | null = null;
  private _uv6: Vector2[] | null = null;
  private _uv7: Vector2[] | null = null;
  private _boneWeights: Vector4[] | null = null;
  private _boneIndices: Vector4[] | null = null;
  private _advancedElementUpdateFlag: VertexElementFlags = VertexElementFlags.None;
  private _advancedDataUpdateFlag: VertexElementFlags = VertexElementFlags.None;
  private _advancedVertexDataVersions: number[] = new Array<number>(14); // Only have 14 vertex element can set advanced data
  private _advancedDataSyncToBuffer: boolean = false;

  private _internalVertexBufferStride: number = 0;
  private _internalVertexBufferCreatedInfo: Vector3 = new Vector3(0, 0, -1); // x:vertexCount, y:vertexStride, z:bufferIndex
  private _internalVertexElementsOffset: number = 0;
  private _internalVertexElementsFlags: VertexElementFlags = VertexElementFlags.None;

  private _vertexBufferInfos: BufferUpdateInfo[] = [];

  private _indices: Uint8Array | Uint16Array | Uint32Array | null = null;
  private _indicesFormat: IndexFormat | null = null;
  private _indicesChangeFlag: boolean = false;

  /**
   * Vertex count of mesh.
   */
  get vertexCount(): number {
    if (this._vertexCountDirty) {
      let vertexCount = 0;
      const positionElement = this._primitive._vertexElementMap[VertexAttribute.Position];
      if (positionElement) {
        const positionBufferBinding = this._primitive.vertexBufferBindings[positionElement.bindingIndex];
        if (positionBufferBinding) {
          vertexCount = positionBufferBinding.buffer.byteLength / positionBufferBinding.stride;
        }
      }
      this._vertexCount = vertexCount;
      this._vertexCountDirty = false;
    }
    return this._vertexCount;
  }

  /**
   * Vertex element collection.
   */
  get vertexElements(): Readonly<VertexElement[]> {
    this._updateVertexElements();
    return this._primitive.vertexElements;
  }

  /**
   * Vertex buffer binding collection.
   */
  get vertexBufferBindings(): ReadonlyArray<VertexBufferBinding | null> {
    // @todo: update if dirty like `vertexElements` is better
    return this._primitive.vertexBufferBindings;
  }

  /**
   * BlendShapes of this ModelMesh.
   */
  get blendShapes(): Readonly<BlendShape[]> {
    return this._blendShapeManager._blendShapes;
  }

  /**
   * BlendShape count of this ModelMesh.
   */
  get blendShapeCount(): number {
    return this._blendShapeManager._blendShapeCount;
  }

  /**
   * Create a model mesh.
   * @param engine - Engine to which the mesh belongs
   * @param name - Mesh name
   */
  constructor(engine: Engine, name?: string) {
    super(engine);
    this.name = name;
    this._blendShapeManager = new BlendShapeManager(engine, this);
  }

  /**
   * Set positions for the mesh.
   * @param positions - The positions for the mesh
   */
  setPositions(positions: Vector3[] | null): void {
    if (!this._positions && !positions && !this._primitive._vertexElementMap[VertexAttribute.Position]) {
      return;
    }

    this._updateAdvancedVertexDataMarks(VertexElementFlags.Position, VertexElementIndex.Position);
    this._positionVersion = this._advancedVertexDataVersions[VertexElementIndex.Position];
    this._positions = positions;

    this._vertexCount = positions?.length ?? 0;
    this._vertexCountDirty = false;
  }

  /**
   * Get positions for the mesh.
   * @remarks Please call the setPositions() method after modification to ensure that the modification takes effect.
   */
  getPositions(): Vector3[] | null {
    const positions = this._getVertexElementData(
      this._positions,
      VertexAttribute.Position,
      VertexElementIndex.Position,
      this._readVector3VertexData
    );
    this._positions = positions;
    return positions;
  }

  /**
   * Set per-vertex normals for the mesh.
   * @param normals - The normals for the mesh
   */
  setNormals(normals: Vector3[] | null): void {
    this._beforeSetAdvancedVertexData(normals, VertexElementFlags.Normal, VertexElementIndex.Normal);
    this._normals = normals;
  }

  /**
   * Get normals for the mesh.
   * @remarks Please call the setNormals() method after modification to ensure that the modification takes effect.
   */
  getNormals(): Vector3[] | null {
    const normals = this._getVertexElementData(
      this._normals,
      VertexAttribute.Normal,
      VertexElementIndex.Normal,
      this._readVector3VertexData
    );
    this._normals = normals;
    return normals;
  }

  /**
   * Set per-vertex colors for the mesh.
   * @param colors - The colors for the mesh
   */
  setColors(colors: Color[] | null): void {
    this._beforeSetAdvancedVertexData(colors, VertexElementFlags.Color, VertexElementIndex.Color);
    this._colors = colors;
  }

  /**
   * Get colors for the mesh.
   * @remarks Please call the setColors() method after modification to ensure that the modification takes effect.
   */
  getColors(): Color[] | null {
    const colors = this._getVertexElementData(
      this._colors,
      VertexAttribute.Color,
      VertexElementIndex.Color,
      this._readColorVertexData
    );
    this._colors = colors;
    return colors;
  }

  /**
   * Set per-vertex bone weights for the mesh.
   * @param boneWeights - The bone weights for the mesh
   */
  setBoneWeights(boneWeights: Vector4[] | null): void {
    this._beforeSetAdvancedVertexData(boneWeights, VertexElementFlags.BoneWeight, VertexElementIndex.BoneWeight);
    this._boneWeights = boneWeights;
  }

  /**
   * Get bone weights for the mesh.
   * @remarks Please call the setWeights() method after modification to ensure that the modification takes effect.
   */
  getBoneWeights(): Vector4[] | null {
    const boneWeights = this._getVertexElementData(
      this._boneWeights,
      VertexAttribute.BoneWeight,
      VertexElementIndex.BoneWeight,
      this._readVector4VertexData
    );
    this._boneWeights = boneWeights;
    return boneWeights;
  }

  /**
   * Set per-vertex bone indices for the mesh.
   * @param boneIndices - The bone indices for the mesh
   */
  setBoneIndices(boneIndices: Vector4[] | null): void {
    this._beforeSetAdvancedVertexData(boneIndices, VertexElementFlags.BoneIndex, VertexElementIndex.BoneIndex);
    this._boneIndices = boneIndices;
  }

  /**
   * Get bone indices for the mesh.
   * @remarks Please call the setBoneIndices() method after modification to ensure that the modification takes effect.
   */
  getBoneIndices(): Vector4[] | null {
    const boneIndices = this._getVertexElementData(
      this._boneIndices,
      VertexAttribute.BoneIndex,
      VertexElementIndex.BoneIndex,
      this._readVector4VertexData
    );
    this._boneIndices = boneIndices;
    return boneIndices;
  }

  /**
   * Set per-vertex tangents for the mesh.
   * @param tangents - The tangents for the mesh
   */
  setTangents(tangents: Vector4[] | null): void {
    this._beforeSetAdvancedVertexData(tangents, VertexElementFlags.Tangent, VertexElementIndex.Tangent);
    this._tangents = tangents;
  }

  /**
   * Get tangents for the mesh.
   * @remarks Please call the setTangents() method after modification to ensure that the modification takes effect.
   */
  getTangents(): Vector4[] | null {
    const tangents = this._getVertexElementData(
      this._tangents,
      VertexAttribute.Tangent,
      VertexElementIndex.Tangent,
      this._readVector4VertexData
    );
    this._tangents = tangents;
    return tangents;
  }

  /**
   * Set per-vertex uv for the mesh.
   * @param uv - The uv for the mesh
   */
  setUVs(uv: Vector2[] | null): void;
  /**
   * Set per-vertex uv for the mesh by channelIndex.
   * @param uv - The uv for the mesh
   * @param channelIndex - The index of uv channels, in [0 ~ 7] range
   */
  setUVs(uv: Vector2[] | null, channelIndex: number): void;
  setUVs(uv: Vector2[] | null, channelIndex?: number): void {
    channelIndex = channelIndex ?? 0;
    switch (channelIndex) {
      case 0:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV, VertexElementIndex.UV);
        this._uv = uv;
        break;
      case 1:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV1, VertexElementIndex.UV1);
        this._uv1 = uv;
        break;
      case 2:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV2, VertexElementIndex.UV2);
        this._uv2 = uv;
        break;
      case 3:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV3, VertexElementIndex.UV3);
        this._uv3 = uv;
        break;
      case 4:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV4, VertexElementIndex.UV4);
        this._uv4 = uv;
        break;
      case 5:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV5, VertexElementIndex.UV5);
        this._uv5 = uv;
        break;
      case 6:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV6, VertexElementIndex.UV6);
        this._uv6 = uv;
        break;
      case 7:
        this._beforeSetAdvancedVertexData(uv, VertexElementFlags.UV7, VertexElementIndex.UV7);
        this._uv7 = uv;
        break;
      default:
        throw "The index of channel needs to be in range [0 - 7].";
    }
  }

  /**
   * Get uv for the mesh.
   * @remarks Please call the setUV() method after modification to ensure that the modification takes effect.
   */
  getUVs(): Vector2[] | null;

  /**
   * Get uv for the mesh by channelIndex.
   * @param channelIndex - The index of uv channels, in [0 ~ 7] range.
   * @remarks Please call the setUV() method after modification to ensure that the modification takes effect.
   */
  getUVs(channelIndex: number): Vector2[] | null;

  getUVs(channelIndex?: number): Vector2[] | null {
    channelIndex = channelIndex ?? 0;
    switch (channelIndex) {
      case 0:
        const uvs = this._getVertexElementData(
          this._uv,
          VertexAttribute.UV,
          VertexElementIndex.UV,
          this._readVector2VertexData
        );
        this._uv = uvs;
        return uvs;
      case 1:
        const uv1s = this._getVertexElementData(
          this._uv1,
          VertexAttribute.UV1,
          VertexElementIndex.UV1,
          this._readVector2VertexData
        );
        this._uv1 = uv1s;
        return uv1s;
      case 2:
        const uv2s = this._getVertexElementData(
          this._uv2,
          VertexAttribute.UV2,
          VertexElementIndex.UV2,
          this._readVector2VertexData
        );
        this._uv2 = uv2s;
        return uv2s;
      case 3:
        const uv3s = this._getVertexElementData(
          this._uv3,
          VertexAttribute.UV3,
          VertexElementIndex.UV3,
          this._readVector2VertexData
        );
        this._uv3 = uv3s;
        return uv3s;
      case 4:
        const uv4s = this._getVertexElementData(
          this._uv4,
          VertexAttribute.UV4,
          VertexElementIndex.UV4,
          this._readVector2VertexData
        );
        this._uv4 = uv4s;
        return uv4s;
      case 5:
        const uv5s = this._getVertexElementData(
          this._uv5,
          VertexAttribute.UV5,
          VertexElementIndex.UV5,
          this._readVector2VertexData
        );
        this._uv5 = uv5s;
        return uv5s;
      case 6:
        const uv6s = this._getVertexElementData(
          this._uv6,
          VertexAttribute.UV6,
          VertexElementIndex.UV6,
          this._readVector2VertexData
        );
        this._uv6 = uv6s;
        return uv6s;
      case 7:
        const uv7s = this._getVertexElementData(
          this._uv7,
          VertexAttribute.UV7,
          VertexElementIndex.UV7,
          this._readVector2VertexData
        );
        this._uv7 = uv7s;
        return uv7s;
    }
    throw "The index of channel needs to be in range [0 - 7].";
  }

  /**
   * Set indices for the mesh.
   * @param indices - The indices for the mesh
   */
  setIndices(indices: Uint8Array | Uint16Array | Uint32Array): void {
    if (this._indices !== indices) {
      this._indices = indices;
      if (indices instanceof Uint8Array) {
        this._indicesFormat = IndexFormat.UInt8;
      } else if (indices instanceof Uint16Array) {
        this._indicesFormat = IndexFormat.UInt16;
      } else if (indices instanceof Uint32Array) {
        this._indicesFormat = IndexFormat.UInt32;
      }
    }

    this._indicesChangeFlag = true;
    this._indicesVersion = this._dataVersionCounter++;
  }

  /**
   * Get indices for the mesh.
   * @remarks Call {@link setIndices} after modifying the returned array to submit the changes.
   */
  getIndices(): Uint8Array | Uint16Array | Uint32Array | null {
    if (!this._accessible) {
      throw "Not allowed to access data while accessible is false.";
    }
    return this._indices;
  }

  /**
   * Set vertex elements.
   * @param elements - Vertex element collection
   *
   * @remarks
   * Call this method will clear the vertex data set by the setPositions(), setNormals(), setColors(), setBoneWeights(), setBoneIndices(), setTangents(), setUVs() methods.
   */
  setVertexElements(elements: VertexElement[]): void {
    const vertexElementMap = this._primitive._vertexElementMap;
    const advancedVertexDataVersions = this._advancedVertexDataVersions;
    const advancedDataUpdateFlag = this._advancedDataUpdateFlag;
    let pendingMask = 0;

    if (advancedDataUpdateFlag !== VertexElementFlags.None) {
      for (let i = 0, n = _advancedVertexAttributes.length; i < n; i++) {
        const flag = 1 << i;
        const [attribute, field] = _advancedVertexAttributes[i];
        if ((advancedDataUpdateFlag & flag) !== 0 && this[field] !== null) {
          const previousBufferVersion = this._getBufferDataVersion(vertexElementMap[attribute]);
          if ((advancedVertexDataVersions[i] ?? -1) > previousBufferVersion) {
            pendingMask |= flag;
          }
        }
      }
    }

    this._clearVertexElements();

    const count = elements.length;
    for (let i = 0; i < count; i++) {
      this._addVertexElement(elements[i]);
    }

    // Destroy internal vertex buffer immediately so its slot version resets before cache invalidation
    const internalVertexBufferIndex = this._internalVertexBufferCreatedInfo.z;
    if (internalVertexBufferIndex !== -1) {
      this._setVertexBufferBinding(internalVertexBufferIndex, null);
    }
    this._internalVertexBufferStride = 0;
    this._internalVertexElementsOffset = count;
    this._internalVertexElementsFlags = VertexElementFlags.None;

    // Clear removed attributes, superseded pending writes, and stale decoded caches across all 14 attributes
    for (let i = 0, n = _advancedVertexAttributes.length; i < n; i++) {
      const flag = 1 << i;
      const [attribute, field] = _advancedVertexAttributes[i];
      const newElement = vertexElementMap[attribute];
      const newBufferVersion = this._getBufferDataVersion(newElement);
      if (!newElement || (pendingMask & flag) === 0 || (advancedVertexDataVersions[i] ?? -1) <= newBufferVersion) {
        this[field] = null;
        this._advancedDataUpdateFlag &= ~flag;
        advancedVertexDataVersions[i] = -1;
      }
    }

    if (!vertexElementMap[VertexAttribute.Position]) {
      this._vertexCount = 0;
    }
    if (!(this._advancedDataUpdateFlag & VertexElementFlags.Position)) {
      this._positionVersion = this._dataVersionCounter++;
    }

    this._advancedElementUpdateFlag = VertexElementFlags.None;
    this._vertexCountDirty = true;
    this._blendShapeManager._destroyGPUResources();
    this._blendShapeManager._bufferBindingOffset = -1;
    this._blendShapeManager._vertexElementOffset = count;
  }

  /**
   * Set vertex buffer binding.
   * @param vertexBufferBinding - Vertex buffer binding
   * @param index - Vertex buffer index, the default value is 0
   */
  setVertexBufferBinding(vertexBufferBinding: VertexBufferBinding, index?: number): void;

  /**
   * Set vertex buffer binding.
   * @param vertexBuffer - Vertex buffer
   * @param stride - Vertex buffer data stride
   * @param index - Vertex buffer index, the default value is 0
   */
  setVertexBufferBinding(vertexBuffer: Buffer, stride: number, index?: number): void;

  setVertexBufferBinding(
    bufferOrBinding: Buffer | VertexBufferBinding,
    strideOrIndex: number = 0,
    indexOrNull: number = 0
  ): void {
    let binding = <VertexBufferBinding>bufferOrBinding;
    const isBinding = binding.buffer !== undefined;
    isBinding || (binding = new VertexBufferBinding(<Buffer>bufferOrBinding, strideOrIndex));
    const index = isBinding ? strideOrIndex : indexOrNull;

    const bindings = this._primitive.vertexBufferBindings;
    const updateInfos = this._vertexBufferInfos;

    const needLength = index + 1;
    if (bindings.length < needLength) {
      bindings.length = needLength;
      updateInfos.length = needLength;
    }

    this._setVertexBufferBinding(index, binding);

    // Reset internal vertex buffer index if by custom buffer binding
    if (index === this._internalVertexBufferIndex) {
      this._internalVertexBufferIndex = -1;
    }
    // Reset blend shape buffer binding offset if by custom buffer binding
    if (index === this._blendShapeManager._bufferBindingOffset) {
      this._blendShapeManager._bufferBindingOffset = -1;
    }
    this._vertexCountDirty = true;
  }

  /**
   * Set vertex buffer binding.
   * @param vertexBufferBindings - Vertex buffer binding
   * @param firstIndex - First vertex buffer index, the default value is 0
   */
  setVertexBufferBindings(vertexBufferBindings: VertexBufferBinding[], firstIndex: number = 0): void {
    const count = vertexBufferBindings.length;
    const bindings = this._primitive.vertexBufferBindings;
    const updateInfos = this._vertexBufferInfos;

    const needLength = firstIndex + count;
    if (bindings.length < needLength) {
      bindings.length = needLength;
      updateInfos.length = needLength;
    }

    for (let i = 0; i < count; i++) {
      const index = firstIndex + i;
      this._setVertexBufferBinding(index, vertexBufferBindings[i]);
      // Reset internal vertex buffer index if by custom buffer binding
      if (index === this._internalVertexBufferIndex) {
        this._internalVertexBufferIndex = -1;
      }
      // Reset blend shape buffer binding offset if by custom buffer binding
      if (index === this._blendShapeManager._bufferBindingOffset) {
        this._blendShapeManager._bufferBindingOffset = -1;
      }
    }
    this._vertexCountDirty = true;
  }

  /**
   * Get `VertexElement` by attribute.
   * @param attribute - Vertex attribute
   * @returns Vertex element
   */
  getVertexElement(attribute: VertexAttribute): VertexElement | null {
    this._updateVertexElements();
    return this._primitive._vertexElementMap[attribute];
  }

  /**
   * Add a BlendShape for this ModelMesh.
   * @param blendShape - The BlendShape
   */
  addBlendShape(blendShape: BlendShape): void {
    this._blendShapeManager._addBlendShape(blendShape);
  }

  /**
   * Clear all BlendShapes.
   */
  clearBlendShapes(): void {
    this._blendShapeManager._clearBlendShapes();
  }

  /**
   * Get name of BlendShape by given index.
   * @param index - The index of BlendShape
   * @returns The name of BlendShape
   */
  getBlendShapeName(index: number): string {
    const blendShapes = this._blendShapeManager._blendShapes;
    return blendShapes[index].name;
  }

  /**
   * Upload mesh data to the GPU, generating vertex elements and buffer bindings as needed.
   * Bounds must be set separately for culling.
   *
   * @param releaseData - Whether to release the data cache, release data can reduce memory usage.
   */
  uploadData(releaseData: boolean): void {
    this._updateVertexElements();

    // Shouldn't update buffer data version when sync advanced data to buffer
    this._advancedDataSyncToBuffer = true;

    // Update internal vertex buffer if needed
    this._updateInternalVertexBuffer(releaseData);

    // Update advanced vertex data to buffer
    if (this._advancedDataUpdateFlag & VertexElementFlags.All) {
      this._updateAdvancedVertices();

      const vertexBufferInfos = this._vertexBufferInfos;
      const vertexBufferBindings = this._primitive.vertexBufferBindings;
      for (let i = 0, n = vertexBufferBindings.length; i < n; i++) {
        const vertexBufferInfo = vertexBufferInfos[i];
        // VertexBufferInfo maybe undefined
        if (vertexBufferInfo?.uploadAdvancedData) {
          const buffer = vertexBufferBindings[i]?.buffer;
          buffer!.setData(buffer!.data!);
          vertexBufferInfo.uploadAdvancedData = false;
        }
      }
    }
    this._advancedDataSyncToBuffer = false;

    if (this._indicesChangeFlag) {
      const { _indices: indices } = this;
      const indexBuffer = this._primitive.indexBufferBinding?._buffer;
      if (indices) {
        if (!indexBuffer || indices.byteLength != indexBuffer.byteLength) {
          const newIndexBuffer = new Buffer(this._engine, BufferBindFlag.IndexBuffer, indices);
          newIndexBuffer._associationSuperResource(this);
          this._setIndexBufferBinding(new IndexBufferBinding(newIndexBuffer, this._indicesFormat!));
          if (indexBuffer) {
            indexBuffer._disassociationSuperResource(this);
            indexBuffer.destroy();
          }
        } else {
          indexBuffer.setData(indices);
          if (this._primitive.indexBufferBinding!._format !== this._indicesFormat) {
            this._setIndexBufferBinding(new IndexBufferBinding(indexBuffer, this._indicesFormat!));
          }
        }
      } else if (indexBuffer) {
        this._setIndexBufferBinding(null);
        indexBuffer._disassociationSuperResource(this);
        indexBuffer.destroy();
      }

      this._indicesChangeFlag = false;
    }

    const blendShapeManager = this._blendShapeManager;
    if (blendShapeManager._blendShapeCount > 0) {
      blendShapeManager._update(releaseData);
    } else {
      blendShapeManager._destroyGPUResources();
    }

    if (releaseData) {
      this._accessible = false;
      this._releaseCache(false);
    }
  }

  /**
   * Calculate tangents from readable positions, normals and UVs.
   * @remarks
   * Without indices, every three consecutive vertices form a triangle.
   * Incomplete trailing triangles and triangles with zero UV area are ignored.
   * @see http://foundationsofgameenginedev.com/FGED2-sample.pdf
   */
  calculateTangents(): void {
    const positions = this.getPositions()!;
    const normals = this.getNormals();
    const uvs = this.getUVs();

    if (!normals || !uvs) {
      throw "Set normal and uv before calculation.";
    }

    this.setTangents(MeshTangentUtils.calculateTangents(positions, normals, uvs, this._indices));
  }

  /**
   * @internal
   */
  _getGeometryVersion(includeIndices: boolean): number {
    const bufVersion = this._getBufferDataVersion(this._primitive._vertexElementMap[VertexAttribute.Position]);
    if (bufVersion !== this._positionBindingVersion) {
      this._positionBindingVersion = bufVersion;
      this._positionVersion = this._dataVersionCounter++;
    }
    return includeIndices ? Math.max(this._positionVersion, this._indicesVersion) : this._positionVersion;
  }

  /**
   * @internal
   */
  _readPhysicsPositions(): Float32Array | null | false | undefined {
    // Returns packed XYZ floats, null when empty, false when non-finite/overflowing Float32, or undefined when unreadable.
    const posEl = this._primitive._vertexElementMap[VertexAttribute.Position];
    const bufVersion = this._getBufferDataVersion(posEl);
    if ((this._advancedVertexDataVersions[VertexElementIndex.Position] ?? -1) >= bufVersion) {
      const positions = this._positions;
      const count = positions?.length ?? 0;
      if (count === 0) return null;
      const out = new Float32Array(count * 3);
      for (let i = 0, o = 0; i < count; i++, o += 3) {
        const point = positions![i];
        if (!point) return false;
        out[o] = point.x;
        out[o + 1] = point.y;
        out[o + 2] = point.z;
        // Storing into Float32Array rounds like Math.fround; summing 3 finite float32s never overflows float64.
        if (!Number.isFinite(out[o] + out[o + 1] + out[o + 2])) return false;
      }
      return out;
    }

    const binding = posEl ? this._primitive.vertexBufferBindings[posEl.bindingIndex] : undefined;
    if (!binding) return null;
    const buffer = binding.buffer;
    if (!buffer.readable) return undefined;
    const stride = binding.stride;
    const count = stride > 0 ? Math.floor(buffer.byteLength / stride) : 0;
    if (count === 0) return null;

    const format = posEl!._formatMetaInfo;
    const byteOffset = posEl!.offset;
    if (
      format.type === DataType.FLOAT &&
      format.size === 3 &&
      !format.normalized &&
      byteOffset === 0 &&
      stride === 12
    ) {
      const view = new Float32Array(buffer.data!.buffer, 0, count * 3);
      for (let i = 0, n = view.length; i < n; i++) {
        if (!Number.isFinite(view[i])) return false;
      }
      return view;
    }

    const reader = this._getVertexTypedArray(buffer.data!.buffer, format.type)!;
    const elemStride = stride / reader.BYTES_PER_ELEMENT;
    const scale = format.normalized ? format.normalizedScaleFactor : 1;
    const size = format.size;
    const out = new Float32Array(count * 3);
    let src = byteOffset / reader.BYTES_PER_ELEMENT;
    for (let i = 0, o = 0; i < count; i++, src += elemStride, o += 3) {
      const x = reader[src] * scale;
      const y = size > 1 ? reader[src + 1] * scale : 0;
      const z = size > 2 ? reader[src + 2] * scale : 0;
      if (!Number.isFinite(x + y + z)) return false;
      out[o] = x;
      out[o + 1] = y;
      out[o + 2] = z;
    }
    return out;
  }

  /**
   * @internal
   */
  override _setVertexBufferBinding(index: number, binding: VertexBufferBinding | null): void {
    const vertexBufferBindings = this._primitive.vertexBufferBindings;
    const updateInfos = this._vertexBufferInfos;
    let updateInfo = updateInfos[index];

    const previousBuffer = vertexBufferBindings[index]?.buffer;
    if (previousBuffer) {
      previousBuffer._dataUpdateManager.removeListener(updateInfo.onBufferChanged);
    }

    super._setVertexBufferBinding(index, binding);

    if (previousBuffer && index === this._internalVertexBufferCreatedInfo.z && previousBuffer !== binding?.buffer) {
      previousBuffer._disassociationSuperResource(this);
      previousBuffer.destroy();
      this._internalVertexBufferCreatedInfo.set(0, 0, -1);
    }

    if (binding) {
      if (!updateInfo) {
        updateInfo = updateInfos[index] = new BufferUpdateInfo(() => {
          if (!this._advancedDataSyncToBuffer) {
            updateInfos[index].dataVersion = this._dataVersionCounter++;
          }
        });
      }
      binding.buffer._dataUpdateManager.addListener(updateInfo.onBufferChanged);
      updateInfo.reset();
      updateInfo.onBufferChanged();
    } else {
      if (updateInfo) {
        updateInfo.dataVersion = -1;
      }
      if (index + 1 == vertexBufferBindings.length) {
        vertexBufferBindings.length--;
      }
    }
  }

  /**
   * @internal
   */
  _getVertexTypedArray(vertexDataBuffer: ArrayBufferLike, dataType: DataType): TypedArray | undefined {
    switch (dataType) {
      case DataType.BYTE:
        return new Int8Array(vertexDataBuffer);
      case DataType.UNSIGNED_BYTE:
        return new Uint8Array(vertexDataBuffer);
      case DataType.SHORT:
        return new Int16Array(vertexDataBuffer, 0, Math.floor(vertexDataBuffer.byteLength / 2));
      case DataType.UNSIGNED_SHORT:
        return new Uint16Array(vertexDataBuffer, 0, Math.floor(vertexDataBuffer.byteLength / 2));
      case DataType.FLOAT:
        return new Float32Array(vertexDataBuffer, 0, Math.floor(vertexDataBuffer.byteLength / 4));
    }
  }

  /**
   * @internal
   */
  protected override _onDestroy(): void {
    const bindings = this._primitive.vertexBufferBindings;
    for (let i = 0; i < bindings.length; i++) {
      bindings[i]?.buffer._dataUpdateManager.removeListener(this._vertexBufferInfos[i].onBufferChanged);
    }
    super._onDestroy();
    bindings[this._internalVertexBufferCreatedInfo.z]?.buffer.destroy();
    this._primitive.indexBufferBinding?._buffer.destroy();
    this._releaseCache(true);
    this._blendShapeManager._clearBlendShapes();
    this._blendShapeManager._destroyGPUResources();
  }

  private _getBufferDataVersion(element?: VertexElement): number {
    const info = element ? this._vertexBufferInfos[element.bindingIndex] : undefined;
    return info ? info.dataVersion : -1;
  }

  private _getVertexElementData<T extends VertexType>(
    vertices: T[] | null,
    vertexAttribute: VertexAttribute,
    vertexElementIndex: VertexElementIndex,
    readVertexData: (vertexAttribute: VertexAttribute) => T[] | null
  ): T[] | null {
    const advancedVertexDataVersions = this._advancedVertexDataVersions;
    const advancedDataVersion = advancedVertexDataVersions[vertexElementIndex] ?? -1;
    const bufferDataVersion = this._getBufferDataVersion(this._primitive._vertexElementMap[vertexAttribute]);
    if (advancedDataVersion >= bufferDataVersion) {
      return vertices;
    } else {
      // Retain the old version if readback throws so the next read can retry.
      const result = readVertexData.call(this, vertexAttribute);
      advancedVertexDataVersions[vertexElementIndex] = bufferDataVersion;
      return result;
    }
  }

  private _beforeSetAdvancedVertexData<T extends VertexType>(
    vertices: T[] | null,
    elementChangeFlag: VertexElementFlags,
    elementIndex: VertexElementIndex
  ): void {
    if (vertices) {
      if (vertices.length !== this._vertexCount) {
        throw "The array provided needs to be the same size as vertex count.";
      }
    }

    this._updateAdvancedVertexDataMarks(elementChangeFlag, elementIndex);
  }

  private _updateAdvancedVertexDataMarks<T extends VertexType>(
    elementChangeFlag: VertexElementFlags,
    elementIndex: VertexElementIndex
  ): void {
    this._advancedElementUpdateFlag |= elementChangeFlag;
    this._advancedDataUpdateFlag |= elementChangeFlag;
    this._advancedVertexDataVersions[elementIndex] = this._dataVersionCounter++;
  }

  private _updateInternalVertexBuffer(releaseData: boolean): void {
    const bufferStride = this._internalVertexBufferStride;
    const vertexCount = this.vertexCount;
    const bufferCreatedInfo = this._internalVertexBufferCreatedInfo;

    // If need recreate internal vertex buffer
    const needByteLength = bufferStride * vertexCount;
    if (bufferCreatedInfo.x * bufferCreatedInfo.y !== needByteLength) {
      // Destroy old internal vertex buffer
      const createdInternalBufferIndex = bufferCreatedInfo.z;
      if (createdInternalBufferIndex !== -1) {
        this._setVertexBufferBinding(createdInternalBufferIndex, null);
      }

      const vertexBufferIndex = this._internalVertexBufferIndex;
      const isCreate = bufferStride * this.vertexCount > 0;
      if (isCreate) {
        // No matter the internal buffer is stride change or vertex count change, we need set to internal buffer again
        this._advancedDataUpdateFlag |= this._internalVertexElementsFlags;

        const bufferUsage = releaseData ? BufferUsage.Static : BufferUsage.Dynamic;
        const vertexBuffer = new Buffer(this._engine, BufferBindFlag.VertexBuffer, needByteLength, bufferUsage, true);
        vertexBuffer._associationSuperResource(this);
        this._setVertexBufferBinding(vertexBufferIndex, new VertexBufferBinding(vertexBuffer, bufferStride));
      }
      bufferCreatedInfo.set(bufferStride, vertexCount, isCreate ? vertexBufferIndex : -1);
    }
  }

  private _readVector2VertexData(attributeType: string): Vector2[] | null {
    return this._readVertexData<Vector2>(attributeType, (dataReader: TypedArray, offset: number) => {
      return new Vector2(dataReader[offset], dataReader[offset + 1]);
    });
  }

  private _readVector3VertexData(attributeType: string): Vector3[] | null {
    return this._readVertexData<Vector3>(attributeType, (dataReader: TypedArray, offset: number, size: number) => {
      return new Vector3(
        dataReader[offset],
        size > 1 ? dataReader[offset + 1] : 0,
        size > 2 ? dataReader[offset + 2] : 0
      );
    });
  }

  private _readVector4VertexData(attributeType: string): Vector4[] | null {
    return this._readVertexData<Vector4>(attributeType, (dataReader: TypedArray, offset: number) => {
      return new Vector4(dataReader[offset], dataReader[offset + 1], dataReader[offset + 2], dataReader[offset + 3]);
    });
  }

  private _readColorVertexData(attributeType: string): Color[] | null {
    return this._readVertexData<Color>(attributeType, (dataReader: TypedArray, offset: number) => {
      return new Color(dataReader[offset], dataReader[offset + 1], dataReader[offset + 2], dataReader[offset + 3]);
    });
  }

  private _readVertexData<T extends VertexType>(
    attributeType: string,
    onVertexParse: (dataReader: TypedArray, offset: number, size: number) => T
  ): T[] | null {
    const primitive = this._primitive;
    const vertexElement = primitive._vertexElementMap[attributeType];
    if (!vertexElement) {
      return null;
    }

    const bufferBinding = primitive.vertexBufferBindings[vertexElement.bindingIndex];
    const buffer = bufferBinding?.buffer;
    if (!buffer) {
      return null;
    }
    if (!buffer.readable) {
      throw "Not allowed to access data while vertex buffer readable is false.";
    }

    const vertexCount = this.vertexCount;
    const formatMetaInfo = vertexElement._formatMetaInfo;
    const vertices = new Array<T>(vertexCount);
    const dataReader = this._getVertexTypedArray(buffer.data!.buffer, formatMetaInfo.type)!;
    const byteOffset = vertexElement.offset;
    const byteStride = bufferBinding.stride;

    for (let i = 0; i < vertexCount; i++) {
      const offset = (i * byteStride + byteOffset) / dataReader.BYTES_PER_ELEMENT;
      const vertex = onVertexParse(dataReader, offset, formatMetaInfo.size);
      formatMetaInfo.normalized && vertex.scale(formatMetaInfo.normalizedScaleFactor);
      vertices[i] = vertex;
    }

    return vertices;
  }

  private _updateAdvancedVertexElement(
    vertices: VertexType[] | null,
    attribute: VertexAttribute,
    flag: VertexElementFlags
  ): void {
    const primitive = this._primitive;
    const vertexElementMap = primitive._vertexElementMap;

    if (vertices) {
      if (!vertexElementMap[attribute]) {
        const format = this._getAttributeFormat(attribute);
        const offset = this._internalVertexBufferStride;
        const bufferIndex = this._getInternalVertexBufferIndex();
        this._addVertexElement(new VertexElement(attribute, offset, format, bufferIndex));

        this._internalVertexBufferStride += this._getAttributeByteLength(attribute);
        this._internalVertexElementsFlags |= flag;
        this._blendShapeManager._vertexElementOffset++;
      }
    } else {
      const vertexElement = vertexElementMap[attribute];
      if (vertexElement) {
        const index = this._primitive.vertexElements.indexOf(vertexElement);
        if (index >= this._internalVertexElementsOffset) {
          this._internalVertexBufferStride -= this._getAttributeByteLength(attribute);
          this._internalVertexElementsFlags &= ~flag;
        } else {
          // If custom element should be removed
          this._internalVertexElementsOffset--;
        }

        this._blendShapeManager._vertexElementOffset--;
        this._removeVertexElement(index);
      }
    }
  }

  private _updateAdvancedVertexElements(): void {
    const advancedElementUpdateFlag = this._advancedElementUpdateFlag;

    if (advancedElementUpdateFlag & VertexElementFlags.Position) {
      this._updateAdvancedVertexElement(this._positions, VertexAttribute.Position, VertexElementFlags.Position);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.Normal) {
      this._updateAdvancedVertexElement(this._normals, VertexAttribute.Normal, VertexElementFlags.Normal);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.Color) {
      this._updateAdvancedVertexElement(this._colors, VertexAttribute.Color, VertexElementFlags.Color);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.BoneWeight) {
      this._updateAdvancedVertexElement(this._boneWeights, VertexAttribute.BoneWeight, VertexElementFlags.BoneWeight);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.BoneIndex) {
      this._updateAdvancedVertexElement(this._boneIndices, VertexAttribute.BoneIndex, VertexElementFlags.BoneIndex);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.Tangent) {
      this._updateAdvancedVertexElement(this._tangents, VertexAttribute.Tangent, VertexElementFlags.Tangent);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV) {
      this._updateAdvancedVertexElement(this._uv, VertexAttribute.UV, VertexElementFlags.UV);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV1) {
      this._updateAdvancedVertexElement(this._uv1, VertexAttribute.UV1, VertexElementFlags.UV1);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV2) {
      this._updateAdvancedVertexElement(this._uv2, VertexAttribute.UV2, VertexElementFlags.UV2);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV3) {
      this._updateAdvancedVertexElement(this._uv3, VertexAttribute.UV3, VertexElementFlags.UV3);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV4) {
      this._updateAdvancedVertexElement(this._uv4, VertexAttribute.UV4, VertexElementFlags.UV4);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV5) {
      this._updateAdvancedVertexElement(this._uv5, VertexAttribute.UV5, VertexElementFlags.UV5);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV6) {
      this._updateAdvancedVertexElement(this._uv6, VertexAttribute.UV6, VertexElementFlags.UV6);
    }

    if (advancedElementUpdateFlag & VertexElementFlags.UV7) {
      this._updateAdvancedVertexElement(this._uv7, VertexAttribute.UV7, VertexElementFlags.UV7);
    }
  }

  private _updateVertexElements(): void {
    const vertexElements = this._primitive.vertexElements;
    const bsManager = this._blendShapeManager;
    const previousCount = vertexElements.length;
    const previousBSOffset = bsManager._vertexElementOffset;

    if (this._advancedElementUpdateFlag & VertexElementFlags.All) {
      this._updateAdvancedVertexElements();
      this._advancedElementUpdateFlag = VertexElementFlags.None;
    }

    const bsUpdate = !bsManager._useTextureMode() && bsManager._vertexElementsNeedUpdate();
    if (previousBSOffset !== bsManager._vertexElementOffset || (bsUpdate && bsManager._blendShapeCount > 0)) {
      const length = bsManager._addVertexElements(this);
      if (length < previousCount) {
        this._setVertexElementsLength(length);
      }
    }
  }

  private _writeVector2AdvancedVertexData(
    attribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    vertices: Vector2[]
  ): void {
    this._writeAdvancedVertexData(attribute, elementIndex, (typedArray: TypedArray, offset: number, index: number) => {
      const vertex = vertices[index]; // vertex maybe null or advanced data array length less than vertexCount
      if (vertex) {
        typedArray[offset] = vertex.x;
        typedArray[offset + 1] = vertex.y;
      }
    });
  }

  private _writeVector3AdvancedVertexData(
    attribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    vertices: Vector3[]
  ): void {
    this._writeAdvancedVertexData(attribute, elementIndex, (typedArray: TypedArray, offset: number, index: number) => {
      const vertex = vertices[index];
      if (vertex) {
        typedArray[offset] = vertex.x;
        typedArray[offset + 1] = vertex.y;
        typedArray[offset + 2] = vertex.z;
      }
    });
  }

  private _writeVector4AdvancedVertexData(
    attribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    vertices: Vector4[]
  ): void {
    this._writeAdvancedVertexData(attribute, elementIndex, (typedArray: TypedArray, offset: number, index: number) => {
      const vertex = vertices[index];
      if (vertex) {
        typedArray[offset] = vertex.x;
        typedArray[offset + 1] = vertex.y;
        typedArray[offset + 2] = vertex.z;
        typedArray[offset + 3] = vertex.w;
      }
    });
  }

  private _writeColorAdvancedVertexData(
    attribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    vertices: Color[]
  ): void {
    this._writeAdvancedVertexData(attribute, elementIndex, (typedArray: TypedArray, offset: number, index: number) => {
      const vertex = vertices[index];
      if (vertex) {
        typedArray[offset] = vertex.r;
        typedArray[offset + 1] = vertex.g;
        typedArray[offset + 2] = vertex.b;
        typedArray[offset + 3] = vertex.a;
      }
    });
  }

  private _writeAdvancedVertexData(
    attribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    onVertexWrite: (typedArray: TypedArray, offset: number, index: number) => void
  ): void {
    const primitive = this._primitive;
    const vertexElement = primitive._vertexElementMap[attribute];
    const bindingIndex = vertexElement.bindingIndex;
    const bufferBinding = primitive.vertexBufferBindings[bindingIndex];
    const buffer = bufferBinding?.buffer;
    if (!buffer) {
      return;
    }
    if (!buffer.readable) {
      throw "Vertex buffer is not readable, can't write vertex data.";
    }

    const advancedDataVersion = this._advancedVertexDataVersions[elementIndex] ?? -1;
    const vertexBufferInfo = this._vertexBufferInfos[bindingIndex];
    if (advancedDataVersion > vertexBufferInfo.dataVersion) {
      const formatMetaInfo = vertexElement._formatMetaInfo;
      const typedArray = this._getVertexTypedArray(buffer.data!.buffer, formatMetaInfo.type)!;
      const byteOffset = vertexElement.offset;
      const byteStride = bufferBinding.stride;
      const { BYTES_PER_ELEMENT } = typedArray;

      const { normalized, size, normalizedScaleFactor } = formatMetaInfo;
      for (let i = 0, n = this._vertexCount; i < n; i++) {
        const offset = (i * byteStride + byteOffset) / BYTES_PER_ELEMENT;
        onVertexWrite(typedArray, offset, i);
        if (normalized) {
          for (let j = 0; j < size; j++) {
            typedArray[offset + j] /= normalizedScaleFactor;
          }
        }
      }
      vertexBufferInfo.uploadAdvancedData = true;
    }
  }

  private _updateAdvancedVertices(): void {
    // prettier-ignore
    const { _positions, _normals, _colors, _advancedDataUpdateFlag, _boneWeights, _boneIndices, _tangents, _uv, _uv1, _uv2, _uv3, _uv4, _uv5, _uv6, _uv7 } = this;

    if (_positions && _advancedDataUpdateFlag & VertexElementFlags.Position) {
      this._writeVector3AdvancedVertexData(VertexAttribute.Position, VertexElementIndex.Position, _positions);
    }

    if (_normals && _advancedDataUpdateFlag & VertexElementFlags.Normal) {
      this._writeVector3AdvancedVertexData(VertexAttribute.Normal, VertexElementIndex.Normal, _normals);
    }

    if (_colors && _advancedDataUpdateFlag & VertexElementFlags.Color) {
      this._writeColorAdvancedVertexData(VertexAttribute.Color, VertexElementIndex.Color, _colors);
    }

    if (_boneWeights && _advancedDataUpdateFlag & VertexElementFlags.BoneWeight) {
      this._writeVector4AdvancedVertexData(VertexAttribute.BoneWeight, VertexElementIndex.BoneWeight, _boneWeights);
    }

    if (_boneIndices && _advancedDataUpdateFlag & VertexElementFlags.BoneIndex) {
      this._writeVector4AdvancedVertexData(VertexAttribute.BoneIndex, VertexElementIndex.BoneIndex, _boneIndices);
    }

    if (_tangents && _advancedDataUpdateFlag & VertexElementFlags.Tangent) {
      this._writeVector4AdvancedVertexData(VertexAttribute.Tangent, VertexElementIndex.Tangent, _tangents);
    }

    if (_uv && _advancedDataUpdateFlag & VertexElementFlags.UV) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV, VertexElementIndex.UV, _uv);
    }

    if (_uv1 && _advancedDataUpdateFlag & VertexElementFlags.UV1) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV1, VertexElementIndex.UV1, _uv1);
    }

    if (_uv2 && _advancedDataUpdateFlag & VertexElementFlags.UV2) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV2, VertexElementIndex.UV2, _uv2);
    }

    if (_uv3 && _advancedDataUpdateFlag & VertexElementFlags.UV3) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV3, VertexElementIndex.UV3, _uv3);
    }

    if (_uv4 && _advancedDataUpdateFlag & VertexElementFlags.UV4) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV4, VertexElementIndex.UV4, _uv4);
    }

    if (_uv5 && _advancedDataUpdateFlag & VertexElementFlags.UV5) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV5, VertexElementIndex.UV5, _uv5);
    }

    if (_uv6 && _advancedDataUpdateFlag & VertexElementFlags.UV6) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV6, VertexElementIndex.UV6, _uv6);
    }

    if (_uv7 && _advancedDataUpdateFlag & VertexElementFlags.UV7) {
      this._writeVector2AdvancedVertexData(VertexAttribute.UV7, VertexElementIndex.UV7, _uv7);
    }

    this._advancedDataUpdateFlag = 0;
  }

  private _getInternalVertexBufferIndex(): number {
    const internalVertexBufferIndex = this._internalVertexBufferIndex;
    if (internalVertexBufferIndex !== -1) {
      return internalVertexBufferIndex;
    }

    let i = 0;
    const vertexBufferBindings = this._primitive.vertexBufferBindings;
    for (let n = vertexBufferBindings.length; i < n; i++) {
      if (!vertexBufferBindings[i]) {
        break;
      }
    }
    this._internalVertexBufferIndex = i;
    return i;
  }

  private _getAttributeFormat(attribute: VertexAttribute): VertexElementFormat {
    switch (attribute) {
      case VertexAttribute.Position:
      case VertexAttribute.Normal:
        return VertexElementFormat.Vector3;
      case VertexAttribute.Color:
      case VertexAttribute.BoneWeight:
      case VertexAttribute.Tangent:
        return VertexElementFormat.Vector4;
      case VertexAttribute.BoneIndex:
        return VertexElementFormat.UByte4;
      case VertexAttribute.UV:
      case VertexAttribute.UV1:
      case VertexAttribute.UV2:
      case VertexAttribute.UV3:
      case VertexAttribute.UV4:
      case VertexAttribute.UV5:
      case VertexAttribute.UV6:
      case VertexAttribute.UV7:
        return VertexElementFormat.Vector2;
    }
  }

  private _getAttributeByteLength(attribute: VertexAttribute): number {
    switch (attribute) {
      case VertexAttribute.Position:
      case VertexAttribute.Normal:
        return 12;
      case VertexAttribute.Color:
      case VertexAttribute.BoneWeight:
      case VertexAttribute.Tangent:
        return 16;
      case VertexAttribute.BoneIndex:
        return 4;
      case VertexAttribute.UV:
      case VertexAttribute.UV1:
      case VertexAttribute.UV2:
      case VertexAttribute.UV3:
      case VertexAttribute.UV4:
      case VertexAttribute.UV5:
      case VertexAttribute.UV6:
      case VertexAttribute.UV7:
        return 8;
    }
  }

  private _releaseCache(isDestroy: boolean): void {
    this._positions = null;
    this._tangents = null;
    this._normals = null;
    this._colors = null;
    this._boneIndices = null;
    this._boneWeights = null;
    this._uv = null;
    this._uv1 = null;
    this._uv2 = null;
    this._uv3 = null;
    this._uv4 = null;
    this._uv5 = null;
    this._uv6 = null;
    this._uv7 = null;
    this._indices = null;
    this._blendShapeManager._releaseMemoryCache();

    if (!isDestroy) {
      this._primitive.vertexBufferBindings[this._internalVertexBufferIndex]?.buffer.markAsUnreadable();
      // Drop below every buffer version (-1 or higher) so future getters attempt buffer readback without mutating buffer versions.
      this._advancedVertexDataVersions.fill(-2);
    }
  }

  /** @deprecated */
  private _accessible: boolean = true;

  /**
   * @deprecated
   * Whether to access data of the mesh.
   */
  get accessible(): boolean {
    return this._accessible;
  }
}

class BufferUpdateInfo {
  dataVersion: number = -1;
  uploadAdvancedData: boolean = false;

  constructor(readonly onBufferChanged: () => void) {}

  reset(): void {
    this.uploadAdvancedData = false;
  }
}

enum VertexElementFlags {
  None = 0,
  Position = 0x1,
  Normal = 0x2,
  Color = 0x4,
  Tangent = 0x8,
  BoneWeight = 0x10,
  BoneIndex = 0x20,
  UV = 0x40,
  UV1 = 0x80,
  UV2 = 0x100,
  UV3 = 0x200,
  UV4 = 0x400,
  UV5 = 0x800,
  UV6 = 0x1000,
  UV7 = 0x2000,
  All = 0xffff
}

enum VertexElementIndex {
  Position = 0,
  Normal = 1,
  Color = 2,
  Tangent = 3,
  BoneWeight = 4,
  BoneIndex = 5,
  UV = 6,
  UV1 = 7,
  UV2 = 8,
  UV3 = 9,
  UV4 = 10,
  UV5 = 11,
  UV6 = 12,
  UV7 = 13
}

type VertexType = Vector2 | Vector3 | Vector4 | Color;

type AdvancedVertexField =
  | "_positions"
  | "_normals"
  | "_colors"
  | "_tangents"
  | "_boneWeights"
  | "_boneIndices"
  | "_uv"
  | "_uv1"
  | "_uv2"
  | "_uv3"
  | "_uv4"
  | "_uv5"
  | "_uv6"
  | "_uv7";

const _advancedVertexAttributes: ReadonlyArray<readonly [VertexAttribute, AdvancedVertexField]> = [
  [VertexAttribute.Position, "_positions"],
  [VertexAttribute.Normal, "_normals"],
  [VertexAttribute.Color, "_colors"],
  [VertexAttribute.Tangent, "_tangents"],
  [VertexAttribute.BoneWeight, "_boneWeights"],
  [VertexAttribute.BoneIndex, "_boneIndices"],
  [VertexAttribute.UV, "_uv"],
  [VertexAttribute.UV1, "_uv1"],
  [VertexAttribute.UV2, "_uv2"],
  [VertexAttribute.UV3, "_uv3"],
  [VertexAttribute.UV4, "_uv4"],
  [VertexAttribute.UV5, "_uv5"],
  [VertexAttribute.UV6, "_uv6"],
  [VertexAttribute.UV7, "_uv7"]
];
