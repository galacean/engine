import { AnimationCurveLayerOwner } from "../../internal/AnimationCurveLayerOwner";
import { AnimationCurveOwner } from "../../internal/animationCurveOwner/AnimationCurveOwner";
import { KeyframeValueType } from "../../Keyframe";

/**
 * @internal
 */
export type IAnimationCurveCalculator<V extends KeyframeValueType> =
  | IAnimationValueCurveCalculator<V>
  | IAnimationCopyCurveCalculator<V>;

interface IAnimationValueCurveCalculator<V extends KeyframeValueType> {
  readonly _isCopyMode: false;
  readonly _supportInterpolationMode: boolean;

  _lerpValue?(source: V, target: V, weight: number): V;
  _additiveValue?(value: V, weight: number, base: V): V;
  _subtractValue?(source: V, base: V): V;
  _getZeroValue?(): V;
}

interface IAnimationCopyCurveCalculator<V extends KeyframeValueType> {
  readonly _isCopyMode: true;
  readonly _supportInterpolationMode: boolean;

  _initializeOwner(owner: AnimationCurveOwner<V>): void;
  _initializeLayerOwner(owner: AnimationCurveLayerOwner): void;
  _setValue(source: V, out: V): V;

  _lerpValue?(source: V, target: V, weight: number, out: V): V;
  _additiveValue?(value: V, weight: number, out: V): V;
  _subtractValue?(source: V, base: V, out: V): V;
  _getZeroValue?(out: V, reference?: V): V;
}
