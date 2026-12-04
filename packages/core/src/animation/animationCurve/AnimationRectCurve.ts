import { Rect } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { Keyframe } from "../Keyframe";
import { AnimationMathCurve } from "./AnimationMathCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Rect>>()
export class AnimationRectCurve extends AnimationMathCurve<Rect> {
  /** @internal */
  static override readonly _keyValueSize = 4;
  /** @internal */
  static override readonly _supportInterpolationMode = false;

  protected static override readonly _valueType = Rect;

  protected override _evaluateKey(index: number, out: Rect): Rect {
    const values = this._values;
    const offset = index * 4;
    return out.set(values[offset], values[offset + 1], values[offset + 2], values[offset + 3]);
  }

  protected override _readKeyAt(offset: number, out: Keyframe<Rect>): void {
    const values = this._values;
    (out.value ||= new Rect()).set(values[offset], values[offset + 1], values[offset + 2], values[offset + 3]);
    out.inTangent = undefined;
    out.outTangent = undefined;
  }
}
