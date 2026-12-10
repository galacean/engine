import { Camera } from "../Camera";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { Scene } from "../Scene";
import { Logger } from "../base/Logger";
import { AmbientLightSource } from "../lighting/enums/AmbientLightSource";
import { Texture2D, TextureCube } from "../texture";
import { Atmosphere } from "./Atmosphere";
import { AtmosphereSharedState } from "./AtmospherePass";
import { SkyIBLPass } from "./SkyIBLPass";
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
  private _skyIBLPass: SkyIBLPass | null = null;
  private _warnedMissingSkySource = false;
  private readonly _volumetricClouds: VolumetricCloud[] = [];

  /** @internal */
  constructor(scene: Scene) {
    this._scene = scene;
  }

  /**
   * Realtime sky L2 spherical harmonics 9x1 texture when `AmbientLightSource.Sky` is active.
   * @internal
   */
  _getSkyDiffuseSHTexture(): Texture2D | null {
    return this._skyIBLPass?.diffuseSHTexture ?? null;
  }

  /**
   * Realtime prefiltered sky specular cubemap when `AmbientLightSource.Sky` is active (for `FogColorMode.Sky`).
   * @internal
   */
  _getSkySpecularTexture(): TextureCube | null {
    return this._skyIBLPass?.specularTexture ?? null;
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

  /**
   * Progressively capture B1 SkyView + B2 VolumetricCloud into realtime diffuse & GGX specular Sky IBL.
   * @internal
   */
  _updateSkyIBL(
    context: RenderContext,
    skyViewTexture: Texture2D | null,
    skyViewRevision: number,
    cloudCacheTexture: Texture2D | null,
    cloudRevision: number
  ): void {
    const scene = this._scene;
    const ambient = scene.ambientLight;
    if (ambient.source !== AmbientLightSource.Sky) {
      this._warnedMissingSkySource = false;
      this._releaseSkyIBL();
      return;
    }

    if (!this.atmosphere.enabled && !cloudCacheTexture) {
      if (!this._warnedMissingSkySource) {
        Logger.warn(
          "AmbientLightSource.Sky requires scene.environment.atmosphere.enabled = true or an active VolumetricCloud; skipping realtime sky capture."
        );
        this._warnedMissingSkySource = true;
      }
      this._releaseSkyIBL();
      return;
    }

    this._warnedMissingSkySource = false;
    if (!skyViewTexture && !cloudCacheTexture) {
      return;
    }

    const pass = (this._skyIBLPass ||= new SkyIBLPass(scene));
    pass.onRender(context, skyViewTexture, skyViewRevision, cloudCacheTexture, cloudRevision, ambient.skyQuality);
  }

  /**
   * Release realtime Sky IBL GPU resources immediately and restore custom ambient bindings.
   * @internal
   */
  _releaseSkyIBL(): void {
    if (this._skyIBLPass) {
      this._skyIBLPass.destroy();
      this._skyIBLPass = null;
    }
  }

  /** @internal */
  _destroy(): void {
    this._volumetricClouds.length = 0;
    this._releaseSkyIBL();
    if (this._atmosphereShared) {
      this._atmosphereShared.destroy();
      this._atmosphereShared = null;
    }
  }
}
