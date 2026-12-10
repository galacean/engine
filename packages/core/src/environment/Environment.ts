import { RenderContext } from "../RenderPipeline/RenderContext";
import { Scene } from "../Scene";
import { Atmosphere } from "./Atmosphere";
import { AtmosphereSharedState } from "./AtmospherePass";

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

  /** @internal */
  constructor(scene: Scene) {
    this._scene = scene;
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
    if (this._atmosphereShared) {
      this._atmosphereShared.destroy();
      this._atmosphereShared = null;
    }
  }
}
