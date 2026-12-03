import waterSurfaceBrdfShaderFunctions from "../../shaders/library/surface/WaterSurfaceBrdf.glsl?raw";
import { renderWaterShaderTemplate } from "../material/WaterShaderTemplate";

/**
 * Returns the isotropic GGX/Schlick/height-correlated Smith functions used by
 * Appearance shaders. Callers supply all lighting inputs and composition policy.
 * `directSpecularMode`: -1 = both, 0 = none (directional highlight / far), 1 = lit only, 2 = full GGX only.
 */
export function createWaterSurfaceBrdfShaderFunctions(directSpecularMode: -1 | 0 | 1 | 2 = -1): string {
  return renderWaterShaderTemplate(waterSurfaceBrdfShaderFunctions, {
    DIRECT_SPECULAR_MODE: directSpecularMode
  });
}
