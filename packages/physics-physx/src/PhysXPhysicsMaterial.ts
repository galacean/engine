import type { PhysXApi, PxMaterialHandle } from "./PhysXApi";
import { IPhysicsMaterial, IPhysicsMaterialProperties, PhysicsMaterialCombineMode } from "@galacean/engine-design";
import { PhysXPhysics } from "./PhysXPhysics";

/**
 * Physics material describes how to handle colliding objects (friction, bounciness).
 */
export class PhysXPhysicsMaterial implements IPhysicsMaterial {
  /** @internal */
  readonly _pxMaterial: PxMaterialHandle;
  private readonly _physX: PhysXApi;

  constructor(physics: PhysXPhysics, properties: IPhysicsMaterialProperties) {
    const { staticFriction, dynamicFriction, bounciness, frictionCombine, bounceCombine } = properties;
    this._physX = physics._physX;
    const handle = this._physX._pxCreateMaterial(
      staticFriction,
      dynamicFriction,
      bounciness,
      frictionCombine,
      bounceCombine
    );
    if (!handle) throw new Error("Failed to create PhysX material.");
    this._pxMaterial = handle;
  }

  setBounciness(value: number) {
    this._physX._pxMaterialSetRestitution(this._pxMaterial, value);
  }

  setDynamicFriction(value: number) {
    this._physX._pxMaterialSetDynamicFriction(this._pxMaterial, value);
  }

  setStaticFriction(value: number) {
    this._physX._pxMaterialSetStaticFriction(this._pxMaterial, value);
  }

  setBounceCombine(value: PhysicsMaterialCombineMode) {
    this._physX._pxMaterialSetRestitutionCombineMode(this._pxMaterial, value);
  }

  setFrictionCombine(value: PhysicsMaterialCombineMode) {
    this._physX._pxMaterialSetFrictionCombineMode(this._pxMaterial, value);
  }

  destroy(): void {
    this._physX._pxMaterialRelease(this._pxMaterial);
  }
}
