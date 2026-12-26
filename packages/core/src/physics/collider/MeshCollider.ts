import { IMeshPhysicsShape, IPhysics, IPhysicsMesh, MeshColliderCookingFlag } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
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
 * range, the collider is excluded until the scale returns to range. Negative scale mirrors the mesh geometry.
 */
export class MeshCollider extends Collider {
  private static readonly _cookedMeshes = new WeakMap<IPhysics, WeakMap<ModelMesh, Map<number, CookedMeshEntry>>>();
  private static readonly _halfTurnX = new Quaternion(1, 0, 0, 0);
  private static readonly _halfTurnY = new Quaternion(0, 1, 0, 0);
  private static readonly _halfTurnZ = new Quaternion(0, 0, 1, 0);

  private static _isValidScale(scale: Vector3): boolean {
    const minScale = Math.fround(1e-6);
    const maxScale = 1e6;
    const x = Math.fround(scale.x);
    const y = Math.fround(scale.y);
    const z = Math.fround(scale.z);
    return x >= minScale && y >= minScale && z >= minScale && x <= maxScale && y <= maxScale && z <= maxScale;
  }

  private static _getOrientation(scale: Vector3, convex: boolean): MeshOrientation {
    return convex && scale.x * scale.y * scale.z < 0 ? "mirrored" : "original";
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
  private readonly _syncedScale = new Vector3();
  @ignoreClone
  private _nativeConvex = false;
  @ignoreClone
  private _cookDirty = false;
  @ignoreClone
  private _failedOrientation: MeshOrientation | null = null;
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
   * An odd number of negative scale axes requires a separate convex hull. Keep positions readable until each
   * required hull has been cooked. Failed cooks exclude the collider from simulation and queries.
   * Existing colliders retain their snapshot when the mesh changes. Reassign `mesh` to refresh it.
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

  protected override _getLocalRotation(): Quaternion | null {
    if (!this._nativeConvex) return null;
    // A half turn flips two axes. After baking any odd reflection into X, only Y and Z determine the turn.
    const { y, z } = this._syncedScale;
    if (y < 0) return z < 0 ? MeshCollider._halfTurnX : MeshCollider._halfTurnZ;
    return z < 0 ? MeshCollider._halfTurnY : null;
  }

  protected override _syncGeometry(
    previous: IMeshPhysicsShape | null,
    absoluteScale: Vector3
  ): IMeshPhysicsShape | null {
    if (!this._mesh) return null;
    if (!this._convex && this._isTrigger) {
      if (!this._triggerRejected) {
        this._triggerRejected = true;
        console.error("MeshCollider: isTrigger is only supported when convex is true.");
      }
      return null;
    }
    this._triggerRejected = false;
    if (!MeshCollider._isValidScale(absoluteScale)) return null;

    const worldScale = this.entity.transform.lossyWorldScale;
    const convex = this._convex;
    // Triangle meshes accept signed scales. Convex hulls need positive scales and at most one mirrored cook.
    const scale = convex ? absoluteScale : worldScale;
    const orientation = MeshCollider._getOrientation(worldScale, convex);
    if (this._failedOrientation === orientation) return null;

    let shape = previous;
    if (!shape || this._cookDirty || orientation !== MeshCollider._getOrientation(this._syncedScale, convex)) {
      shape = this._bindMesh(shape, this._mesh, scale, orientation);
      if (!shape) {
        this._failedOrientation = orientation;
        return null;
      }
      this._nativeConvex = convex;
      this._cookDirty = false;
      this._failedOrientation = null;
    } else {
      if (!PhysicsUtils.differsF32(worldScale, this._syncedScale)) return shape;
      shape.setScale(scale);
    }
    this._syncedScale.copyFrom(worldScale);
    return this._commitGeometry(shape);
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
    this._failedOrientation = null;
    this._triggerRejected = false;
    this._markDirty(ColliderDirtyFlags.Geometry | (attachmentChanged ? ColliderDirtyFlags.Attachment : 0));
  }

  private _bindMesh(
    shape: IMeshPhysicsShape | null,
    mesh: ModelMesh,
    scale: Vector3,
    orientation: MeshOrientation
  ): IMeshPhysicsShape | null {
    const entry = this._getCookedMesh(mesh, orientation);
    if (!entry) return null;

    const nativeMesh = entry[orientation]!;
    if (shape && this._nativeConvex === this._convex) {
      shape.setMesh(nativeMesh, scale);
    } else {
      shape = this.engine._nativePhysics!.createMeshShape(this._id, nativeMesh, this._getNativeMaterial(), scale);
    }
    this._setCookedMesh(entry);
    return shape;
  }

  private _getCookedMesh(mesh: ModelMesh, orientation: MeshOrientation): CookedMeshEntry | null {
    // Flipping a live shape can reuse either hull without touching the source mesh.
    const snapshot = this._cookDirty ? undefined : this._cookedMesh;
    if (snapshot?.[orientation]) return snapshot;
    if (mesh.destroyed) {
      console.error(
        `MeshCollider on "${this.entity.name}": the mesh was destroyed. Excluding the collider from simulation and queries.`
      );
      return null;
    }
    const revision = mesh._getGeometryVersion(!this._convex);
    if (snapshot && revision !== this._syncedRevision) {
      console.error(
        `MeshCollider on "${this.entity.name}": the mesh changed before the requested hull could be cooked. Reassign collider.mesh to use the edited mesh.`
      );
      return null;
    }
    this._syncedRevision = revision;

    const physics = this.engine._nativePhysics!;
    const key = revision * 4 + MeshCollider._getCookingVariant(this._convex, this._cookingFlags);
    let meshCache = MeshCollider._cookedMeshes.get(physics);
    let variants = meshCache?.get(mesh);
    let entry = variants?.get(key);
    if (entry?.[orientation]) return entry;

    const nativeMesh = this._cookMesh(mesh, orientation);
    if (!nativeMesh) return null;
    if (!entry) {
      if (!meshCache) MeshCollider._cookedMeshes.set(physics, (meshCache = new WeakMap()));
      if (!variants) meshCache.set(mesh, (variants = new Map()));
      entry = { physics, mesh, key, refCount: 0 };
      variants.set(key, entry);
    }
    entry[orientation] = nativeMesh;
    return entry;
  }

  private _cookMesh(mesh: ModelMesh, orientation: MeshOrientation): IPhysicsMesh | null {
    if (!mesh.accessible) {
      console.error(
        `MeshCollider on "${this.entity.name}": mesh data is not accessible. Use mesh.uploadData(false) or enable keepMeshData at creation.`
      );
      return null;
    }
    let positions = mesh._readPhysicsPositions();
    if (positions === false) {
      console.error(`MeshCollider on "${this.entity.name}": vertex positions must be finite in Float32.`);
      return null;
    }
    if (!positions) {
      console.error(`MeshCollider on "${this.entity.name}": the mesh has no readable position data.`);
      return null;
    }
    // Packed positions can alias the render buffer. Only copy when cooking the reflected hull.
    if (orientation === "mirrored") {
      positions = positions.slice();
      for (let i = 0; i < positions.length; i += 3) positions[i] = -positions[i];
    }
    const convex = this._convex;
    const indices = convex ? null : mesh.getIndices();
    if (!convex && !indices) {
      console.error(`MeshCollider on "${this.entity.name}": a non-convex mesh requires indices.`);
      return null;
    }

    return this.engine._nativePhysics!.createPhysicsMesh(positions, indices, convex, this._cookingFlags);
  }

  private _setCookedMesh(next?: CookedMeshEntry): void {
    const previous = this._cookedMesh;
    if (previous === next) return;
    if (next) next.refCount++;
    this._cookedMesh = next;
    if (!previous || --previous.refCount > 0) return;

    const meshCache = MeshCollider._cookedMeshes.get(previous.physics);
    const variants = meshCache?.get(previous.mesh);
    if (variants) {
      variants.delete(previous.key);
      if (variants.size === 0) meshCache!.delete(previous.mesh);
    }
    previous.original?.destroy();
    previous.mirrored?.destroy();
  }

  private _setMesh(value: ModelMesh | null): void {
    this._mesh && this._addResourceReferCount(this._mesh, -1);
    value && this._addResourceReferCount(value, 1);
    this._mesh = value;
    this._syncedRevision = -1;
  }
}

type MeshOrientation = "original" | "mirrored";

interface CookedMeshEntry {
  readonly physics: IPhysics;
  readonly mesh: ModelMesh;
  readonly key: number;
  original?: IPhysicsMesh;
  mirrored?: IPhysicsMesh;
  refCount: number;
}
