import { Vector3 } from "@galacean/engine";
import { IMeshShape, MeshColliderCookingFlag } from "@galacean/engine-design";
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
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    material: PhysXPhysicsMaterial,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): PhysXMeshShape | null {
    const pxMesh = PhysXMeshShape._cookMesh(physXPhysics, positions, indices, isConvex, cookingFlags);
    if (!pxMesh) return null;

    const geometry = PhysXMeshShape._createGeometry(physXPhysics._physX, pxMesh, isConvex, scale);
    return new PhysXMeshShape(physXPhysics, uniqueID, pxMesh, geometry, isConvex, material);
  }

  private static _cookMesh(
    physXPhysics: PhysXPhysics,
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    cookingFlags: MeshColliderCookingFlag
  ): { release(): void } | null {
    const { _physX: physX, _pxPhysics: physics, _pxCooking: cooking } = physXPhysics;

    const verticesPtr = PhysXMeshShape._allocatePositions(physX, positions);
    if (!verticesPtr) return null;
    let indicesPtr = 0;
    let pxMesh: { release(): void } | null = null;

    if (isConvex) {
      pxMesh = cooking.createConvexMesh(verticesPtr, positions.length, physics);
      !pxMesh && console.error("PhysXMeshShape: Failed to create convex mesh. The input geometry may be invalid.");
    } else {
      const isU32 = indices instanceof Uint32Array;
      indicesPtr = PhysXMeshShape._allocateIndices(physX, indices!, isU32);
      if (indicesPtr) {
        let preprocessFlags = 0;
        if (!(cookingFlags & MeshColliderCookingFlag.Cleaning)) {
          preprocessFlags = 2; // eDISABLE_CLEAN_MESH also disables welding.
        } else if (cookingFlags & MeshColliderCookingFlag.VertexWelding) {
          preprocessFlags = 1; // eWELD_VERTICES
        }
        cooking.setMeshPreprocessFlags(preprocessFlags);
        pxMesh = cooking.createTriMesh(verticesPtr, positions.length, indicesPtr, indices!.length / 3, !isU32, physics);
        !pxMesh && console.error("PhysXMeshShape: Failed to create triangle mesh. The input geometry may be invalid.");
      }
    }

    physX._free(verticesPtr);
    indicesPtr && physX._free(indicesPtr);

    return pxMesh;
  }

  private static _allocatePositions(physX: any, positions: readonly Vector3[]): number {
    const length = positions.length;
    const ptr = physX._malloc(length * 3 * 4);
    if (!ptr) {
      console.error("PhysXMeshShape: could not allocate vertex data.");
      return 0;
    }
    // Read HEAPF32 after _malloc because allocation can grow WASM memory and detach prior views.
    const heap: Float32Array = physX.HEAPF32;
    let i = 0;
    for (let offset = ptr / Float32Array.BYTES_PER_ELEMENT; i < length; i++, offset += 3) {
      const point = positions[i];
      if (!point) break;
      const x = Math.fround(point.x);
      const y = Math.fround(point.y);
      const z = Math.fround(point.z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) break;
      heap[offset] = x;
      heap[offset + 1] = y;
      heap[offset + 2] = z;
    }
    if (i === length) return ptr;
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
  // Keep the creator reference while setGeometry replaces the shape's reference during a scale change.
  private _pxMesh: { release(): void };
  private readonly _isConvex: boolean;

  private constructor(
    physXPhysics: PhysXPhysics,
    uniqueID: number,
    pxMesh: { release(): void },
    geometry: any,
    isConvex: boolean,
    material: PhysXPhysicsMaterial
  ) {
    super(physXPhysics, geometry, material, uniqueID);
    this._physXPhysics = physXPhysics;
    this._pxMesh = pxMesh;
    this._isConvex = isConvex;
  }

  /**
   * {@inheritDoc IMeshShape.setMeshData }
   */
  setMeshData(
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): boolean {
    const pxMesh = PhysXMeshShape._cookMesh(this._physXPhysics, positions, indices, this._isConvex, cookingFlags);
    if (!pxMesh) {
      return false;
    }

    this._updateGeometry(pxMesh, scale);
    this._pxMesh.release();
    this._pxMesh = pxMesh;
    return true;
  }

  /**
   * {@inheritDoc IMeshShape.setScale }
   */
  setScale(scale: Vector3): void {
    this._updateGeometry(this._pxMesh, scale);
  }

  /**
   * {@inheritDoc IPhysicsShape.destroy }
   */
  override destroy(): void {
    super.destroy();
    this._pxMesh.release();
  }

  private _updateGeometry(pxMesh: { release(): void }, scale: Vector3): void {
    const newGeometry = PhysXMeshShape._createGeometry(this._physXPhysics._physX, pxMesh, this._isConvex, scale);
    this._pxShape.setGeometry(newGeometry);
    this._pxGeometry.delete();
    this._pxGeometry = newGeometry;
  }
}
