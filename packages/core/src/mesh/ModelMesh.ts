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

  private _vertexCount: number = 0;
  private _dataVersionCounter: number = 0;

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

  private _internalVertexBufferIndex: number = -1;
  private _internalVertexElementsFlags: VertexElementFlags = VertexElementFlags.None;
  private _internalVertexLayoutDirty = false;
  private readonly _vertexElements: VertexElement[] = []; // Stage layout edits until the matching buffers are uploaded
  private _vertexElementsChanged = false;

  private _vertexBufferInfos: BufferUpdateInfo[] = [];

  private _indices: Uint8Array | Uint16Array | Uint32Array | null = null;
  private _indicesFormat: IndexFormat | null = null;
  private _indicesChangeFlag: boolean = false;

  /**
   * Vertex count of mesh.
   */
  get vertexCount(): number {
    return this._vertexCount;
  }

  /**
   * Vertex element collection.
   */
  get vertexElements(): Readonly<VertexElement[]> {
    this._updateVertexElements();
    return this._vertexElements;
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
    if (!this._positions && !positions) {
      return;
    }

    this._updateAdvancedVertexDataMarks(positions, VertexElementFlags.Position, VertexElementIndex.Position);
    this._positions = positions;

    this._vertexCount = positions?.length ?? 0;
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
    if (!this._hasPendingExternalData(VertexElementFlags.Position)) this._positions = positions;
    return this._getVisibleVertices(positions);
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
    if (!this._hasPendingExternalData(VertexElementFlags.Normal)) this._normals = normals;
    return this._getVisibleVertices(normals);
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
    if (!this._hasPendingExternalData(VertexElementFlags.Color)) this._colors = colors;
    return this._getVisibleVertices(colors);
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
    if (!this._hasPendingExternalData(VertexElementFlags.BoneWeight)) this._boneWeights = boneWeights;
    return this._getVisibleVertices(boneWeights);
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
    if (!this._hasPendingExternalData(VertexElementFlags.BoneIndex)) this._boneIndices = boneIndices;
    return this._getVisibleVertices(boneIndices);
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
    if (!this._hasPendingExternalData(VertexElementFlags.Tangent)) this._tangents = tangents;
    return this._getVisibleVertices(tangents);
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
        if (!this._hasPendingExternalData(VertexElementFlags.UV)) this._uv = uvs;
        return this._getVisibleVertices(uvs);
      case 1:
        const uv1s = this._getVertexElementData(
          this._uv1,
          VertexAttribute.UV1,
          VertexElementIndex.UV1,
          this._readVector2VertexData
        );
        if (!this._hasPendingExternalData(VertexElementFlags.UV1)) this._uv1 = uv1s;
        return this._getVisibleVertices(uv1s);
      case 2:
        const uv2s = this._getVertexElementData(
          this._uv2,
          VertexAttribute.UV2,
          VertexElementIndex.UV2,
          this._readVector2VertexData
        );
        if (!this._hasPendingExternalData(VertexElementFlags.UV2)) this._uv2 = uv2s;
        return this._getVisibleVertices(uv2s);
      case 3:
        const uv3s = this._getVertexElementData(
          this._uv3,
          VertexAttribute.UV3,
          VertexElementIndex.UV3,
          this._readVector2VertexData
        );
        if (!this._hasPendingExternalData(VertexElementFlags.UV3)) this._uv3 = uv3s;
        return this._getVisibleVertices(uv3s);
      case 4:
        const uv4s = this._getVertexElementData(
          this._uv4,
          VertexAttribute.UV4,
          VertexElementIndex.UV4,
          this._readVector2VertexData
        );
        if (!this._hasPendingExternalData(VertexElementFlags.UV4)) this._uv4 = uv4s;
        return this._getVisibleVertices(uv4s);
      case 5:
        const uv5s = this._getVertexElementData(
          this._uv5,
          VertexAttribute.UV5,
          VertexElementIndex.UV5,
          this._readVector2VertexData
        );
        if (!this._hasPendingExternalData(VertexElementFlags.UV5)) this._uv5 = uv5s;
        return this._getVisibleVertices(uv5s);
      case 6:
        const uv6s = this._getVertexElementData(
          this._uv6,
          VertexAttribute.UV6,
          VertexElementIndex.UV6,
          this._readVector2VertexData
        );
        if (!this._hasPendingExternalData(VertexElementFlags.UV6)) this._uv6 = uv6s;
        return this._getVisibleVertices(uv6s);
      case 7:
        const uv7s = this._getVertexElementData(
          this._uv7,
          VertexAttribute.UV7,
          VertexElementIndex.UV7,
          this._readVector2VertexData
        );
        if (!this._hasPendingExternalData(VertexElementFlags.UV7)) this._uv7 = uv7s;
        return this._getVisibleVertices(uv7s);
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
  }

  /**
   * Get indices for the mesh.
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
   * Removes data for omitted attributes. Pending edits to retained attributes apply within the new vertex count.
   */
  setVertexElements(elements: VertexElement[]): void {
    this._vertexElementsChanged = false;
    this._setVertexElements(elements);
    const applied = this._primitive.vertexElements;
    this._vertexElements.length = applied.length;
    for (let i = 0, n = applied.length; i < n; i++) {
      this._vertexElements[i] = applied[i];
    }

    // Clear data if vertex element not contains
    const vertexElementMap = this._primitive._vertexElementMap;
    vertexElementMap[VertexAttribute.Position] || this.setPositions(null);
    vertexElementMap[VertexAttribute.Normal] || this.setNormals(null);
    vertexElementMap[VertexAttribute.Color] || this.setColors(null);
    vertexElementMap[VertexAttribute.BoneWeight] || this.setBoneWeights(null);
    vertexElementMap[VertexAttribute.BoneIndex] || this.setBoneIndices(null);
    vertexElementMap[VertexAttribute.Tangent] || this.setTangents(null);
    vertexElementMap[VertexAttribute.UV] || this.setUVs(null, 0);
    vertexElementMap[VertexAttribute.UV1] || this.setUVs(null, 1);
    vertexElementMap[VertexAttribute.UV2] || this.setUVs(null, 2);
    vertexElementMap[VertexAttribute.UV3] || this.setUVs(null, 3);
    vertexElementMap[VertexAttribute.UV4] || this.setUVs(null, 4);
    vertexElementMap[VertexAttribute.UV5] || this.setUVs(null, 5);
    vertexElementMap[VertexAttribute.UV6] || this.setUVs(null, 6);
    vertexElementMap[VertexAttribute.UV7] || this.setUVs(null, 7);

    // Destroy internal vertex buffer immediately
    if (this._internalVertexBufferIndex !== -1) {
      this._setVertexBufferBinding(this._internalVertexBufferIndex, null);
      this._clearInternalVertexLayout();
    }

    this._advancedElementUpdateFlag = VertexElementFlags.None;
    const position = vertexElementMap[VertexAttribute.Position];
    const binding = position && this._primitive.vertexBufferBindings[position.bindingIndex];
    if (binding || !(this._advancedDataUpdateFlag & VertexElementFlags.Position)) {
      this._vertexCount = this._getVertexCount(position, binding);
    }

    const bsManager = this._blendShapeManager;
    bsManager._destroyGPUResources();
    bsManager._bufferBindingOffset = -1;
    bsManager._vertexElementOffset = applied.length;
    bsManager._vertexElementsDirtyFlag.flag = bsManager._blendShapeCount > 0;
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
   * @param stride - Byte stride between vertices, or 0 for tightly packed elements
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

    this._setCustomVertexBufferBinding(index, binding);
  }

  /**
   * Set vertex buffer binding.
   * @param vertexBufferBindings - Vertex buffer binding
   * @param firstIndex - First vertex buffer index, the default value is 0
   */
  setVertexBufferBindings(vertexBufferBindings: VertexBufferBinding[], firstIndex: number = 0): void {
    for (let i = 0, n = vertexBufferBindings.length; i < n; i++) {
      this._setCustomVertexBufferBinding(firstIndex + i, vertexBufferBindings[i] ?? null);
    }
  }

  /**
   * Get `VertexElement` by attribute.
   * @param attribute - Vertex attribute
   * @returns Vertex element
   */
  getVertexElement(attribute: VertexAttribute): VertexElement | null {
    this._updateVertexElements();
    return this._getVertexElement(attribute);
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
    this._updateVertexElements(true);

    // Shouldn't update buffer data version when sync advanced data to buffer
    this._advancedDataSyncToBuffer = true;

    // Update internal vertex buffer if needed
    this._updateInternalVertexBuffer(releaseData);

    // Update advanced vertex data to buffer
    if (this._advancedDataUpdateFlag) {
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

    if (this._vertexElementsChanged) {
      this._vertexElementsChanged = false;
      this._setVertexElements(this._vertexElements);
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
  override _setVertexBufferBinding(index: number, binding: VertexBufferBinding | null): void {
    const vertexBufferBindings = this._primitive.vertexBufferBindings;
    const updateInfos = this._vertexBufferInfos;
    let updateInfo = updateInfos[index];

    const previousBinding = vertexBufferBindings[index];
    if (previousBinding) {
      previousBinding.buffer._dataUpdateManager.removeListener(updateInfo.onBufferChanged);
    }

    super._setVertexBufferBinding(index, binding);

    const isInternal = index === this._internalVertexBufferIndex;
    if (isInternal && previousBinding && previousBinding.buffer !== binding?.buffer) {
      previousBinding.buffer._disassociationSuperResource(this);
      previousBinding.buffer.destroy();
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
    } else if (index + 1 == vertexBufferBindings.length) {
      vertexBufferBindings.length--;
    }
  }

  /**
   * @internal
   */
  _getVertexTypedArray(vertexDataBuffer: ArrayBufferLike, dataType: DataType): TypedArray | undefined {
    const ArrayType = this._getVertexArrayType(dataType);
    if (ArrayType) {
      // A buffer can end with bytes that do not form a complete component of this type.
      return new ArrayType(vertexDataBuffer, 0, Math.floor(vertexDataBuffer.byteLength / ArrayType.BYTES_PER_ELEMENT));
    }
  }

  private _getVertexArrayType(dataType: DataType) {
    switch (dataType) {
      case DataType.BYTE:
        return Int8Array;
      case DataType.UNSIGNED_BYTE:
        return Uint8Array;
      case DataType.SHORT:
        return Int16Array;
      case DataType.UNSIGNED_SHORT:
        return Uint16Array;
      case DataType.FLOAT:
        return Float32Array;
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
    bindings[this._internalVertexBufferIndex]?.buffer.destroy();
    this._primitive.indexBufferBinding?._buffer.destroy();
    this._releaseCache(true);
    this._blendShapeManager._clearBlendShapes();
    this._blendShapeManager._destroyGPUResources();
  }

  private _getVertexElement(attribute: VertexAttribute): VertexElement | null {
    if (!this._vertexElementsChanged) return this._primitive._vertexElementMap[attribute] ?? null;
    const elements = this._vertexElements;
    for (let i = 0, n = elements.length; i < n; i++) {
      if (elements[i].attribute === attribute) return elements[i];
    }
    return null;
  }

  private get _pendingVertexRemovals(): VertexElementFlags {
    return this._advancedElementUpdateFlag & ~this._advancedDataUpdateFlag;
  }

  // A read of a resized external binding is a temporary view, not a replacement for the setter's data.
  private _hasPendingExternalData(flag: VertexElementFlags): boolean {
    return !!(flag & this._advancedDataUpdateFlag & ~this._internalVertexElementsFlags);
  }

  // A temporary shrink limits public reads without discarding the retained attribute data.
  private _getVisibleVertices<T>(vertices: T[] | null): T[] | null {
    return vertices && vertices.length > this._vertexCount ? vertices.slice(0, this._vertexCount) : vertices;
  }

  private _getVertexElementData<T extends VertexType>(
    vertices: T[] | null,
    vertexAttribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    onVertexParse: (dataReader: TypedArray, offset: number, size: number) => T
  ): T[] | null {
    const flag = 1 << elementIndex;
    if (this._pendingVertexRemovals & flag) return null;

    let element = this._getVertexElement(vertexAttribute);
    if (!element) return vertices;

    const internal = element.bindingIndex === this._internalVertexBufferIndex;
    const versions = this._advancedVertexDataVersions;
    const cachedVersion = versions[elementIndex] ?? -1;
    const bufferDataVersion = this._vertexBufferInfos[element.bindingIndex]?.dataVersion ?? -1;
    if (cachedVersion >= bufferDataVersion) {
      // A shared attribute can change the readable count without changing the buffer.
      if (!vertices || vertices.length === this._vertexCount || (internal && vertices.length > this._vertexCount)) {
        return vertices;
      }
      if (this._advancedDataUpdateFlag & flag) {
        const binding = this._primitive.vertexBufferBindings[element.bindingIndex];
        if (internal || !binding?.buffer.readable) return vertices;
        // Keep newer edits and read only the newly exposed tail from the external buffer.
        if (cachedVersion > bufferDataVersion)
          return this._readVertexData(element, onVertexParse, this._vertexCount, vertices);
      }
    }
    let count = this._vertexCount;
    if (internal) {
      // A write to the old layout may also update records outside the current draw range.
      element = this._primitive._vertexElementMap[vertexAttribute];
      const binding = element && this._primitive.vertexBufferBindings[element.bindingIndex];
      if (!binding) return vertices;
      count = Math.min(Math.max(count, vertices?.length ?? 0), this._getElementCount(element, binding));
    }

    const data = this._readVertexData(element, onVertexParse, count);
    if (this._hasPendingExternalData(flag)) {
      // A newer external write supersedes the setter. Cache it without staging an attribute removal.
      this._advancedElementUpdateFlag &= ~flag;
      this._advancedDataUpdateFlag &= ~flag;
    } else if (internal && data && vertices) {
      // The old buffer can only supersede records it contains.
      for (let i = data.length; i < vertices.length; i++) data[i] = vertices[i];
    }
    // Refreshing the array length must not demote a retained write to the new buffer's initial version (-1).
    versions[elementIndex] = Math.max(cachedVersion, bufferDataVersion);
    return data;
  }

  private _beforeSetAdvancedVertexData<T extends VertexType>(
    vertices: T[] | null,
    elementChangeFlag: VertexElementFlags,
    elementIndex: VertexElementIndex
  ): void {
    if (vertices && vertices.length !== this._vertexCount) {
      throw "The array provided needs to be the same size as vertex count.";
    }

    this._updateAdvancedVertexDataMarks(vertices, elementChangeFlag, elementIndex);
  }

  private _updateAdvancedVertexDataMarks<T extends VertexType>(
    vertices: T[] | null,
    elementChangeFlag: VertexElementFlags,
    elementIndex: VertexElementIndex
  ): void {
    this._advancedElementUpdateFlag |= elementChangeFlag;
    if (vertices) this._advancedDataUpdateFlag |= elementChangeFlag;
    else this._advancedDataUpdateFlag &= ~elementChangeFlag;
    this._advancedVertexDataVersions[elementIndex] = this._dataVersionCounter++;
  }

  private _setCustomVertexBufferBinding(index: number, binding: VertexBufferBinding | null): void {
    const previous = this._primitive.vertexBufferBindings[index];
    const sameBuffer = previous?.buffer === binding?.buffer;
    if (index === this._internalVertexBufferIndex && sameBuffer && previous?.stride === binding?.stride) {
      // An equivalent binding keeps pending position edits and their vertex count
      if (previous !== binding) super._setVertexBufferBinding(index, binding);
      return;
    }
    this._setVertexBufferBinding(index, binding);

    // Rebinding the same buffer does not transfer ownership
    if (!sameBuffer) {
      const bsManager = this._blendShapeManager;
      if (index === this._internalVertexBufferIndex) {
        this._clearInternalVertexLayout();
      } else if (index === bsManager._bufferBindingOffset) {
        bsManager._bufferBindingOffset = -1;
        if (!bsManager._vertexBuffers.length) bsManager._vertexElementsDirtyFlag.flag = true;
      }
    }

    const position = this._getVertexElement(VertexAttribute.Position);
    if (position?.bindingIndex === index) {
      // Layout changes without data are removals. Leave additions pending until all custom slots are bound.
      const removals = this._pendingVertexRemovals;
      if (removals & VertexElementFlags.Position) return;
      if (removals) this._updateAdvancedVertexElements(removals);
      this._vertexCount = this._getVertexCount(position, binding);
    }
  }

  private _getVertexElementByteLength(element: VertexElement): number {
    const { size, type } = element._formatMetaInfo;
    return size * this._getVertexArrayType(type)!.BYTES_PER_ELEMENT;
  }

  private _getVertexCount(position: VertexElement, binding: VertexBufferBinding | null | undefined): number {
    if (!binding) return 0;

    // A vertex needs every per-vertex attribute in the position binding, but no final padding.
    let count = this._getElementCount(position, binding);
    const elements = this._vertexElements;
    for (let i = 0, n = elements.length; i < n; i++) {
      const element = elements[i];
      if (element !== position && element.bindingIndex === position.bindingIndex && !element.instanceStepRate) {
        count = Math.min(count, this._getElementCount(element, binding));
      }
    }
    return count;
  }

  private _getElementCount(element: VertexElement, binding: VertexBufferBinding): number {
    const size = this._getVertexElementByteLength(element);
    const remaining = binding.buffer.byteLength - element.offset - size;
    return remaining < 0 ? 0 : 1 + Math.floor(remaining / (binding.stride || size));
  }

  private _updateInternalVertexBuffer(releaseData: boolean): void {
    const index = this._internalVertexBufferIndex;
    if (index === -1) return;

    const binding = this._primitive.vertexBufferBindings[index];
    const layoutChanged = this._internalVertexLayoutDirty;
    // Keep a rebound buffer while its complete vertex count is unchanged.
    if (binding && !layoutChanged) {
      if (binding.buffer.byteLength === binding.stride * this.vertexCount) return;
      const position = this._getVertexElement(VertexAttribute.Position);
      if (position?.bindingIndex === index && this._getVertexCount(position, binding) === this.vertexCount) return;
    }

    // Both resizing and repacking can discard newer writes to the previous buffer.
    if (binding?.buffer.readable) {
      this._readRetainedVertexData(this._internalVertexElementsFlags);
      this._vertexBufferInfos[index].reset();
    }

    const stride = (!layoutChanged && binding?.stride) || this._layoutInternalVertexElements();
    this._internalVertexLayoutDirty = false;
    const byteLength = stride * this.vertexCount;
    if (!binding || binding.stride !== stride || binding.buffer.byteLength !== byteLength) {
      if (binding) this._setVertexBufferBinding(index, null);
      if (!byteLength) return;
      const usage = releaseData ? BufferUsage.Static : BufferUsage.Dynamic;
      const buffer = new Buffer(this._engine, BufferBindFlag.VertexBuffer, byteLength, usage, true);
      buffer._associationSuperResource(this);
      this._setVertexBufferBinding(index, new VertexBufferBinding(buffer, stride));
    }
    this._advancedDataUpdateFlag |= this._internalVertexElementsFlags;
  }

  private _readVector2VertexData(dataReader: TypedArray, offset: number): Vector2 {
    return new Vector2(dataReader[offset], dataReader[offset + 1]);
  }

  private _readVector3VertexData(dataReader: TypedArray, offset: number): Vector3 {
    return new Vector3(dataReader[offset], dataReader[offset + 1], dataReader[offset + 2]);
  }

  private _readVector4VertexData(dataReader: TypedArray, offset: number): Vector4 {
    return new Vector4(dataReader[offset], dataReader[offset + 1], dataReader[offset + 2], dataReader[offset + 3]);
  }

  private _readColorVertexData(dataReader: TypedArray, offset: number, size: number): Color {
    const alpha = size === 4 ? dataReader[offset + 3] : 1;
    return new Color(dataReader[offset], dataReader[offset + 1], dataReader[offset + 2], alpha);
  }

  private _readVertexData<T extends VertexType>(
    vertexElement: VertexElement,
    onVertexParse: (dataReader: TypedArray, offset: number, size: number) => T,
    vertexCount: number,
    edits?: T[]
  ): T[] | null {
    const bufferBinding = this._primitive.vertexBufferBindings[vertexElement.bindingIndex];
    const buffer = bufferBinding?.buffer;
    if (!buffer) {
      return null;
    }
    if (!buffer.readable) {
      throw "Not allowed to access data while vertex buffer readable is false.";
    }

    const formatMetaInfo = vertexElement._formatMetaInfo;
    const vertices = edits ? edits.slice(0, vertexCount) : new Array<T>(vertexCount);
    const dataReader = this._getVertexTypedArray(buffer.data!.buffer, formatMetaInfo.type)!;
    const byteOffset = vertexElement.offset;
    const byteStride = bufferBinding.stride || this._getVertexElementByteLength(vertexElement);

    for (let i = edits?.length ?? 0; i < vertexCount; i++) {
      const offset = (i * byteStride + byteOffset) / dataReader.BYTES_PER_ELEMENT;
      const vertex = onVertexParse(dataReader, offset, formatMetaInfo.size);
      formatMetaInfo.normalized && vertex.scale(formatMetaInfo.normalizedScaleFactor);
      vertices[i] = vertex;
    }

    return vertices;
  }

  private _editVertexElements(): VertexElement[] {
    this._vertexElementsChanged = true;
    return this._vertexElements;
  }

  private _updateAdvancedVertexElement(
    vertices: VertexType[] | null,
    attribute: VertexAttribute,
    flag: VertexElementFlags
  ): void {
    const element = this._getVertexElement(attribute);
    if (vertices) {
      if (element) return;
      if (this._internalVertexBufferIndex === -1) {
        this._internalVertexBufferIndex = this._findFreeVertexBufferIndex();
      }
      const elements = this._editVertexElements();
      const index = this._blendShapeManager._vertexElementOffset++;
      const next = new VertexElement(
        attribute,
        0,
        this._getAttributeFormat(attribute),
        this._internalVertexBufferIndex
      );
      if (index === elements.length) elements.push(next);
      else elements.splice(index, 0, next);
      this._internalVertexElementsFlags |= flag;
    } else if (element) {
      const elements = this._editVertexElements();
      elements.splice(elements.indexOf(element), 1);
      this._internalVertexElementsFlags &= ~flag;
      this._blendShapeManager._vertexElementOffset--;
    }
  }

  private _clearInternalVertexLayout(): void {
    this._internalVertexBufferIndex = -1;
    this._internalVertexElementsFlags = VertexElementFlags.None;
    this._internalVertexLayoutDirty = false;
  }

  private _readRetainedVertexData(retained: VertexElementFlags): void {
    if (retained & VertexElementFlags.Position) this.getPositions();
    if (retained & VertexElementFlags.Normal) this.getNormals();
    if (retained & VertexElementFlags.Color) this.getColors();
    if (retained & VertexElementFlags.Tangent) this.getTangents();
    if (retained & VertexElementFlags.BoneWeight) this.getBoneWeights();
    if (retained & VertexElementFlags.BoneIndex) this.getBoneIndices();
    for (let i = 0; i < 8; i++) {
      if (retained & (VertexElementFlags.UV << i)) this.getUVs(i);
    }
  }

  private _layoutInternalVertexElements(preserveOffsets = false): number {
    const index = this._internalVertexBufferIndex;
    const elements = this._vertexElements;
    let stride = 0;
    for (let i = 0, n = this._blendShapeManager._vertexElementOffset; i < n; i++) {
      const element = elements[i];
      if (element.bindingIndex !== index) continue;
      // Retained elements still address the uploaded buffer until its data is repacked
      if (preserveOffsets && this._primitive._vertexElementMap[element.attribute] === element) stride = element.offset;
      else element.offset = stride;
      stride += this._getVertexElementByteLength(element);
    }
    return stride;
  }

  private _updateAdvancedVertexElements(advancedElementUpdateFlag: VertexElementFlags, forUpload = false): void {
    const flags = this._internalVertexElementsFlags;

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

    if (flags !== this._internalVertexElementsFlags) {
      this._internalVertexLayoutDirty = true;
      if (!forUpload) this._layoutInternalVertexElements(true);
    }
    this._advancedElementUpdateFlag &= ~advancedElementUpdateFlag;
  }

  private _updateVertexElements(forUpload = false): void {
    if (this._advancedElementUpdateFlag) {
      this._updateAdvancedVertexElements(this._advancedElementUpdateFlag, forUpload);
    }

    const bsManager = this._blendShapeManager;
    if (bsManager._vertexElementsDirtyFlag.flag) {
      bsManager._updateVertexLayout();
      const elements = this._editVertexElements();
      elements.length = bsManager._vertexElementOffset;
      if (bsManager._blendShapeCount && !bsManager._useTextureMode()) {
        if (!bsManager._vertexBuffers.length || bsManager._bufferBindingOffset === -1) {
          bsManager._bufferBindingOffset = this._findFreeVertexBufferIndex();
        }
        bsManager._addVertexElements(elements);
      }
      bsManager._vertexElementsDirtyFlag.flag = false;
    }
  }

  private _writeVector2AdvancedVertexData(
    attribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    vertices: Vector2[]
  ): void {
    this._writeAdvancedVertexData(attribute, elementIndex, vertices.length, (typedArray, offset, index) => {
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
    this._writeAdvancedVertexData(attribute, elementIndex, vertices.length, (typedArray, offset, index) => {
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
    this._writeAdvancedVertexData(attribute, elementIndex, vertices.length, (typedArray, offset, index) => {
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
    this._writeAdvancedVertexData(attribute, elementIndex, vertices.length, (typedArray, offset, index, size) => {
      const vertex = vertices[index];
      if (vertex) {
        typedArray[offset] = vertex.r;
        typedArray[offset + 1] = vertex.g;
        typedArray[offset + 2] = vertex.b;
        if (size === 4) typedArray[offset + 3] = vertex.a;
      }
    });
  }

  private _writeAdvancedVertexData(
    attribute: VertexAttribute,
    elementIndex: VertexElementIndex,
    length: number,
    onVertexWrite: (typedArray: TypedArray, offset: number, index: number, size: number) => void
  ): void {
    const primitive = this._primitive;
    const vertexElement = this._getVertexElement(attribute)!;
    const bindingIndex = vertexElement.bindingIndex;
    const bufferBinding = primitive.vertexBufferBindings[bindingIndex];
    const buffer = bufferBinding?.buffer;
    if (!buffer) {
      return;
    }
    const vertexBufferInfo = this._vertexBufferInfos[bindingIndex];
    if (this._advancedVertexDataVersions[elementIndex] > vertexBufferInfo.dataVersion) {
      if (!buffer.readable) {
        throw "Vertex buffer is not readable, can't write vertex data.";
      }
      const formatMetaInfo = vertexElement._formatMetaInfo;
      const typedArray = this._getVertexTypedArray(buffer.data!.buffer, formatMetaInfo.type)!;
      const byteOffset = vertexElement.offset;
      const byteStride = bufferBinding.stride || this._getVertexElementByteLength(vertexElement);
      const { BYTES_PER_ELEMENT } = typedArray;

      const { normalized, size, normalizedScaleFactor } = formatMetaInfo;
      const count = Math.min(this.vertexCount, length);
      // A partial upload leaves the hidden tail in the buffer unchanged.
      if (count < length && bindingIndex !== this._internalVertexBufferIndex) {
        this._advancedVertexDataVersions[elementIndex] = -1;
      }
      for (let i = 0; i < count; i++) {
        const offset = (i * byteStride + byteOffset) / BYTES_PER_ELEMENT;
        onVertexWrite(typedArray, offset, i, size);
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

    if (_advancedDataUpdateFlag & VertexElementFlags.Position) {
      this._writeVector3AdvancedVertexData(VertexAttribute.Position, VertexElementIndex.Position, _positions!);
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

  private _findFreeVertexBufferIndex(): number {
    let index = 0;
    while (this._isVertexBufferSlotUsed(index)) index++;
    return index;
  }

  private _isVertexBufferSlotUsed(index: number): boolean {
    const vertexElements = this._vertexElements;
    if (this._primitive.vertexBufferBindings[index] || index === this._internalVertexBufferIndex) return true;

    // A vertex element reserves its slot even before its buffer is bound
    for (let i = 0, n = vertexElements.length; i < n; i++) {
      if (vertexElements[i].bindingIndex === index) return true;
    }
    return false;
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

      // If release data, we need update buffer data version to ensure get data method can read buffer
      const dataVersion = this._dataVersionCounter++;
      const vertexBufferInfos = this._vertexBufferInfos;
      for (let i = 0, n = vertexBufferInfos.length; i < n; i++) {
        const vertexBufferInfo = vertexBufferInfos[i];
        vertexBufferInfo && (vertexBufferInfo.dataVersion = dataVersion);
      }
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
    this.dataVersion = -1;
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
  UV7 = 0x2000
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
