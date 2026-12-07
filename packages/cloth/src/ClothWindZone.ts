import { Component, Vector3 } from "@galacean/engine";
import * as A from "./ClothAbiLayout";
import { ClothSimFrame, worldDirToSim, worldQuatToSim, writeEntityPoint } from "./ClothFrame";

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
    writeEntityPoint(this.entity, ClothWindZone._zero, frame, data, offset + A.ZONE_CENTER);
    if (frame) {
      worldQuatToSim(t.worldRotationQuaternion, frame, data, offset + A.ZONE_ROTATION);
      const fwd = t.worldForward;
      worldDirToSim(fwd.x, fwd.y, fwd.z, frame, data, offset + A.ZONE_FORWARD);
    } else {
      t.worldRotationQuaternion.copyToArray(data, offset + A.ZONE_ROTATION);
      t.worldForward.copyToArray(data, offset + A.ZONE_FORWARD);
    }
    const s = t.lossyWorldScale;
    if (this.mode === A.WIND_MODE_DIRECTIONAL) {
      data[offset + A.ZONE_DIMENSIONS] = this.size.x * Math.abs(s.x) * 0.5;
      data[offset + A.ZONE_DIMENSIONS + 1] = this.size.y * Math.abs(s.y) * 0.5;
      data[offset + A.ZONE_DIMENSIONS + 2] = this.size.z * Math.abs(s.z) * 0.5;
    } else {
      data[offset + A.ZONE_DIMENSIONS] = this.radius * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    }
    data[offset + A.ZONE_STRENGTH] = this.strength;
    data[offset + A.ZONE_TURBULENCE] = this.turbulence;
    data[offset + A.ZONE_FALLOFF] = this.falloff;
  }
}
