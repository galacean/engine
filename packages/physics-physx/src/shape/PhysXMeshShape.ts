import type { PhysXApi, PxConvexMeshHandle, PxShapeHandle, PxTriangleMeshHandle } from "../PhysXApi";
import { Vector3 } from "@galacean/engine";
import { IMeshPhysicsShape, IPhysicsMesh, MeshColliderCookingFlag, PhysicsMeshType } from "@galacean/engine-design";
import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";
import { PhysXShape } from "./PhysXShape";

/**
 * Shared cooked mesh geometry in PhysX.
 */
export class PhysXMesh implements IPhysicsMesh {
  /**
   * @internal
   */
  static _cook(
    physX: PhysXApi,
    positions: Float32Array,
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    type: PhysicsMeshType,
    cookingFlags: MeshColliderCookingFlag
  ): PhysXMesh | null {
    const verticesPtr = physX._malloc(positions.byteLength);
    if (!verticesPtr) {
      console.error("PhysXMeshShape: could not allocate vertex data.");
      return null;
    }
    // Read HEAPF32 after _malloc because allocation can grow WASM memory and detach prior views.
    const heap = physX.HEAPF32;
    const start = verticesPtr >>> 2;
    heap.set(positions, start);
    if (type === "mirroredConvex") {
      // Mirror only the WASM copy. The source may be a view into the render buffer.
      for (let i = start, end = start + positions.length; i < end; i += 3) heap[i] = -heap[i];
    }

    const vertexCount = positions.length / 3;
    let indicesPtr = 0;
    let cooked: PhysXMesh | null = null;

    if (type !== "triangle") {
      const handle = physX._pxCookConvex(verticesPtr, vertexCount);
      if (handle) cooked = new PhysXMesh(physX, handle, true);
      else console.error("PhysXMeshShape: Failed to create convex mesh. The input geometry may be invalid.");
    } else {
      const isU32 = indices instanceof Uint32Array;
      indicesPtr = PhysXMesh._allocateIndices(physX, indices!, isU32);
      if (indicesPtr) {
        let preprocessFlags = 0;
        if (!(cookingFlags & MeshColliderCookingFlag.Cleaning)) {
          preprocessFlags = 2; // eDISABLE_CLEAN_MESH also disables welding.
        } else if (cookingFlags & MeshColliderCookingFlag.VertexWelding) {
          preprocessFlags = 1; // eWELD_VERTICES
        }
        const handle = physX._pxCookTriangle(
          verticesPtr,
          vertexCount,
          indicesPtr,
          indices!.length / 3,
          isU32 ? 0 : 1,
          preprocessFlags
        );
        if (handle) cooked = new PhysXMesh(physX, handle, false);
        else console.error("PhysXMeshShape: Failed to create triangle mesh. The input geometry may be invalid.");
      }
    }

    physX._free(verticesPtr);
    if (indicesPtr) physX._free(indicesPtr);

    return cooked;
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

  /** @internal */
  readonly _handle: PxConvexMeshHandle | PxTriangleMeshHandle;
  /** @internal */
  readonly _isConvex: boolean;

  private readonly _physX: PhysXApi;

  private constructor(physX: PhysXApi, handle: PxConvexMeshHandle | PxTriangleMeshHandle, isConvex: boolean) {
    this._physX = physX;
    this._handle = handle;
    this._isConvex = isConvex;
  }

  destroy(): void {
    this._physX._pxMeshRelease(this._handle);
  }
}

/**
 * Mesh shape in PhysX.
 */
export class PhysXMeshShape extends PhysXShape implements IMeshPhysicsShape {
  /**
   * @internal
   */
  static _create(
    api: PhysXApi,
    uniqueID: number,
    mesh: PhysXMesh,
    material: PhysXPhysicsMaterial,
    scale: Vector3
  ): PhysXMeshShape {
    const shape = mesh._isConvex
      ? api._pxCreateConvexMesh(
          uniqueID,
          material._pxMaterial,
          mesh._handle as PxConvexMeshHandle,
          scale.x,
          scale.y,
          scale.z
        )
      : api._pxCreateTriangleMesh(
          uniqueID,
          material._pxMaterial,
          mesh._handle as PxTriangleMeshHandle,
          scale.x,
          scale.y,
          scale.z
        );
    return new PhysXMeshShape(api, shape, uniqueID, mesh);
  }

  private _mesh: PhysXMesh;

  private constructor(api: PhysXApi, shape: PxShapeHandle, id: number, mesh: PhysXMesh) {
    super(api, shape, id);
    this._mesh = mesh;
  }

  setMesh(mesh: PhysXMesh, scale: Vector3): void {
    this._mesh = mesh;
    this._updateGeometry(mesh, scale);
  }

  setScale(scale: Vector3): void {
    this._updateGeometry(this._mesh, scale);
  }

  private _updateGeometry(mesh: PhysXMesh, scale: Vector3): void {
    const { x, y, z } = scale;
    if (mesh._isConvex) {
      this._physX._pxShapeSetConvexMesh(this._pxShape, mesh._handle as PxConvexMeshHandle, x, y, z);
    } else {
      this._physX._pxShapeSetTriangleMesh(this._pxShape, mesh._handle as PxTriangleMeshHandle, x, y, z);
    }
  }
}
