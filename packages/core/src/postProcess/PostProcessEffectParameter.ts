import { DataObject } from "../base/DataObject";
import { Color, MathUtil, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Texture } from "../texture";

/**
 * Represents a parameter of a post process effect.
 * @remarks
 * The parameter will be mixed to a final value and be used in post process manager.
 */
export abstract class PostProcessEffectParameter<T> extends DataObject {
  /**
   * Whether the parameter is enabled.
   */
  enabled = true;

  protected _needLerp = false;
  protected _value: T;

  /**
   * The value of the parameter.
   */
  get value(): T {
    return this._value;
  }

  set value(value: T) {
    this._value = value;
  }

  constructor(value: T, needLerp = false) {
    super();
    this._needLerp = needLerp;
    this._value = value;
  }

  /**
   * @internal
   */
  _lerp(to: T, factor: number) {
    if (factor > 0) {
      this.value = to;
    }
  }
}

/**
 * Represents a float parameter of a post process effect.
 */
export class PostProcessEffectFloatParameter extends PostProcessEffectParameter<number> {
  private readonly _defaultValue: number;

  override get value(): number {
    return this._value;
  }

  override set value(v: number) {
    this._value = Number.isNaN(v) ? this._defaultValue : MathUtil.clamp(v, this.min, this.max);
  }

  /**
   * Create a new float parameter.
   * @param value - The default value used initially and when a write supplies NaN
   * @param _min - The minimum value of the parameter, default is Number.NEGATIVE_INFINITY
   * @param _max - The maximum value of the parameter, default is Number.POSITIVE_INFINITY
   * @param needLerp - Whether the parameter needs to be lerp, default is true
   */
  constructor(
    value: number,
    readonly min = Number.NEGATIVE_INFINITY,
    readonly max = Number.POSITIVE_INFINITY,
    needLerp = true
  ) {
    if (Number.isNaN(value)) {
      throw new RangeError("The default value of a float parameter must be a number.");
    }
    super(MathUtil.clamp(value, min, max), needLerp);
    this._defaultValue = this._value;
  }

  /**
   * @internal
   */
  override _lerp(to: number, factor: number) {
    if (!this._needLerp || factor >= 1) {
      super._lerp(to, factor);
    } else if (factor > 0) {
      this.value = MathUtil.lerp(this.value, to, factor);
    }
  }
}

/**
 * Represents a boolean parameter of a post process effect.
 */
export class PostProcessEffectBoolParameter extends PostProcessEffectParameter<boolean> {
  /**
   * Create a new boolean parameter.
   * @param value - The default value of the parameter
   */
  constructor(value: boolean) {
    super(value, false);
  }
}

/**
 * Represents a texture parameter of a post process effect.
 */
export class PostProcessEffectTextureParameter extends PostProcessEffectParameter<Texture | null> {
  /**
   * Create a new texture parameter.
   * @param value - The default texture of the parameter
   */
  constructor(value: Texture | null) {
    super(value, false);
  }
}

/**
 * Represents a color parameter of a post process effect.
 */
export class PostProcessEffectColorParameter extends PostProcessEffectParameter<Color> {
  /**
   * Create a new color parameter.
   * @param value - The default color of the parameter
   * @param needLerp - Whether the parameter needs to be lerp, default is true
   */
  constructor(value: Color, needLerp = true) {
    super(value, needLerp);
  }

  /**
   * @internal
   */
  override _lerp(to: Color, factor: number) {
    if (this._needLerp) {
      Color.lerp(this.value, to, factor, this.value);
    } else {
      super._lerp(to, factor);
    }
  }
}

/**
 * Represents a vector2 parameter of a post process effect.
 */
export class PostProcessEffectVector2Parameter extends PostProcessEffectParameter<Vector2> {
  /**
   * Create a new vector2 parameter.
   * @param value - The default vector2 of the parameter
   * @param needLerp - Whether the parameter needs to be lerp, default is true
   */
  constructor(value: Vector2, needLerp = true) {
    super(value, needLerp);
  }

  /**
   * @internal
   */
  override _lerp(to: Vector2, factor: number) {
    if (this._needLerp) {
      Vector2.lerp(this.value, to, factor, this.value);
    } else {
      super._lerp(to, factor);
    }
  }
}

/**
 * Represents a vector3 parameter of a post process effect.
 */
export class PostProcessEffectVector3Parameter extends PostProcessEffectParameter<Vector3> {
  /**
   * Create a new vector3 parameter.
   * @param value - The default vector3 of the parameter
   * @param needLerp - Whether the parameter needs to be lerp, default is true
   */
  constructor(value: Vector3, needLerp = true) {
    super(value, needLerp);
  }

  /**
   * @internal
   */
  override _lerp(to: Vector3, factor: number) {
    if (this._needLerp) {
      Vector3.lerp(this.value, to, factor, this.value);
    } else {
      super._lerp(to, factor);
    }
  }
}

/**
 * Represents a vector4 parameter of a post process effect.
 */
export class PostProcessEffectVector4Parameter extends PostProcessEffectParameter<Vector4> {
  /**
   * Create a new vector4 parameter.
   * @param value - The default vector4 of the parameter
   * @param needLerp - Whether the parameter needs to be lerp, default is true
   */
  constructor(value: Vector4, needLerp = true) {
    super(value, needLerp);
  }

  /**
   * @internal
   */
  override _lerp(to: Vector4, factor: number) {
    if (this._needLerp) {
      Vector4.lerp(this.value, to, factor, this.value);
    } else {
      super._lerp(to, factor);
    }
  }
}

/**
 * Represents a enum parameter of a post process effect.
 */
export class PostProcessEffectEnumParameter<T> extends PostProcessEffectParameter<T> {
  /**
   * Create a new enum parameter.
   * @param enumType - The type of the enum
   * @param value - The default enum value of the parameter
   */
  constructor(
    readonly enumType: Record<string, number | string>,
    value: T
  ) {
    super(value as T, false);
  }
}
