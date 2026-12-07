import { Component, Vector3 } from "@galacean/engine";
import { ClothZoneOffset } from "./ClothAbi";
import { ClothSimFrame, entityPointToSim, worldDirToSim, worldQuatToSim } from "./ClothFrame";

export enum ClothWindZoneMode {
  Directional,
  Spherical
}

export class ClothWindZone extends Component {
  private static _zero = new Vector3();
  mode = ClothWindZoneMode.Directional;
  strength = 1;
  turbulence = 0;
  radius = 0.5;
  falloff = 1;
  private _size = new Vector3(1, 1, 1);

  get size(): Vector3 {
    return this._size;
  }

  set size(value: Vector3) {
    if (value !== this._size) this._size.copyFrom(value);
  }

  /** @internal */
  _write(data: Float32Array, offset: number, frame: ClothSimFrame | null = null): void {
    const t = this.entity.transform;
    if (frame) {
      entityPointToSim(this.entity, ClothWindZone._zero, frame, data, offset + ClothZoneOffset.Center);
      worldQuatToSim(t.worldRotationQuaternion, frame, data, offset + ClothZoneOffset.Rotation);
      const fwd = t.worldForward;
      worldDirToSim(fwd.x, fwd.y, fwd.z, frame, data, offset + ClothZoneOffset.Forward);
    } else {
      t.worldPosition.copyToArray(data, offset + ClothZoneOffset.Center);
      t.worldRotationQuaternion.copyToArray(data, offset + ClothZoneOffset.Rotation);
      t.worldForward.copyToArray(data, offset + ClothZoneOffset.Forward);
    }
    const s = t.lossyWorldScale;
    if (this.mode === ClothWindZoneMode.Directional) {
      data[offset + ClothZoneOffset.Dimensions] = this.size.x * Math.abs(s.x) * 0.5;
      data[offset + ClothZoneOffset.Dimensions + 1] = this.size.y * Math.abs(s.y) * 0.5;
      data[offset + ClothZoneOffset.Dimensions + 2] = this.size.z * Math.abs(s.z) * 0.5;
    } else {
      data[offset + ClothZoneOffset.Dimensions] = this.radius * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    }
    data[offset + ClothZoneOffset.Strength] = this.strength;
    data[offset + ClothZoneOffset.Turbulence] = this.turbulence;
    data[offset + ClothZoneOffset.Falloff] = this.falloff;
  }
}
