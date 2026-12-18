import type { Camera } from "../Camera";
import type { Scene } from "../Scene";
import { DisorderedArray } from "../utils/DisorderedArray";
import { Fog } from "./Fog";
import type { LocalFogVolume } from "./LocalFogVolume";

/**
 * Scene environment rendering configuration.
 */
export class Environment {
  /** Global fog configuration. */
  readonly fog: Fog;

  /** @internal */
  _localFogVolumes: DisorderedArray<LocalFogVolume> = new DisorderedArray();

  /**
   * @internal
   */
  constructor(scene: Scene) {
    this.fog = new Fog(scene);
  }

  /**
   * @internal
   */
  _attachLocalFogVolume(volume: LocalFogVolume): void {
    volume._volumeIndex = this._localFogVolumes.length;
    this._localFogVolumes.add(volume);
  }

  /**
   * @internal
   */
  _detachLocalFogVolume(volume: LocalFogVolume): void {
    const replaced = this._localFogVolumes.deleteByIndex(volume._volumeIndex);
    if (replaced) {
      replaced._volumeIndex = volume._volumeIndex;
    }
    volume._volumeIndex = -1;
  }

  /**
   * @internal
   */
  _hasVisibleLocalFogVolumes(camera: Camera): boolean {
    const volumes = this._localFogVolumes;
    const count = volumes.length;
    if (count === 0) {
      return false;
    }
    const mask = camera.cullingMask;
    for (let i = 0; i < count; i++) {
      const vol = volumes.get(i);
      if (vol.density > 0 && (mask & vol.entity.layer) !== 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * @internal
   */
  _updateCameraShaderData(camera: Camera, allowVolumetric: boolean = true): void {
    this.fog._updateCameraShaderData(camera, allowVolumetric);
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._localFogVolumes.length = 0;
    this.fog._destroy();
  }
}
