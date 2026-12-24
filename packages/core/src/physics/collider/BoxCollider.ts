import { IBoxPhysicsShape } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { Entity } from "../../Entity";
import { ignoreClone } from "../../clone/CloneDecorators";
import { ColliderDirtyFlags } from "../enums/ColliderDirtyFlags";
import { PhysicsUtils } from "../PhysicsUtils";
import { Collider } from "./Collider";

/**
 * A box-shaped collider.
 */
export class BoxCollider extends Collider {
  private static readonly _tempHalfExtents = new Vector3();

  @ignoreClone
  private readonly _nativeHalfExtents = new Vector3();
  private _size = new Vector3(1, 1, 1);

  /**
   * The box size in local units. Use positive, finite components.
   * @defaultValue `(1, 1, 1)`
   * @remarks Mutating the returned vector changes the size. The collider is excluded from simulation and queries
   * until all scaled half-extents round to positive, normal, finite Float32 values.
   */
  get size(): Vector3 {
    return this._size;
  }

  set size(value: Vector3) {
    value !== this._size && this._size.copyFrom(value);
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._size._onValueChanged = this._markDirty.bind(this, ColliderDirtyFlags.Geometry);
  }

  protected override _syncGeometry(shape: IBoxPhysicsShape | null, scale: Vector3): IBoxPhysicsShape | null {
    const size = this._size;
    const extents = BoxCollider._tempHalfExtents.set(
      size.x * scale.x * 0.5,
      size.y * scale.y * 0.5,
      size.z * scale.z * 0.5
    );
    if (shape && !PhysicsUtils.differsF32(extents, this._nativeHalfExtents)) return shape;
    if (!PhysicsUtils.isValidVec3(extents, PhysicsUtils.isValidPositiveFloat32)) return null;
    if (shape) shape.setHalfExtents(extents);
    else shape = this.engine._nativePhysics!.createBoxShape(this._id, extents, this._getNativeMaterial());
    this._nativeHalfExtents.copyFrom(extents);
    return this._commitGeometry(shape);
  }

  protected override _onDestroy(): void {
    this._size._onValueChanged = null;
    super._onDestroy();
  }
}
