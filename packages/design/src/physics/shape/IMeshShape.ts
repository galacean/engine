import { Vector3 } from "@galacean/engine-math";
import { MeshColliderCookingFlag } from "../enums/MeshColliderCookingFlag";
import { IPhysicsShape } from "./IPhysicsShape";

/**
 * Identifies a mesh data source for cooked mesh reuse.
 * Pass the same source object to shapes that share the data.
 * @internal
 */
export interface IPhysicsMeshSource {
  /**
   * Returns the revision of the submitted geometry. Advance it when the included data changes.
   * @param includeIndices - Whether to track triangle indices as well as vertex positions
   */
  _getGeometryVersion(includeIndices: boolean): number;
}

/**
 * Interface of a physics mesh shape.
 */
export interface IMeshShape extends IPhysicsShape {
  /**
   * Update mesh data and scale without changing the geometry type.
   * @param positions - Unscaled vertices in mesh-local space
   * @param indices - Triangle indices, or null for a convex mesh
   * @param cookingFlags - Cooking flags
   * @param scale - Absolute world scale
   * @param source - Mesh data source used to look up reusable cooked geometry
   * @returns Whether cooking succeeded. A cooking failure preserves the previous geometry.
   */
  setMeshData(
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3,
    source: IPhysicsMeshSource
  ): boolean;

  /**
   * Change the scale without cooking new mesh data.
   * @param scale - Absolute world scale
   */
  setScale(scale: Vector3): void;
}
