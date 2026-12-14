import { DataObject } from "../../base/DataObject";
import { IJoint } from "@galacean/engine-design";
import { Matrix, Quaternion, Vector3 } from "@galacean/engine-math";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import { Entity } from "../../Entity";
import { TransformModifyFlags } from "../../Transform";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Collider } from "../Collider";
import { DynamicCollider } from "../DynamicCollider";

/**
 * Base class for physics joints that constrain this entity's {@link DynamicCollider} to another collider or world space.
 * @decorator `@dependentComponents(DynamicCollider, DependentMode.AutoAdd)`
 */
@dependentComponents(DynamicCollider, DependentMode.AutoAdd)
export abstract class Joint extends Component {
  private static _tempVector3 = new Vector3();
  private static _tempQuat = new Quaternion();
  private static _tempMatrix = new Matrix();

  protected _colliderInfo = new JointColliderInfo();
  protected _connectedColliderInfo = new JointColliderInfo();
  @ignoreClone
  protected _nativeJoint: IJoint | null;
  private _force = Infinity;
  private _torque = Infinity;
  private _automaticConnectedAnchor = true;

  /**
   * The collider connected to this joint, or `null` to connect to world space.
   * @defaultValue `null`
   */
  get connectedCollider(): Collider | null {
    return this._connectedColliderInfo.collider;
  }

  set connectedCollider(value: Collider) {
    const preCollider = this._connectedColliderInfo.collider;
    if (preCollider !== value) {
      preCollider?.entity._updateFlagManager.removeListener(this._onConnectedTransformChanged);
      value?.entity._updateFlagManager.addListener(this._onConnectedTransformChanged);
      this._connectedColliderInfo.collider = value;
      this._nativeJoint?.setConnectedCollider(value?._nativeCollider);
      this._updateRotation();
      if (this._automaticConnectedAnchor) {
        this._calculateConnectedAnchor();
      } else {
        this._updateActualAnchor(AnchorOwner.Connected);
      }
    }
  }

  /**
   * The anchor position in the local space of this joint's entity.
   * @defaultValue `new Vector3(0, 0, 0)`
   */
  get anchor(): Vector3 {
    return this._colliderInfo.anchor;
  }

  set anchor(value: Vector3) {
    const anchor = this._colliderInfo.anchor;
    if (value !== anchor) {
      anchor.copyFrom(value);
      this._updateActualAnchor(AnchorOwner.Self);
      this._automaticConnectedAnchor && this._calculateConnectedAnchor();
    }
  }

  /**
   * The connected anchor position in the local space of {@link connectedCollider}, or in world space when {@link connectedCollider} is `null`.
   * @remarks Automatically updated while {@link automaticConnectedAnchor} is `true`; set {@link automaticConnectedAnchor} to `false` before editing manually.
   */
  get connectedAnchor(): Vector3 {
    return this._connectedColliderInfo.anchor;
  }

  set connectedAnchor(value: Vector3) {
    const connectedAnchor = this._connectedColliderInfo.anchor;
    if (value !== connectedAnchor) {
      connectedAnchor.copyFrom(value);
    }
  }

  /**
   * Whether to automatically compute {@link connectedAnchor} to match the world position of {@link anchor}.
   * @defaultValue `true`
   */
  get automaticConnectedAnchor(): boolean {
    return this._automaticConnectedAnchor;
  }

  set automaticConnectedAnchor(value: boolean) {
    this._automaticConnectedAnchor = value;
    value && this._calculateConnectedAnchor();
  }

  /**
   * The mass scale applied to {@link connectedCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get connectedMassScale(): number {
    return this._connectedColliderInfo.massScale;
  }

  set connectedMassScale(value: number) {
    if (value !== this._connectedColliderInfo.massScale) {
      this._connectedColliderInfo.massScale = value;
      this._nativeJoint?.setConnectedMassScale(value);
    }
  }

  /**
   * The mass scale applied to this joint's {@link DynamicCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get massScale(): number {
    return this._colliderInfo.massScale;
  }

  set massScale(value: number) {
    if (value !== this._colliderInfo.massScale) {
      this._colliderInfo.massScale = value;
      this._nativeJoint?.setMassScale(value);
    }
  }

  /**
   * The inertia scale applied to {@link connectedCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get connectedInertiaScale(): number {
    return this._connectedColliderInfo.inertiaScale;
  }

  set connectedInertiaScale(value: number) {
    if (value !== this._connectedColliderInfo.inertiaScale) {
      this._connectedColliderInfo.inertiaScale = value;
      this._nativeJoint?.setConnectedInertiaScale(value);
    }
  }

  /**
   * The inertia scale applied to this joint's {@link DynamicCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get inertiaScale(): number {
    return this._colliderInfo.inertiaScale;
  }

  set inertiaScale(value: number) {
    if (value !== this._colliderInfo.inertiaScale) {
      this._colliderInfo.inertiaScale = value;
      this._nativeJoint?.setInertiaScale(value);
    }
  }

  /**
   * The maximum force the joint can apply before breaking.
   * @defaultValue `Infinity`
   */
  get breakForce(): number {
    return this._force;
  }

  set breakForce(value: number) {
    if (value !== this._force) {
      this._force = value;
      this._nativeJoint?.setBreakForce(value);
    }
  }

  /**
   * The maximum torque the joint can apply before breaking.
   * @defaultValue `Infinity`
   */
  get breakTorque(): number {
    return this._torque;
  }

  set breakTorque(value: number) {
    if (value !== this._torque) {
      this._torque = value;
      this._nativeJoint?.setBreakTorque(value);
    }
  }

  constructor(entity: Entity) {
    super(entity);
    //@ts-ignore
    this._colliderInfo.anchor._onValueChanged = this._updateActualAnchor.bind(this, AnchorOwner.Self);
    this._handleConnectedAnchorChanged = this._handleConnectedAnchorChanged.bind(this);
    //@ts-ignore
    this._connectedColliderInfo.anchor._onValueChanged = this._handleConnectedAnchorChanged.bind(this);

    this._onSelfTransformChanged = this._onSelfTransformChanged.bind(this);
    this._onConnectedTransformChanged = this._onConnectedTransformChanged.bind(this);
    // @ts-ignore
    entity._updateFlagManager.addListener(this._onSelfTransformChanged);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    // Resolve the dependent DynamicCollider explicitly; base Collider lookup may hit StaticCollider or CharacterController
    const dynamicCollider = this.entity.getComponent(DynamicCollider)!;
    this._colliderInfo.collider = dynamicCollider;
    this._createJoint(dynamicCollider);
    this._syncNative();
    this._updateRotation();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._nativeJoint!.destroy();
    this._nativeJoint = null;
  }

  protected abstract _createJoint(collider: DynamicCollider): void;

  protected _syncNative(): void {
    if (this._nativeJoint) {
      this._nativeJoint.setConnectedCollider(this._connectedColliderInfo.collider?._nativeCollider || null);
      this._updateActualAnchor(AnchorOwner.Self);
      if (this._automaticConnectedAnchor) {
        this._calculateConnectedAnchor();
      } else {
        this._updateActualAnchor(AnchorOwner.Connected);
      }
      this._nativeJoint.setConnectedMassScale(this._connectedColliderInfo.massScale);
      this._nativeJoint.setConnectedInertiaScale(this._connectedColliderInfo.inertiaScale);
      this._nativeJoint.setMassScale(this._colliderInfo.massScale);
      this._nativeJoint.setInertiaScale(this._colliderInfo.inertiaScale);
      this._nativeJoint.setBreakForce(this._force);
      this._nativeJoint.setBreakTorque(this._torque);
    }
  }

  private _calculateConnectedAnchor(): void {
    const colliderInfo = this._colliderInfo;
    const connectedColliderInfo = this._connectedColliderInfo;
    const connectedAnchor = connectedColliderInfo.anchor;
    const connectedActualAnchor = connectedColliderInfo.actualAnchor;
    const connectedCollider = connectedColliderInfo.collider;

    // @ts-ignore
    connectedAnchor._onValueChanged = null;
    if (connectedCollider) {
      const tempVector3 = Joint._tempVector3;
      const tempMatrix = Joint._tempMatrix;
      Vector3.transformCoordinate(colliderInfo.anchor, this.entity.transform.worldMatrix, tempVector3);
      Matrix.invert(connectedCollider.entity.transform.worldMatrix, tempMatrix);
      Vector3.transformCoordinate(tempVector3, tempMatrix, connectedAnchor);
    } else {
      Vector3.transformCoordinate(colliderInfo.anchor, this.entity.transform.worldMatrix, connectedActualAnchor);
      connectedAnchor.copyFrom(connectedActualAnchor);
    }
    // @ts-ignore
    connectedAnchor._onValueChanged = this._handleConnectedAnchorChanged;
    this._updateActualAnchor(AnchorOwner.Connected);
  }

  @ignoreClone
  private _handleConnectedAnchorChanged(): void {
    if (this._automaticConnectedAnchor) {
      console.warn("Cannot set connectedAnchor when automaticConnectedAnchor is true.");
    } else {
      this._updateActualAnchor(AnchorOwner.Connected);
    }
  }

  @ignoreClone
  private _onSelfTransformChanged(type: TransformModifyFlags): void {
    if (type & TransformModifyFlags.WorldScale) {
      this._updateActualAnchor(AnchorOwner.Self);
    }
  }

  @ignoreClone
  private _onConnectedTransformChanged(type: TransformModifyFlags): void {
    if (type & TransformModifyFlags.WorldScale) {
      this._updateActualAnchor(AnchorOwner.Connected);
    }
  }

  private _updateRotation(): void {
    const quat = Joint._tempQuat;
    const connectedColliderInfo = this._connectedColliderInfo;
    const connectedCollider = connectedColliderInfo.collider;
    if (connectedCollider) {
      Quaternion.invert(connectedCollider.entity.transform.worldRotationQuaternion, quat);
    }
    Quaternion.multiply(quat, this.entity.transform.worldRotationQuaternion, quat);
    this._nativeJoint?.setRotation(quat);
  }

  private _updateActualAnchor(flag: AnchorOwner): void {
    if (flag & AnchorOwner.Self) {
      const worldScale = this.entity.transform.lossyWorldScale;
      const selfColliderInfo = this._colliderInfo;
      Vector3.multiply(selfColliderInfo.anchor, worldScale, selfColliderInfo.actualAnchor);
      this._nativeJoint?.setAnchor(selfColliderInfo.actualAnchor);
    }
    if (flag & AnchorOwner.Connected) {
      const connectedColliderInfo = this._connectedColliderInfo;
      const connectedCollider = connectedColliderInfo.collider;
      if (connectedCollider) {
        const worldScale = connectedCollider.entity.transform.lossyWorldScale;
        Vector3.multiply(connectedColliderInfo.anchor, worldScale, connectedColliderInfo.actualAnchor);
      } else {
        connectedColliderInfo.actualAnchor.copyFrom(connectedColliderInfo.anchor);
      }
      this._nativeJoint?.setConnectedAnchor(connectedColliderInfo.actualAnchor);
    }
  }
}

/**
 * @internal
 */
enum AnchorOwner {
  Self = 0x1,
  Connected = 0x2,
  Both = 0x3
}

/**
 * @internal
 */
class JointColliderInfo extends DataObject {
  collider: Collider | null = null;
  anchor = new Vector3();
  actualAnchor = new Vector3();
  massScale: number = 1;
  inertiaScale: number = 1;
}
