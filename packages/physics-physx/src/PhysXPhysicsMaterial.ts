import { IPhysicsMaterial, IPhysicsMaterialProperties, PhysicsMaterialCombineMode } from "@galacean/engine-design";
import { PhysXPhysics } from "./PhysXPhysics";

/**
 * Physics material describes how to handle colliding objects (friction, bounciness).
 */
export class PhysXPhysicsMaterial implements IPhysicsMaterial {
  /** @internal */
  _pxMaterial: any;

  constructor(physXPhysics: PhysXPhysics, properties: IPhysicsMaterialProperties) {
    const { staticFriction, dynamicFriction, bounciness, frictionCombine, bounceCombine } = properties;
    const pxMaterial = physXPhysics._pxPhysics.createMaterial(staticFriction, dynamicFriction, bounciness);
    pxMaterial.setFrictionCombineMode(frictionCombine);
    pxMaterial.setRestitutionCombineMode(bounceCombine);
    this._pxMaterial = pxMaterial;
  }

  setBounciness(value: number) {
    this._pxMaterial.setRestitution(value);
  }

  setDynamicFriction(value: number) {
    this._pxMaterial.setDynamicFriction(value);
  }

  setStaticFriction(value: number) {
    this._pxMaterial.setStaticFriction(value);
  }

  setBounceCombine(value: PhysicsMaterialCombineMode) {
    this._pxMaterial.setRestitutionCombineMode(value);
  }

  setFrictionCombine(value: PhysicsMaterialCombineMode) {
    this._pxMaterial.setFrictionCombineMode(value);
  }

  destroy(): void {
    this._pxMaterial.release();
  }
}
