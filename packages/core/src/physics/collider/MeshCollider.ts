import {
  IMeshPhysicsShape,
  IPhysics,
  IPhysicsMesh,
  MeshColliderCookingFlag,
  PhysicsMeshType
} from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { ModelMesh } from "../../mesh/ModelMesh";
import { ColliderDirtyFlags } from "../enums/ColliderDirtyFlags";
import { ShapeModifyFlags } from "../interface/IShapeOwner";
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

  private static _isValidScale(x: number, y: number, z: number): boolean {
    const minScale = Math.fround(1e-6);
    const maxScale = 1e6;
    x = Math.abs(x);
    y = Math.abs(y);
    z = Math.abs(z);
    return x >= minScale && y >= minScale && z >= minScale && x <= maxScale && y <= maxScale && z <= maxScale;
  }

  private static _getMeshType(scale: Vector3, convex: boolean): PhysicsMeshType {
    if (!convex) return "triangle";
    return scale.x * scale.y * scale.z < 0 ? "mirroredConvex" : "convex";
  }

  private _mesh: ModelMesh | null = null;
  private _convex = false;
  private _cookingFlags = MeshColliderCookingFlag.Cleaning | MeshColliderCookingFlag.VertexWelding;

  @ignoreClone
  private readonly _syncedScale = new Vector3();
  @ignoreClone
  private _nativeType: PhysicsMeshType = "triangle";
  @ignoreClone
  private _cookDirty = false;
  @ignoreClone
  private _failedType: PhysicsMeshType | "bothHulls" | null = null;
  @ignoreClone
  private _triggerRejected = false;
  @ignoreClone
  private _cookedMesh: CookedMeshEntry | null;
  @ignoreClone
  private _syncedKey = -1;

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
      if (!value || this._syncedKey === this._getCookingKey(value)) return;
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
    return this._nativeType !== "triangle";
  }

  /**
   * @internal
   */
  override _removeShape(): void {
    super._removeShape();
    if (this._cookDirty) this._destroyNative();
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
      const convexShape = this._nativeType === "triangle" ? null : this._nativeShape;
      convexShape?.setIsTrigger(value);
      if (!convexShape || !this._convex) this._markDirty(ColliderDirtyFlags.Geometry);
      this._owner?._onShapeChanged?.(this, ShapeModifyFlags.IsTrigger);
    }
  }

  protected override _getLocalRotation(): Quaternion | null {
    if (this._nativeType === "triangle") return null;
    // A half turn flips two axes. After baking any odd reflection into X, only Y and Z determine the turn.
    const { y, z } = this._syncedScale;
    if (y < 0) return z < 0 ? MeshCollider._halfTurnX : MeshCollider._halfTurnZ;
    return z < 0 ? MeshCollider._halfTurnY : null;
  }

  protected override _syncGeometry(
    previous: IMeshPhysicsShape | null,
    absoluteScale: Vector3
  ): IMeshPhysicsShape | null {
    const mesh = this._mesh;
    if (!mesh) return null;
    const convex = this._convex;
    if (!convex && this._isTrigger) {
      if (!this._triggerRejected) {
        this._triggerRejected = true;
        console.error("MeshCollider: isTrigger is only supported when convex is true.");
      }
      return null;
    }
    this._triggerRejected = false;

    const worldScale = this.entity.transform.lossyWorldScale;
    const x = Math.fround(worldScale.x);
    const y = Math.fround(worldScale.y);
    const z = Math.fround(worldScale.z);
    if (!MeshCollider._isValidScale(x, y, z)) return null;

    const type = MeshCollider._getMeshType(worldScale, convex);
    const scale = convex ? absoluteScale : worldScale;
    const last = this._syncedScale;
    if (!previous || this._cookDirty || type !== this._nativeType) {
      const shape = this._bindMesh(previous, mesh, type, scale);
      if (!shape) return null;
      last.set(x, y, z);
      return this._commitGeometry(shape);
    }

    // A two-axis flip changes the hull's local pose but not its dimensions.
    const sameSize = convex
      ? Math.abs(x) === Math.abs(last.x) && Math.abs(y) === Math.abs(last.y) && Math.abs(z) === Math.abs(last.z)
      : x === last.x && y === last.y && z === last.z;
    last.set(x, y, z);
    if (sameSize) return previous;
    previous.setScale(scale);
    return this._commitGeometry(previous);
  }

  protected override _destroyNative(): void {
    super._destroyNative();
    this._setCookedMesh(null);
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this._setMesh(null);
  }

  private _markMeshDirty(attachmentChanged = false): void {
    // Pending edits can cancel out before the next sync or detach.
    const entry = this._cookedMesh;
    const mesh = this._mesh;
    this._cookDirty = !entry || mesh !== entry.mesh || entry.key !== this._getCookingKey(mesh);
    // An explicit edit lets a failed allocation retry, even if the final options match.
    this._failedType = null;
    this._triggerRejected = false;
    this._markDirty(ColliderDirtyFlags.Geometry | (attachmentChanged ? ColliderDirtyFlags.Attachment : 0));
  }

  private _bindMesh(
    shape: IMeshPhysicsShape | null,
    mesh: ModelMesh,
    type: PhysicsMeshType,
    scale: Vector3
  ): IMeshPhysicsShape | null {
    if (this._failedType === type) return null;
    if (this._failedType === "bothHulls") {
      if (mesh.destroyed || this._getCookingKey(mesh) === this._syncedKey) return null;
    }

    const wasConvex = this._nativeType !== "triangle";
    if (wasConvex !== this._convex) shape = null;
    // Resolve the material before cooking so a failed allocation cannot strand a native mesh.
    const material = shape ? null : this._getNativeMaterial();
    const entry = this._getCookedMesh(mesh, type);
    if (!entry) {
      this._failedType = this._failedType ? "bothHulls" : type;
      return null;
    }

    const nativeMesh = entry[type]!;
    if (shape) {
      shape.setMesh(nativeMesh, scale);
    } else {
      shape = this.engine._nativePhysics!.createMeshShape(this._id, nativeMesh, material!, scale);
    }
    this._setCookedMesh(entry);
    this._nativeType = type;
    this._cookDirty = false;
    return shape;
  }

  private _getCookingKey(mesh: ModelMesh): number {
    // Each revision has three triangle variants and one slot shared by both hulls.
    const base = mesh._getGeometryVersion(!this._convex) * 4;
    if (this._convex) return base + 3;
    if (!(this._cookingFlags & MeshColliderCookingFlag.Cleaning)) return base + 2;
    return this._cookingFlags & MeshColliderCookingFlag.VertexWelding ? base + 1 : base;
  }

  private _getCookedMesh(mesh: ModelMesh, type: PhysicsMeshType): CookedMeshEntry | null {
    // Flipping a live shape can reuse either hull without touching the source mesh.
    const snapshot = this._cookDirty ? undefined : this._cookedMesh;
    if (snapshot?.[type]) return snapshot;
    if (mesh.destroyed) {
      console.error(
        `MeshCollider on "${this.entity.name}": the mesh was destroyed. Excluding the collider from simulation and queries.`
      );
      return null;
    }
    const key = this._getCookingKey(mesh);
    if (key !== this._syncedKey) {
      if (snapshot) {
        console.error(
          `MeshCollider on "${this.entity.name}": the mesh changed before the requested hull could be cooked. Reassign collider.mesh to use the edited mesh.`
        );
        return null;
      }
      this._failedType = null;
      this._syncedKey = key;
    }

    const physics = this.engine._nativePhysics!;
    let meshCache = MeshCollider._cookedMeshes.get(physics);
    let variants = meshCache?.get(mesh);
    let entry = variants?.get(key);
    if (entry?.[type]) return entry;

    const nativeMesh = this._cookMesh(mesh, type);
    if (!nativeMesh) return null;
    if (!entry) {
      if (!meshCache) MeshCollider._cookedMeshes.set(physics, (meshCache = new WeakMap()));
      if (!variants) meshCache.set(mesh, (variants = new Map()));
      entry = { physics, mesh, key, refCount: 0 };
      variants.set(key, entry);
    }
    entry[type] = nativeMesh;
    return entry;
  }

  private _cookMesh(mesh: ModelMesh, type: PhysicsMeshType): IPhysicsMesh | null {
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
    const triangle = type === "triangle";
    const indices = triangle ? mesh.getIndices() : null;
    if (triangle && !indices) {
      console.error(`MeshCollider on "${this.entity.name}": a non-convex mesh requires indices.`);
      return null;
    }

    return this.engine._nativePhysics!.createPhysicsMesh(positions, indices, type, this._cookingFlags);
  }

  private _setCookedMesh(next: CookedMeshEntry | null): void {
    const previous = this._cookedMesh;
    if (previous === next) return;
    if (next) next.refCount++;
    this._cookedMesh = next;
    if (!previous || --previous.refCount > 0) return;

    const meshCache = MeshCollider._cookedMeshes.get(previous.physics)!;
    const variants = meshCache.get(previous.mesh)!;
    variants.delete(previous.key);
    if (variants.size === 0) meshCache.delete(previous.mesh);
    previous.triangle?.destroy();
    previous.convex?.destroy();
    previous.mirroredConvex?.destroy();
  }

  private _setMesh(value: ModelMesh | null): void {
    if (this._mesh) this._addResourceReferCount(this._mesh, -1);
    if (value) this._addResourceReferCount(value, 1);
    this._mesh = value;
  }
}

interface CookedMeshEntry {
  readonly physics: IPhysics;
  readonly mesh: ModelMesh;
  readonly key: number;
  triangle?: IPhysicsMesh;
  convex?: IPhysicsMesh;
  mirroredConvex?: IPhysicsMesh;
  refCount: number;
}
