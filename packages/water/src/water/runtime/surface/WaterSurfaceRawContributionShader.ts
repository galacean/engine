import waterSurfaceRawContributionShaderFunctions from "../../shaders/library/surface/WaterSurfaceRawContribution.glsl?raw";
import { renderWaterShaderTemplate } from "../material/WaterShaderTemplate";

export interface WaterSurfaceRawContributionOptions {
  readonly surfaceFoamFacts?: boolean;
  readonly supportsSsr?: boolean;
  readonly includeRawContributionHelpers?: boolean;
}

/** Shared V2 policy that turns backend raw samples/facts into final Closure contributions. */
export function createWaterSurfaceRawContributionShaderFunctions(
  surfaceFoamFactsOrOptions: boolean | Readonly<WaterSurfaceRawContributionOptions> = true
): string {
  const options =
    typeof surfaceFoamFactsOrOptions === "boolean"
      ? { surfaceFoamFacts: surfaceFoamFactsOrOptions }
      : surfaceFoamFactsOrOptions;
  return renderWaterShaderTemplate(waterSurfaceRawContributionShaderFunctions, {
    SURFACE_FOAM_FACTS: options.surfaceFoamFacts === false ? 0 : 1,
    SUPPORTS_SSR: options.supportsSsr === false ? 0 : 1,
    INCLUDE_RAW_CONTRIBUTION_HELPERS: options.includeRawContributionHelpers === false ? 0 : 1
  });
}
