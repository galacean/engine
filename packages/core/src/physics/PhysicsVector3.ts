import { Vector3 } from "@galacean/engine-math";
import { PhysicsUtils } from "./PhysicsUtils";

/** @internal */
export class PhysicsVector3 extends Vector3 {
  private _lastX = this.x;
  private _lastY = this.y;
  private _lastZ = this.z;

  // Vector3 notifies after writing, including for component edits and math operations with an out parameter.
  watch(
    property: string,
    onChange: () => void,
    valid = PhysicsUtils.isFiniteVectorF32,
    requirement = "finite Float32"
  ): void {
    this._onValueChanged = () => {
      if (!valid(this)) {
        this._x = this._lastX;
        this._y = this._lastY;
        this._z = this._lastZ;
        throw new Error(`${property} must have ${requirement} components.`);
      }
      this._lastX = this._x;
      this._lastY = this._y;
      this._lastZ = this._z;
      onChange();
    };
  }

  // Native readback and automatic values become the new baseline without triggering a write.
  copySilent(source: Vector3): void {
    this._lastX = this._x = source.x;
    this._lastY = this._y = source.y;
    this._lastZ = this._z = source.z;
  }
}
