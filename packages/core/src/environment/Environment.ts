import type { Camera } from "../Camera";
import type { Scene } from "../Scene";
import { Fog } from "./Fog";

/**
 * Scene environment rendering configuration.
 */
export class Environment {
  /** Global fog configuration. */
  readonly fog: Fog;

  /**
   * @internal
   */
  constructor(scene: Scene) {
    this.fog = new Fog(scene);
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
    this.fog._destroy();
  }
}
