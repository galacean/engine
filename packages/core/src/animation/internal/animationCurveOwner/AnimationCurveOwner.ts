import { Component } from "../../../Component";
import { ComponentConstructor, Entity } from "../../../Entity";
import { AnimationCurve } from "../../animationCurve/AnimationCurve";
import { IAnimationCurveCalculator } from "../../animationCurve/interfaces/IAnimationCurveCalculator";
import { KeyframeValueType } from "../../Keyframe";
import { IAnimationCurveOwnerAssembler } from "./assembler/IAnimationCurveOwnerAssembler";
import { UniversalAnimationCurveOwnerAssembler } from "./assembler/UniversalAnimationCurveOwnerAssembler";

/**
 * @internal
 */
export class AnimationCurveOwner<V extends KeyframeValueType> {
  /** @internal */
  static _components: Component[] = [];

  private static _assemblerMap = new Map<ComponentConstructor, Record<string, AssemblerType>>();

  static registerAssembler(componentType: ComponentConstructor, property: string, assemblerType: AssemblerType): void {
    let subMap = AnimationCurveOwner._assemblerMap.get(componentType);
    if (!subMap) {
      subMap = {};
      AnimationCurveOwner._assemblerMap.set(componentType, subMap);
    }
    subMap[property] = assemblerType;
  }

  static getAssemblerType(componentType: ComponentConstructor, property: string): AssemblerType {
    const subMap = AnimationCurveOwner._assemblerMap.get(componentType);
    const assemblerType = subMap ? subMap[property] : undefined;
    return assemblerType ?? UniversalAnimationCurveOwnerAssembler;
  }

  readonly target: Entity;
  readonly property: string;
  readonly getProperty?: string;
  readonly component: Component;

  defaultValue: V;
  fixedPoseValue: V;
  baseEvaluateData: IEvaluateData<V> = { curKeyframeIndex: 0, value: null! };
  crossEvaluateData: IEvaluateData<V> = { curKeyframeIndex: 0, value: null! };
  cureType: IAnimationCurveCalculator<V>;
  updateMark: number = 0;

  private _assembler: IAnimationCurveOwnerAssembler<V>;
  private _writableTarget?: V;
  private _outputValue?: V;

  get referenceTargetValue(): V {
    return this._writableTarget ?? this._assembler.getTargetValue();
  }

  constructor(
    target: Entity,
    type: ComponentConstructor,
    component: Component,
    property: string,
    getProperty: string | undefined,
    cureType: IAnimationCurveCalculator<V>
  ) {
    this.target = target;
    this.property = property;
    this.getProperty = getProperty;
    this.component = component;
    this.cureType = cureType;

    const assemblerType = AnimationCurveOwner.getAssemblerType(type, property);
    this._assembler = <IAnimationCurveOwnerAssembler<V>>new assemblerType();
    this._assembler.initialize(this);

    // With separate read and write paths, a mutable read result may not be the write target.
    if (cureType._isCopyMode && (!getProperty || getProperty === property)) {
      this._writableTarget = this._assembler.getTargetValue();
    }
  }

  evaluateValue(curve: AnimationCurve<V>, time: number, additive: boolean): V {
    return additive
      ? curve._evaluateAdditive(time, this.baseEvaluateData)
      : curve._evaluate(time, this.baseEvaluateData);
  }

  evaluateCrossFadeValue(
    srcCurve: AnimationCurve<V> | null | undefined,
    destCurve: AnimationCurve<V> | null | undefined,
    srcTime: number,
    destTime: number,
    crossWeight: number,
    additive: boolean
  ): V {
    if (!this.cureType._supportInterpolationMode) {
      return this._evaluateDiscreteValue(destCurve, destTime);
    }

    const srcValue = this._evaluateCrossFadeTrack(srcCurve, srcTime, this.baseEvaluateData, additive);
    const destValue = this._evaluateCrossFadeTrack(destCurve, destTime, this.crossEvaluateData, additive);
    return this._lerpValue(srcValue, destValue, crossWeight);
  }

  crossFadeFromPoseAndApplyValue(
    destCurve: AnimationCurve<V> | null | undefined,
    destTime: number,
    crossWeight: number,
    additive: boolean
  ): V {
    if (!this.cureType._supportInterpolationMode) {
      return this._evaluateDiscreteValue(destCurve, destTime);
    }

    const srcValue = additive
      ? this.cureType._isCopyMode
        ? this.cureType._subtractValue!(this.fixedPoseValue, this.defaultValue, this.baseEvaluateData.value)
        : this.cureType._subtractValue!(this.fixedPoseValue, this.defaultValue)
      : this.fixedPoseValue;
    const destValue = this._evaluateCrossFadeTrack(destCurve, destTime, this.crossEvaluateData, additive);

    return this._lerpValue(srcValue, destValue, crossWeight);
  }

  revertDefaultValue(): void {
    const cureType = this.cureType;
    if (cureType._isCopyMode) {
      const reference = this._writableTarget;
      if (reference) {
        cureType._setValue(this.defaultValue, reference);
      } else {
        this._assembler.setTargetValue(cureType._setValue(this.defaultValue, this._getOutputValue()));
      }
      return;
    }
    this._assembler.setTargetValue(this.defaultValue);
  }

  getEvaluateValue(out: V): V {
    if (this.cureType._isCopyMode) {
      this.cureType._setValue(this.baseEvaluateData.value, out);
      return out;
    } else {
      return this.baseEvaluateData.value;
    }
  }

  saveDefaultValue(): void {
    if (this.cureType._isCopyMode) {
      this.cureType._setValue(this.referenceTargetValue, this.defaultValue);
    } else {
      this.defaultValue = this._assembler.getTargetValue();
    }
  }

  saveFixedPoseValue(): void {
    if (this.cureType._isCopyMode) {
      this.cureType._setValue(this.referenceTargetValue, this.fixedPoseValue);
    } else {
      this.fixedPoseValue = this._assembler.getTargetValue();
    }
  }

  applyValue(value: V, weight: number, additive: boolean): void {
    if (weight === 0) return;

    const cureType = this.cureType;
    const discreteWrite = !cureType._supportInterpolationMode;
    const directWrite = !additive && weight === 1.0;
    if (discreteWrite && !directWrite && weight <= 0.5) return;

    const assembler = this._assembler;
    if (cureType._isCopyMode) {
      const copyOverwrite = directWrite || discreteWrite;
      let target = this._writableTarget;
      const writeThrough = !target;
      if (!target) {
        target = this._getOutputValue();
        if (!copyOverwrite) {
          const current = assembler.getTargetValue();
          if (current !== target) cureType._setValue(current, target);
        }
      }

      if (copyOverwrite) {
        cureType._setValue(value, target);
      } else if (additive) {
        cureType._additiveValue!(value, weight, target);
      } else {
        cureType._lerpValue!(target, value, weight, target);
      }

      if (writeThrough) {
        assembler.setTargetValue(target);
      }
      return;
    }

    if (directWrite || discreteWrite) {
      assembler.setTargetValue(value);
      return;
    }

    const originValue = assembler.getTargetValue();
    const result = additive
      ? cureType._additiveValue!(value, weight, originValue)
      : cureType._lerpValue!(originValue, value, weight);
    assembler.setTargetValue(result);
  }

  private _getOutputValue(): V {
    let output = this._outputValue;
    if (!output) {
      const sample = this.defaultValue as { clone(): KeyframeValueType } | { slice(): KeyframeValueType };
      output = this._outputValue = ("clone" in sample ? sample.clone() : sample.slice()) as V;
    }
    return output;
  }

  private _evaluateDiscreteValue(curve: AnimationCurve<V> | null | undefined, time: number): V {
    if (curve && curve.keyCount) {
      return this.evaluateValue(curve, time, false);
    }
    return (this.baseEvaluateData.value = this.cureType._isCopyMode
      ? this.cureType._setValue(this.defaultValue, this.baseEvaluateData.value)
      : this.defaultValue);
  }

  private _evaluateCrossFadeTrack(
    curve: AnimationCurve<V> | null | undefined,
    time: number,
    evaluateData: IEvaluateData<V>,
    additive: boolean
  ): V {
    if (curve && curve.keyCount) {
      return additive ? curve._evaluateAdditive(time, evaluateData) : curve._evaluate(time, evaluateData);
    }
    if (!additive) {
      return this.defaultValue;
    }
    return this.cureType._isCopyMode
      ? this.cureType._getZeroValue!(evaluateData.value)
      : this.cureType._getZeroValue!();
  }

  private _lerpValue(srcValue: V, destValue: V, crossWeight: number): V {
    if (this.cureType._isCopyMode) {
      return this.cureType._lerpValue!(srcValue, destValue, crossWeight, this.baseEvaluateData.value);
    } else {
      this.baseEvaluateData.value = this.cureType._lerpValue!(srcValue, destValue, crossWeight);
      return this.baseEvaluateData.value;
    }
  }
}

type AssemblerType = new () => IAnimationCurveOwnerAssembler<KeyframeValueType>;

export interface IEvaluateData<V extends KeyframeValueType> {
  curKeyframeIndex: number;
  value: V;
}
