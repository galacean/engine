import { IPhysicsMaterial, IPhysicsMaterialProperties, PhysicsMaterialCombineMode } from "@galacean/engine-design";
import { MathUtil } from "@galacean/engine-math";
import { ReferResource } from "../asset/ReferResource";
import { Engine } from "../Engine";

/**
 * Surface friction, bounciness, and combine modes for colliders.
 */
export class PhysicsMaterial extends ReferResource {
  /** @internal */
  static readonly _defaultProperties: IPhysicsMaterialProperties = {
    staticFriction: 0.6,
    dynamicFriction: 0.6,
    bounciness: 0,
    frictionCombine: PhysicsMaterialCombineMode.Average,
    bounceCombine: PhysicsMaterialCombineMode.Average
  };

  private static _clampNonNegativeFloat32(value: number, property: string): number {
    if (!Number.isFinite(Math.fround(value))) {
      throw new Error(`PhysicsMaterial ${property} must be a finite Float32.`);
    }
    return Math.max(0, value);
  }

  /** @internal */
  _nativeMaterial: IPhysicsMaterial;

  private _bounciness = PhysicsMaterial._defaultProperties.bounciness;
  private _dynamicFriction = PhysicsMaterial._defaultProperties.dynamicFriction;
  private _staticFriction = PhysicsMaterial._defaultProperties.staticFriction;
  private _bounceCombine: PhysicsMaterialCombineMode = PhysicsMaterial._defaultProperties.bounceCombine;
  private _frictionCombine: PhysicsMaterialCombineMode = PhysicsMaterial._defaultProperties.frictionCombine;

  /**
   * The coefficient of bounciness, clamped to the range 0 to 1.
   * @throws When the value is not finite.
   */
  get bounciness(): number {
    return this._bounciness;
  }

  set bounciness(value: number) {
    if (!Number.isFinite(value)) {
      throw new Error("PhysicsMaterial bounciness must be finite.");
    }
    value = MathUtil.clamp(value, 0, 1);
    if (this._bounciness !== value) {
      this._bounciness = value;
      this._nativeMaterial.setBounciness(value);
    }
  }

  /**
   * The coefficient of dynamic friction. Finite negative values are clamped to 0.
   * @throws When the value is not finite within Float32 range.
   */
  get dynamicFriction(): number {
    return this._dynamicFriction;
  }

  set dynamicFriction(value: number) {
    value = PhysicsMaterial._clampNonNegativeFloat32(value, "dynamicFriction");
    if (this._dynamicFriction !== value) {
      this._dynamicFriction = value;
      this._nativeMaterial.setDynamicFriction(value);
    }
  }

  /**
   * The coefficient of static friction. Finite negative values are clamped to 0.
   * @throws When the value is not finite within Float32 range.
   */
  get staticFriction(): number {
    return this._staticFriction;
  }

  set staticFriction(value: number) {
    value = PhysicsMaterial._clampNonNegativeFloat32(value, "staticFriction");
    if (this._staticFriction !== value) {
      this._staticFriction = value;
      this._nativeMaterial.setStaticFriction(value);
    }
  }

  /**
   * The restitution combine mode.
   */
  get bounceCombine(): PhysicsMaterialCombineMode {
    return this._bounceCombine;
  }

  set bounceCombine(value: PhysicsMaterialCombineMode) {
    if (this._bounceCombine !== value) {
      this._bounceCombine = value;
      this._nativeMaterial.setBounceCombine(value);
    }
  }

  /**
   * The friction combine mode.
   */
  get frictionCombine(): PhysicsMaterialCombineMode {
    return this._frictionCombine;
  }

  set frictionCombine(value: PhysicsMaterialCombineMode) {
    if (this._frictionCombine !== value) {
      this._frictionCombine = value;
      this._nativeMaterial.setFrictionCombine(value);
    }
  }

  /**
   * Create a physics material.
   * @param engine - Engine to which the physics material belongs
   * @throws When physics is not initialized on the engine.
   */
  constructor(engine: Engine) {
    const nativePhysics = engine._nativePhysics;
    if (!nativePhysics) {
      throw new Error("Physics is not initialized on this Engine.");
    }
    const nativeMaterial = nativePhysics.createPhysicsMaterial(PhysicsMaterial._defaultProperties);
    super(engine);
    this._nativeMaterial = nativeMaterial;
  }

  /**
   * Create an independent material with the same properties, owned by the same engine.
   */
  clone(): PhysicsMaterial {
    const material = new PhysicsMaterial(this._engine);
    material.staticFriction = this._staticFriction;
    material.dynamicFriction = this._dynamicFriction;
    material.bounciness = this._bounciness;
    material.frictionCombine = this._frictionCombine;
    material.bounceCombine = this._bounceCombine;
    return material;
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this._nativeMaterial.destroy();
    this._nativeMaterial = null!;
  }
}
