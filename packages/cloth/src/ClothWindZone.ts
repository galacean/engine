import { Component, Vector3 } from "@galacean/engine";

export enum ClothWindZoneMode {
  Directional,
  Spherical
}

export class ClothWindZone extends Component {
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
  _write(data: Float32Array, offset: number): void {
    const t = this.entity.transform;
    t.worldPosition.copyToArray(data, offset + 1);
    t.worldRotationQuaternion.copyToArray(data, offset + 4);
    const s = t.lossyWorldScale;
    if (this.mode === ClothWindZoneMode.Directional) {
      data[offset + 8] = this.size.x * Math.abs(s.x) * 0.5;
      data[offset + 9] = this.size.y * Math.abs(s.y) * 0.5;
      data[offset + 10] = this.size.z * Math.abs(s.z) * 0.5;
    } else data[offset + 8] = this.radius * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    t.worldForward.copyToArray(data, offset + 11);
    data[offset + 14] = this.strength;
    data[offset + 15] = this.turbulence;
    data[offset + 16] = this.falloff;
  }
}
