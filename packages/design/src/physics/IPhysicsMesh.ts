/** Geometry to cook. A mirrored convex hull reflects the source positions across the local YZ plane. */
export type PhysicsMeshType = "triangle" | "convex" | "mirroredConvex";

/**
 * Shared, scale-independent cooked mesh geometry for a physics backend.
 */
export interface IPhysicsMesh {
  /**
   * Release this cooked physics mesh handle.
   * @remarks Do not pass a destroyed mesh to `createMeshShape` or `setMesh`, or call `setScale` on shapes still
   * referencing it; those shapes may only be detached, replaced, or destroyed.
   */
  destroy(): void;
}
