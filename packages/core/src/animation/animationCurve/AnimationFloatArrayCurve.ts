import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationCurveLayerOwner } from "../internal/AnimationCurveLayerOwner";
import { AnimationCurveOwner } from "../internal/animationCurveOwner/AnimationCurveOwner";
import { AnimationNumericArrayCurve } from "./AnimationNumericArrayCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Float32Array>>()
export class AnimationFloatArrayCurve extends AnimationNumericArrayCurve<Float32Array> {
  /**
   * @internal
   */
  static _initializeOwner(owner: AnimationCurveOwner<Float32Array>): void {
    const size = owner.referenceTargetValue.length;
    owner.defaultValue = new Float32Array(size);
    owner.fixedPoseValue = new Float32Array(size);
    owner.baseEvaluateData.value = new Float32Array(size);
    owner.crossEvaluateData.value = new Float32Array(size);
  }

  /**
   * @internal
   */
  static _initializeLayerOwner(owner: AnimationCurveLayerOwner): void {
    const size = (<Float32Array>owner.curveOwner.referenceTargetValue).length;
    owner.finalValue = new Float32Array(size);
  }

  /** @inheritdoc */
  override evaluate(time: number): Float32Array | undefined {
    // Allocate the scratch output lazily once the curve's element width is known.
    if (this._keyCount > 0 && this._evaluateData.value?.length !== this._valueSize) {
      this._evaluateData.value = new Float32Array(this._valueSize);
    }
    return super.evaluate(time);
  }

  protected override _clearValues(): void {
    super._clearValues();
    this._evaluateData.value = null!;
  }

  protected override _getKeyOutput(value: Float32Array | undefined): Float32Array {
    return value?.length === this._valueSize ? value : new Float32Array(this._valueSize);
  }
}
