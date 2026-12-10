import { Camera } from "../Camera";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { Scene } from "../Scene";
import { Atmosphere } from "./Atmosphere";
import { AtmosphereSharedState } from "./AtmospherePass";
import { VolumetricCloud } from "./VolumetricCloud";

/**
 * Scene environment configuration container.
 * @remarks
 * Serves as the unified entry point for scene-wide physical environment rendering.
 */
export class Environment {
  /** Planetary atmosphere scattering and aerial perspective settings. */
  readonly atmosphere = new Atmosphere();

  private readonly _scene: Scene;
  private _atmosphereShared: AtmosphereSharedState | null = null;
  private readonly _volumetricClouds: VolumetricCloud[] = [];

  /** @internal */
  constructor(scene: Scene) {
    this._scene = scene;
  }

  /** @internal */
  _addVolumetricCloud(cloud: VolumetricCloud): void {
    if (this._volumetricClouds.indexOf(cloud) === -1) {
      this._volumetricClouds.push(cloud);
    }
  }

  /** @internal */
  _removeVolumetricCloud(cloud: VolumetricCloud): void {
    const idx = this._volumetricClouds.indexOf(cloud);
    if (idx !== -1) {
      this._volumetricClouds.splice(idx, 1);
    }
  }

  /**
   * Resolve the active volumetric cloud component visible to `camera` (honoring `cullingMask`).
   * @internal
   */
  _getActiveVolumetricCloud(camera: Camera): VolumetricCloud | null {
    const clouds = this._volumetricClouds;
    const mask = camera.cullingMask;
    for (let i = 0, n = clouds.length; i < n; i++) {
      const c = clouds[i];
      if (c.enabled && c.entity.isActiveInHierarchy && (c.entity.layer & mask) !== 0) {
        return c;
      }
    }
    return null;
  }

  /**
   * Update scene-shared atmosphere LUTs (Transmittance & Multi-Scattering). Releases GPU resources immediately when disabled.
   * @internal
   */
  _updateAtmosphereShared(context: RenderContext): AtmosphereSharedState | null {
    const atmosphere = this.atmosphere;
    if (!atmosphere.enabled) {
      if (this._atmosphereShared) {
        this._atmosphereShared.destroy();
        this._atmosphereShared = null;
      }
      return null;
    }

    const shared = (this._atmosphereShared ||= new AtmosphereSharedState(this._scene));
    shared.update(context, atmosphere);
    return shared;
  }

  /** @internal */
  _destroy(): void {
    this._volumetricClouds.length = 0;
    if (this._atmosphereShared) {
      this._atmosphereShared.destroy();
      this._atmosphereShared = null;
    }
  }
}
