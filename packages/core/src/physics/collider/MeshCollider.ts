import { IMeshPhysicsShape, IPhysics, IPhysicsMesh, MeshColliderCookingFlag } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { ModelMesh } from "../../mesh/ModelMesh";
import { ColliderDirtyFlags } from "../enums/ColliderDirtyFlags";
import { ShapeModifyFlags } from "../interface/IShapeOwner";
import { PhysicsUtils } from "../PhysicsUtils";
import { Collider } from "./Collider";

/**
 * A collider based on a triangle mesh or a convex hull.
 * @remarks Simulation and queries exclude a triangle mesh used as a trigger or owned by a non-kinematic
 * {@link Rigidbody}. Each absolute world scale component must round in Float32 within `[1e-6, 1e6]`; outside that
 * range, the collider is excluded until the scale returns to range. The mesh is validated and cooked during physics
 * synchronization.
 */
export class MeshCollider extends Collider {
  private static readonly _cookedMeshes = new WeakMap<IPhysics, WeakMap<ModelMesh, Map<number, CookedMeshEntry>>>();

  private static _isValidScale(scale: Vector3): boolean {
    const minScale = Math.fround(1e-6);
    const maxScale = 1e6;
    const x = Math.fround(scale.x);
    const y = Math.fround(scale.y);
    const z = Math.fround(scale.z);
    return x >= minScale && y >= minScale && z >= minScale && x <= maxScale && y <= maxScale && z <= maxScale;
  }

  private static _getCookingVariant(convex: boolean, cookingFlags: MeshColliderCookingFlag): number {
    // Convex uses the fourth slot after the triangle preprocessing variants.
    if (convex) return 3;
    if (!(cookingFlags & MeshColliderCookingFlag.Cleaning)) return 2;
    return cookingFlags & MeshColliderCookingFlag.VertexWelding ? 1 : 0;
  }

  private _mesh: ModelMesh | null = null;
  private _convex = false;
  private _cookingFlags = MeshColliderCookingFlag.Cleaning | MeshColliderCookingFlag.VertexWelding;

  @ignoreClone
  private readonly _nativeScale = new Vector3();
  @ignoreClone
  private _nativeConvex = false;
  @ignoreClone
  private _cookDirty = false;
  @ignoreClone
  private _cookFailed = false;
  @ignoreClone
  private _triggerRejected = false;
  @ignoreClone
  private _cookedMesh?: CookedMeshEntry;
  @ignoreClone
  private _syncedRevision = -1;

  /**
   * The mesh used for collision detection, or null to remove the shape.
   * @remarks Cooking requires readable positions, and triangle meshes also need readable indices.
   * An already-cooked mesh with matching options is reused while another collider holds it, even after `uploadData(true)`.
   * Simulation and queries exclude a mesh if cooking fails.
   * Existing colliders retain their cooked snapshot when a mesh is edited; reassign `mesh` to refresh.
   * @throws When the mesh has been destroyed.
   */
  get mesh(): ModelMesh | null {
    return this._mesh;
  }

  set mesh(value: ModelMesh | null) {
    if (value?.destroyed) throw new Error("The mesh has been destroyed.");
    const attachmentChanged = !this._convex && (this._mesh === null) !== (value === null);
    if (this._mesh === value) {
      if (!value || this._syncedRevision === value._getGeometryVersion(!this._convex)) return;
    } else {
      this._setMesh(value);
    }
    // A rejected collider can stay detached without another geometry sync.
    if (!this._owner) this._destroyNative();
    this._markMeshDirty(attachmentChanged);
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
    this._markMeshDirty(!!this._mesh);
  }

  /**
   * Triangle mesh cooking flags. Ignored when convex is true.
   * @defaultValue `MeshColliderCookingFlag.Cleaning | MeshColliderCookingFlag.VertexWelding`
   */
  get cookingFlags(): MeshColliderCookingFlag {
    return this._cookingFlags;
  }

  set cookingFlags(value: MeshColliderCookingFlag) {
    if ((value & (MeshColliderCookingFlag.Cleaning | MeshColliderCookingFlag.VertexWelding)) !== value) {
      console.error(`Unsupported MeshCollider cookingFlags: ${value}`);
      return;
    }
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
  override _nativeShapeSupportsDynamicBody(): boolean {
    return this._nativeConvex;
  }

  /**
   * @internal
   */
  override _removeShape(): void {
    super._removeShape();
    if (!this._mesh || this._cookDirty) this._destroyNative();
  }

  /**
   * @internal
   */
  override _supportsDynamicBody(): boolean {
    return this._convex || !this._mesh;
  }

  protected override _setIsTrigger(value: boolean): void {
    if (this._isTrigger !== value) {
      this._isTrigger = value;
      const convexShape = this._nativeConvex ? this._nativeShape : null;
      convexShape?.setIsTrigger(value);
      if (!convexShape || !this._convex) this._markDirty(ColliderDirtyFlags.Geometry);
      this._owner?._onShapeChanged?.(this, ShapeModifyFlags.IsTrigger);
    }
  }

  protected override _syncGeometry(previous: IMeshPhysicsShape | null, scale: Vector3): IMeshPhysicsShape | null {
    if (!this._mesh) return null;
    if (!this._convex && this._isTrigger) {
      if (!this._triggerRejected) {
        this._triggerRejected = true;
        console.error("MeshCollider: isTrigger is only supported when convex is true.");
      }
      return null;
    }
    this._triggerRejected = false;
    if (!MeshCollider._isValidScale(scale) || this._cookFailed) return null;
    if (previous && !this._cookDirty) {
      if (!PhysicsUtils.differsF32(scale, this._nativeScale)) return previous;
      previous.setScale(scale);
      this._nativeScale.copyFrom(scale);
      return this._commitGeometry(previous);
    }
    const updated = this._cook(previous, this._mesh!, scale);
    if (!updated) {
      this._cookFailed = true;
      return null;
    }
    this._nativeConvex = this._convex;
    this._cookDirty = false;
    this._nativeScale.copyFrom(scale);
    return this._commitGeometry(updated);
  }

  protected override _destroyNative(): void {
    super._destroyNative();
    this._setCookedMesh(undefined);
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this._setMesh(null);
  }

  private _markMeshDirty(attachmentChanged = false): void {
    this._cookDirty = true;
    this._cookFailed = false;
    this._triggerRejected = false;
    this._markDirty(ColliderDirtyFlags.Geometry | (attachmentChanged ? ColliderDirtyFlags.Attachment : 0));
  }

  private _cook(shape: IMeshPhysicsShape | null, mesh: ModelMesh, scale: Vector3): IMeshPhysicsShape | null {
    if (mesh.destroyed) {
      console.error(
        `MeshCollider on "${this.entity.name}": the mesh was destroyed. Excluding the collider from simulation and queries.`
      );
      return null;
    }
    const convex = this._convex;
    const reusableShape = shape && this._nativeConvex === convex ? shape : null;
    const nativeMaterial = reusableShape ? null : this._getNativeMaterial();
    const revision = mesh._getGeometryVersion(!convex);
    this._syncedRevision = revision;

    const entry = this._acquireCookedMesh(mesh, revision, convex);
    if (!entry) return null;

    if (reusableShape) {
      if (entry === this._cookedMesh) {
        reusableShape.setScale(scale);
      } else {
        reusableShape.setMesh(entry.nativeMesh, scale);
      }
      this._setCookedMesh(entry);
      return reusableShape;
    }
    const nextShape = this.engine._nativePhysics!.createMeshShape(this._id, entry.nativeMesh, nativeMaterial!, scale);
    this._setCookedMesh(entry);
    return nextShape;
  }

  private _acquireCookedMesh(mesh: ModelMesh, revision: number, convex: boolean): CookedMeshEntry | null {
    const physics = this.engine._nativePhysics!;
    const flags = this._cookingFlags;
    const key = revision * 4 + MeshCollider._getCookingVariant(convex, flags);
    let meshCache = MeshCollider._cookedMeshes.get(physics);
    let variants = meshCache?.get(mesh);
    const existing = variants?.get(key);
    if (existing) {
      existing.refCount++;
      return existing;
    }

    if (!mesh.accessible) {
      console.error(
        `MeshCollider on "${this.entity.name}": mesh data is not accessible. Use mesh.uploadData(false) or enable keepMeshData at creation.`
      );
      return null;
    }
    const positions = mesh._readPhysicsPositions();
    if (positions === false) {
      console.error(`MeshCollider on "${this.entity.name}": vertex positions must be finite in Float32.`);
      return null;
    }
    if (!positions) {
      console.error(`MeshCollider on "${this.entity.name}": the mesh has no readable position data.`);
      return null;
    }
    const indices = convex ? null : mesh.getIndices();
    if (!convex && !indices) {
      console.error(`MeshCollider on "${this.entity.name}": a non-convex mesh requires indices.`);
      return null;
    }

    const nativeMesh = physics.createPhysicsMesh(positions, indices, convex, flags);
    if (!nativeMesh) return null;

    if (!meshCache) MeshCollider._cookedMeshes.set(physics, (meshCache = new WeakMap()));
    if (!variants) meshCache.set(mesh, (variants = new Map()));
    const entry: CookedMeshEntry = { physics, mesh, key, nativeMesh, refCount: 1 };
    variants.set(key, entry);
    return entry;
  }

  private _setCookedMesh(next?: CookedMeshEntry): void {
    const previous = this._cookedMesh;
    this._cookedMesh = next;
    if (!previous || --previous.refCount > 0) return;

    const meshCache = MeshCollider._cookedMeshes.get(previous.physics);
    const variants = meshCache?.get(previous.mesh);
    if (variants) {
      variants.delete(previous.key);
      if (variants.size === 0) meshCache!.delete(previous.mesh);
    }
    previous.nativeMesh.destroy();
  }

  private _setMesh(value: ModelMesh | null): void {
    this._mesh && this._addResourceReferCount(this._mesh, -1);
    value && this._addResourceReferCount(value, 1);
    this._mesh = value;
    this._syncedRevision = -1;
  }
}

interface CookedMeshEntry {
  readonly physics: IPhysics;
  readonly mesh: ModelMesh;
  readonly key: number;
  readonly nativeMesh: IPhysicsMesh;
  refCount: number;
}
