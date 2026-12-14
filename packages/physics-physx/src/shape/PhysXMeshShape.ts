import type { PhysXApi, PxShapeHandle, PxConvexMeshHandle, PxTriangleMeshHandle } from "../PhysXApi";
import { Vector3 } from "@galacean/engine";
import { IMeshShape, MeshColliderCookingFlag } from "@galacean/engine-design";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";
import { PhysXShape } from "./PhysXShape";

/**
 * Mesh shape in PhysX.
 */
export class PhysXMeshShape extends PhysXShape implements IMeshShape {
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
    const pxMesh = PhysXMeshShape._cookMesh(physXPhysics._physX, positions, indices, isConvex, cookingFlags);
    if (!pxMesh) return null;

    const api = physXPhysics._physX;
    const shape = pxMesh.isConvex
      ? api._pxCreateConvexMesh(uniqueID, material._pxMaterial, pxMesh.handle, scale.x, scale.y, scale.z)
      : api._pxCreateTriangleMesh(uniqueID, material._pxMaterial, pxMesh.handle, scale.x, scale.y, scale.z);
    return new PhysXMeshShape(api, shape, uniqueID, pxMesh);
  }

  private static _cookMesh(
    physX: PhysXApi,
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    cookingFlags: MeshColliderCookingFlag
  ): CookedMesh | null {
    const verticesPtr = PhysXMeshShape._allocatePositions(physX, positions);
    if (!verticesPtr) return null;
    let indicesPtr = 0;
    let pxMesh: CookedMesh | null = null;

    if (isConvex) {
      const handle = physX._pxCookConvex(verticesPtr, positions.length);
      if (handle) pxMesh = { isConvex: true, handle };
      else console.error("PhysXMeshShape: Failed to create convex mesh. The input geometry may be invalid.");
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
        const handle = physX._pxCookTriangle(
          verticesPtr,
          positions.length,
          indicesPtr,
          indices!.length / 3,
          isU32 ? 0 : 1,
          preprocessFlags
        );
        if (handle) pxMesh = { isConvex: false, handle };
        else console.error("PhysXMeshShape: Failed to create triangle mesh. The input geometry may be invalid.");
      }
    }

    physX._free(verticesPtr);
    if (indicesPtr) physX._free(indicesPtr);

    return pxMesh;
  }

  private static _allocatePositions(physX: PhysXApi, positions: readonly Vector3[]): number {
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

  private static _allocateIndices(
    physX: PhysXApi,
    indices: Uint8Array | Uint16Array | Uint32Array,
    isU32: boolean
  ): number {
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

  // Keep the creator reference while setGeometry replaces the shape's reference.
  private constructor(
    api: PhysXApi,
    shape: PxShapeHandle,
    id: number,
    private _pxMesh: CookedMesh
  ) {
    super(api, shape, id);
  }

  setMeshData(
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): boolean {
    const pxMesh = PhysXMeshShape._cookMesh(this._physX, positions, indices, this._pxMesh.isConvex, cookingFlags);
    if (!pxMesh) return false;

    this._updateGeometry(pxMesh, scale);
    this._physX._pxMeshRelease(this._pxMesh.handle);
    this._pxMesh = pxMesh;
    return true;
  }

  setScale(scale: Vector3): void {
    this._updateGeometry(this._pxMesh, scale);
  }

  override destroy(): void {
    super.destroy();
    this._physX._pxMeshRelease(this._pxMesh.handle);
  }

  private _updateGeometry(mesh: CookedMesh, scale: Vector3): void {
    const { x, y, z } = scale;
    if (mesh.isConvex) this._physX._pxShapeSetConvexMesh(this._pxShape, mesh.handle, x, y, z);
    else this._physX._pxShapeSetTriangleMesh(this._pxShape, mesh.handle, x, y, z);
  }
}
type CookedMesh = { isConvex: true; handle: PxConvexMeshHandle } | { isConvex: false; handle: PxTriangleMeshHandle };
