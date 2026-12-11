import { Vector3 } from "@galacean/engine";
import { IMeshShape, IPhysicsMeshSource, MeshColliderCookingFlag } from "@galacean/engine-design";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";
import { PhysXShape } from "./PhysXShape";

/**
 * Mesh shape in PhysX.
 */
export class PhysXMeshShape extends PhysXShape implements IMeshShape {
  private static readonly _tightBoundsFlag = 1; // eTIGHT_BOUNDS = 1 (1<<0)

  /**
   * @internal
   */
  static _create(
    physXPhysics: PhysXPhysics,
    uniqueID: number,
    source: IPhysicsMeshSource,
    isConvex: boolean,
    material: PhysXPhysicsMaterial,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): PhysXMeshShape | null {
    const cookedMesh = PhysXMeshShape._cookMesh(physXPhysics, source, isConvex, cookingFlags);
    if (!cookedMesh) return null;

    const geometry = PhysXMeshShape._createGeometry(physXPhysics._physX, cookedMesh.pxMesh, isConvex, scale);
    return new PhysXMeshShape(physXPhysics, uniqueID, cookedMesh, geometry, isConvex, material);
  }

  private static _cookMesh(
    physXPhysics: PhysXPhysics,
    source: IPhysicsMeshSource,
    isConvex: boolean,
    cookingFlags: MeshColliderCookingFlag
  ): CookedMesh | null {
    const variant = isConvex
      ? 3 // Convex uses the fourth slot after the triangle preprocessing variants.
      : !(cookingFlags & MeshColliderCookingFlag.Cleaning)
        ? 2 // eDISABLE_CLEAN_MESH also disables welding.
        : cookingFlags & MeshColliderCookingFlag.VertexWelding
          ? 1 // eWELD_VERTICES
          : 0;
    const key = source._getGeometryVersion(!isConvex) * 4 + variant;
    const cache = physXPhysics._meshCookCache;
    let variants = cache.get(source);
    const existing = variants?.get(key);
    if (existing) {
      existing.users++;
      return existing;
    }

    if (!source.accessible) {
      console.warn(
        "PhysXMeshShape: mesh data is not accessible. Use mesh.uploadData(false) or enable keepMeshData at creation."
      );
      return null;
    }
    const vertexCount = source._getPositionCount();
    if (vertexCount <= 0) {
      if (vertexCount < 0) console.error("PhysXMeshShape: vertex buffer is not readable.");
      else console.warn("PhysXMeshShape: mesh has no position data.");
      return null;
    }
    const indices = isConvex ? null : source.getIndices();
    if (!isConvex && !indices) {
      console.warn("PhysXMeshShape: a non-convex mesh requires indices.");
      return null;
    }

    const { _physX: physX, _pxPhysics: physics, _pxCooking: cooking } = physXPhysics;

    const verticesPtr = PhysXMeshShape._allocatePositions(physX, source, vertexCount);
    if (!verticesPtr) return null;
    let indicesPtr = 0;
    let pxMesh: { release(): void } | null = null;

    if (isConvex) {
      pxMesh = cooking.createConvexMesh(verticesPtr, vertexCount, physics);
      if (!pxMesh) console.error("PhysXMeshShape: Failed to create convex mesh. The input geometry may be invalid.");
    } else {
      const isU32 = indices instanceof Uint32Array;
      indicesPtr = PhysXMeshShape._allocateIndices(physX, indices!, isU32);
      if (indicesPtr) {
        cooking.setMeshPreprocessFlags(variant);
        pxMesh = cooking.createTriMesh(verticesPtr, vertexCount, indicesPtr, indices!.length / 3, !isU32, physics);
        if (!pxMesh) {
          console.error("PhysXMeshShape: Failed to create triangle mesh. The input geometry may be invalid.");
        }
      }
    }

    physX._free(verticesPtr);
    if (indicesPtr) physX._free(indicesPtr);
    if (!pxMesh) return null;

    if (!variants) cache.set(source, (variants = new Map()));
    const cookedMesh: CookedMesh = { source, key, pxMesh, users: 1 };
    variants.set(key, cookedMesh);
    return cookedMesh;
  }

  private static _allocatePositions(physX: any, source: IPhysicsMeshSource, vertexCount: number): number {
    const ptr = physX._malloc(vertexCount * 3 * 4);
    if (!ptr) {
      console.error("PhysXMeshShape: could not allocate vertex data.");
      return 0;
    }
    // Read HEAPF32 after _malloc because allocation can grow WASM memory and detach prior views.
    if (source._copyPositions(physX.HEAPF32, ptr >>> 2)) return ptr;
    physX._free(ptr);
    console.error("PhysXMeshShape: vertex positions must be finite in Float32.");
    return 0;
  }

  private static _allocateIndices(physX: any, indices: Uint8Array | Uint16Array | Uint32Array, isU32: boolean): number {
    // PhysX accepts 16- or 32-bit indices, so widen 8-bit input to 16 bits.
    const bytesPerIndex = isU32 ? Uint32Array.BYTES_PER_ELEMENT : Uint16Array.BYTES_PER_ELEMENT;
    const ptr = physX._malloc(indices.length * bytesPerIndex);
    if (!ptr) {
      console.error("PhysXMeshShape: could not allocate index data.");
      return 0;
    }
    // Read HEAP* after _malloc because allocation can grow WASM memory and detach prior views.
    const heap = isU32 ? physX.HEAPU32 : physX.HEAPU16;
    heap.set(indices, ptr / bytesPerIndex);
    return ptr;
  }

  private static _createGeometry(physX: any, pxMesh: { release(): void }, isConvex: boolean, scale: Vector3): any {
    const { x: scaleX, y: scaleY, z: scaleZ } = scale;
    const meshFlag = isConvex ? PhysXMeshShape._tightBoundsFlag : 0;

    return isConvex
      ? physX.createConvexMeshGeometry(pxMesh, scaleX, scaleY, scaleZ, meshFlag)
      : physX.createTriMeshGeometry(pxMesh, scaleX, scaleY, scaleZ, meshFlag);
  }

  private readonly _physXPhysics: PhysXPhysics;
  private _cookedMesh: CookedMesh;
  private readonly _isConvex: boolean;

  private constructor(
    physXPhysics: PhysXPhysics,
    uniqueID: number,
    cookedMesh: CookedMesh,
    geometry: any,
    isConvex: boolean,
    material: PhysXPhysicsMaterial
  ) {
    super(physXPhysics, geometry, material, uniqueID);
    this._physXPhysics = physXPhysics;
    this._cookedMesh = cookedMesh;
    this._isConvex = isConvex;
  }

  setMeshData(source: IPhysicsMeshSource, cookingFlags: MeshColliderCookingFlag, scale: Vector3): boolean {
    const cookedMesh = PhysXMeshShape._cookMesh(this._physXPhysics, source, this._isConvex, cookingFlags);
    if (!cookedMesh) return false;

    this._updateGeometry(cookedMesh.pxMesh, scale);
    this._releaseCookedMesh();
    this._cookedMesh = cookedMesh;
    return true;
  }

  setScale(scale: Vector3): void {
    this._updateGeometry(this._cookedMesh.pxMesh, scale);
  }

  override destroy(): void {
    super.destroy();
    this._releaseCookedMesh();
  }

  private _releaseCookedMesh(): void {
    const cookedMesh = this._cookedMesh;
    if (--cookedMesh.users === 0) {
      const { source, key, pxMesh } = cookedMesh;
      const cache = this._physXPhysics._meshCookCache;
      const variants = cache.get(source)!;
      variants.delete(key);
      if (variants.size === 0) cache.delete(source);
      // Keep the creator reference until the last shape is done because PhysX drops the old geometry reference first.
      pxMesh.release();
    }
  }

  private _updateGeometry(pxMesh: { release(): void }, scale: Vector3): void {
    const newGeometry = PhysXMeshShape._createGeometry(this._physXPhysics._physX, pxMesh, this._isConvex, scale);
    this._pxShape.setGeometry(newGeometry);
    this._pxGeometry.delete();
    this._pxGeometry = newGeometry;
  }
}

// Shared cooks per source and input revision.
/**
 * @internal
 */
export type PhysXMeshCookCache = WeakMap<object, Map<number, CookedMesh>>;

interface CookedMesh {
  readonly source: object;
  readonly key: number;
  readonly pxMesh: { release(): void };
  users: number;
}
