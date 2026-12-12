import { Vector3 } from "@galacean/engine-math";
import { MeshColliderCookingFlag } from "../enums/MeshColliderCookingFlag";
import { IPhysicsShape } from "./IPhysicsShape";

/**
 * Interface of a physics mesh shape.
 */
export interface IMeshShape extends IPhysicsShape {
  /**
   * Update mesh data and scale without changing the geometry type.
   * @param source - Mesh geometry source for cooking and reuse
   * @param cookingFlags - Cooking flags
   * @param scale - Absolute world scale
   * @returns Whether cooking succeeded. A cooking failure preserves the previous geometry.
   */
  setMeshData(source: IPhysicsMeshSource, cookingFlags: MeshColliderCookingFlag, scale: Vector3): boolean;

  /**
   * Change the scale without cooking new mesh data.
   * @param scale - Absolute world scale
   */
  setScale(scale: Vector3): void;
}

// Mesh geometry source for cooking and cooked-mesh reuse.
/**
 * @internal
 */
export interface IPhysicsMeshSource {
  readonly accessible: boolean;
  getIndices(): Uint8Array | Uint16Array | Uint32Array | null;
  _getGeometryVersion(includeIndices: boolean): number;
  // Returns vertex count, or -1 if the position buffer is unreadable.
  _getPositionCount(): number;
  _copyPositions(out: Float32Array, offset: number): boolean;
}
