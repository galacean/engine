import { IMeshShape, IPhysicsShape, MeshColliderCookingFlag } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { ModelMesh } from "../../mesh/ModelMesh";
import { Collider, ColliderDirtyFlags } from "./Collider";

/**
 * A collider based on a triangle mesh or a convex hull.
 * @remarks Simulation and queries exclude a triangle mesh used as a trigger or owned by a non-kinematic
 * {@link Rigidbody}. Each absolute world scale component must round in Float32 within `[1e-6, 1e6]`; outside that
 * range, the collider is excluded until the scale returns to range. The mesh is validated and cooked during physics
 * synchronization.
 */
export class MeshCollider extends Collider {
  private static _isValidScale(scale: Vector3): boolean {
    const minScale = Math.fround(1e-6);
    const maxScale = 1e6;
    const x = Math.fround(scale.x);
    const y = Math.fround(scale.y);
    const z = Math.fround(scale.z);
    return x >= minScale && y >= minScale && z >= minScale && x <= maxScale && y <= maxScale && z <= maxScale;
  }

  private _mesh: ModelMesh | null = null;
  private _convex = false;
  private _cookingFlags = MeshColliderCookingFlag.Cleaning | MeshColliderCookingFlag.VertexWelding;

  @ignoreClone
  private _nativeConvex = false;
  @ignoreClone
  private _rejection = MeshSyncRejection.None;

  /**
   * The mesh used for collision detection, or null to remove the shape.
   * @remarks Cooking requires readable positions, and triangle meshes also need readable indices.
   * Simulation and queries exclude a mesh if cooking fails.
   * After editing a mesh with its data setters, clear and reassign it to refresh an existing collider.
   * @throws When the mesh has been destroyed.
   */
  get mesh(): ModelMesh | null {
    return this._mesh;
  }

  set mesh(value: ModelMesh | null) {
    if (this._mesh === value) return;
    if (value?.destroyed) throw new Error("The mesh has been destroyed.");
    this._setMesh(value);
    if (!this._registeredScene) this._destroyNative();
    this._markMeshDirty();
  }

  /**
   * Whether to use a convex hull generated from the mesh vertices.
   * @defaultValue false
   */
  get convex(): boolean {
    return this._convex;
  }

  set convex(value: boolean) {
    if (this._convex === value) return;
    this._convex = value;
    this._markMeshDirty();
  }

  /**
   * Triangle mesh cooking flags. Ignored when convex is true.
   * @defaultValue `MeshColliderCookingFlag.Cleaning | MeshColliderCookingFlag.VertexWelding`
   */
  get cookingFlags(): MeshColliderCookingFlag {
    return this._cookingFlags;
  }

  set cookingFlags(value: MeshColliderCookingFlag) {
    if (this._cookingFlags === value) return;
    this._cookingFlags = value;
    if (!this._convex) this._markMeshDirty();
  }

  /**
   * Finds the closest point in a convex hull.
   * @param point - Point to measure from in world space.
   * @param outClosestPoint - Receives the closest point in world space. Left unchanged if the query fails.
   * @returns Distance in world units, 0 for a point inside or on the hull, or -1 if the hull is unavailable.
   */
  override getClosestPoint(point: Vector3, outClosestPoint: Vector3): number {
    if (!this._convex) {
      console.error("MeshCollider: getClosestPoint is only supported when convex is true.");
      return -1;
    }
    return super.getClosestPoint(point, outClosestPoint);
  }

  /**
   * @internal
   */
  override _getVolumeDistance(point: Vector3, outClosestPoint?: Vector3): number {
    return this._convex ? super._getVolumeDistance(point, outClosestPoint) : -1;
  }

  /**
   * @internal
   */
  override _nativeSupportsDynamicBody(): boolean {
    return this._nativeConvex;
  }

  /**
   * @internal
   */
  override _detach(): void {
    super._detach();
    if (!this._mesh || this._dirtyFlags & ColliderDirtyFlags.Geometry) this._destroyNative();
  }

  protected override _supportsDynamicBody(): boolean {
    return this._convex || !this._mesh;
  }

  protected override _setIsTrigger(value: boolean): void {
    if (this._isTrigger !== value) {
      this._isTrigger = value;
      const convexShape = this._nativeConvex ? this._native : null;
      convexShape?.setIsTrigger(value);
      if (!convexShape || !this._convex) this._markDirty(ColliderDirtyFlags.Ownership);
      this._attachedBody?._markMassDirty();
    }
  }

  protected override _syncNativeShape(scale: Vector3): IPhysicsShape | null {
    if (!this._mesh) return null;
    if (!this._convex && this._isTrigger) {
      if (this._rejection !== MeshSyncRejection.TriggerOnNonConvex) {
        this._rejection = MeshSyncRejection.TriggerOnNonConvex;
        console.error("MeshCollider: isTrigger is only supported when convex is true.");
      }
      return null;
    }
    if (this._rejection === MeshSyncRejection.TriggerOnNonConvex) this._rejection = MeshSyncRejection.None;
    return super._syncNativeShape(scale);
  }

  protected override _syncGeometry(previous: IMeshShape | null, scale: Vector3): IMeshShape | null {
    if (!MeshCollider._isValidScale(scale) || this._rejection === MeshSyncRejection.CookFailed) return null;
    if (previous && !(this._dirtyFlags & ColliderDirtyFlags.Geometry)) {
      previous.setScale(scale);
      return previous;
    }
    const updated = this._cook(previous, this._mesh!, scale);
    if (!updated) {
      this._rejection = MeshSyncRejection.CookFailed;
      return null;
    }
    this._nativeConvex = this._convex;
    return updated;
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this._setMesh(null);
  }

  private _markMeshDirty(): void {
    this._rejection = MeshSyncRejection.None;
    this._setGeometryDirty();
  }

  private _cook(shape: IMeshShape | null, mesh: ModelMesh, scale: Vector3): IMeshShape | null {
    if (mesh.destroyed) throw new Error("The mesh has been destroyed.");
    const convex = this._convex;
    if (!mesh.accessible) {
      console.warn(
        "MeshCollider: mesh data is not accessible. Use mesh.uploadData(false) or enable keepMeshData at creation."
      );
      return null;
    }
    let positions: Vector3[] | null;
    try {
      positions = mesh.getPositions();
    } catch (error) {
      console.error(`MeshCollider: mesh data is not readable (${error}).`);
      return null;
    }
    if (!positions || positions.length === 0) {
      console.warn("MeshCollider: mesh has no position data.");
      return null;
    }
    const indices = convex ? null : mesh.getIndices();
    if (!convex && !indices) {
      console.warn("MeshCollider: a non-convex mesh requires indices.");
      return null;
    }
    const flags = this._cookingFlags;
    if (shape && this._nativeConvex === convex) {
      return shape.setMeshData(positions, indices, flags, scale) ? shape : null;
    }
    return this.engine._nativePhysics!.createMeshShape(
      this._id,
      positions,
      indices,
      convex,
      this._getNativeMaterial(),
      flags,
      scale
    );
  }

  private _setMesh(value: ModelMesh | null): void {
    this._mesh && this._addResourceReferCount(this._mesh, -1);
    value && this._addResourceReferCount(value, 1);
    this._mesh = value;
  }
}

const enum MeshSyncRejection {
  None = 0,
  TriggerOnNonConvex = 1,
  CookFailed = 2
}
