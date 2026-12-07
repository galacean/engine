export interface SeedWorldShaderVariantMacro {
  readonly n: string;
  readonly v?: string;
}

/** Exact FrameWork-compatible Shader/SubShader/Pass/macro identity. */
export interface SeedWorldShaderVariantEntry {
  readonly shader: string;
  readonly si: number;
  readonly pi: number;
  readonly macros: readonly SeedWorldShaderVariantMacro[];
}

export interface SeedWorldIndexedShaderVariantManifest {
  readonly shaders: readonly string[];
  readonly macros: readonly string[];
  readonly variants: readonly (readonly [
    shaderIndex: number,
    subShaderIndex: number,
    passIndex: number,
    macroIndexes: readonly number[]
  ])[];
}

/** Expands the compact project recording without loading the rendering runtime. */
export function expandSeedWorldShaderVariantManifest(
  manifest: SeedWorldIndexedShaderVariantManifest
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    manifest.variants.map(([shaderIndex, si, pi, macroIndexes], variantIndex) => {
      const shader = manifest.shaders[shaderIndex];
      if (shader === undefined) {
        throw new RangeError(
          `Seed World Shader manifest variant ${variantIndex} has invalid Shader index ${shaderIndex}`
        );
      }
      const macros = macroIndexes.map((macroIndex) => {
        const specification = manifest.macros[macroIndex];
        if (specification === undefined) {
          throw new RangeError(
            `Seed World Shader manifest variant ${variantIndex} has invalid macro index ${macroIndex}`
          );
        }
        const separatorIndex = specification.indexOf("=");
        return separatorIndex < 0
          ? { n: specification }
          : { n: specification.slice(0, separatorIndex), v: specification.slice(separatorIndex + 1) };
      });
      return { shader, si, pi, macros };
    })
  );
}

export function normalizeSeedWorldShaderVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  const unique = new Map<string, SeedWorldShaderVariantEntry>();
  for (const entry of entries) {
    const macros = [...entry.macros]
      .map((macro) => (macro.v === undefined ? { n: macro.n } : { n: macro.n, v: macro.v }))
      .sort((left, right) => left.n.localeCompare(right.n) || (left.v ?? "").localeCompare(right.v ?? ""));
    const normalized = Object.freeze({
      shader: entry.shader,
      si: entry.si,
      pi: entry.pi,
      macros: Object.freeze(macros)
    });
    unique.set(seedWorldNormalizedShaderVariantKey(normalized), normalized);
  }
  return Object.freeze(
    [...unique.entries()].sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey)).map(([, entry]) => entry)
  );
}

/** Compacts a recorder snapshot into the deterministic project manifest format. */
export function compactSeedWorldShaderVariantManifest(
  entries: readonly SeedWorldShaderVariantEntry[]
): SeedWorldIndexedShaderVariantManifest {
  const shaders: string[] = [];
  const macros: string[] = [];
  const shaderIndexes = new Map<string, number>();
  const macroIndexes = new Map<string, number>();
  const variants: SeedWorldIndexedShaderVariantManifest["variants"][number][] = [];

  for (const entry of normalizeSeedWorldShaderVariants(entries)) {
    let shaderIndex = shaderIndexes.get(entry.shader);
    if (shaderIndex === undefined) {
      shaderIndex = shaders.length;
      shaderIndexes.set(entry.shader, shaderIndex);
      shaders.push(entry.shader);
    }

    const variantMacroIndexes = entry.macros.map((macro) => {
      const specification = macro.v === undefined ? macro.n : `${macro.n}=${macro.v}`;
      let macroIndex = macroIndexes.get(specification);
      if (macroIndex === undefined) {
        macroIndex = macros.length;
        macroIndexes.set(specification, macroIndex);
        macros.push(specification);
      }
      return macroIndex;
    });
    variants.push(Object.freeze([shaderIndex, entry.si, entry.pi, Object.freeze(variantMacroIndexes)]));
  }

  return Object.freeze({
    shaders: Object.freeze(shaders),
    macros: Object.freeze(macros),
    variants: Object.freeze(variants)
  });
}

/** Returns recorded/collected variants that the startup manifest would not compile. */
export function findMissingSeedWorldShaderVariants(
  manifestEntries: readonly SeedWorldShaderVariantEntry[],
  recordedEntries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  const manifestKeys = new Set(
    normalizeSeedWorldShaderVariants(manifestEntries).map(seedWorldNormalizedShaderVariantKey)
  );
  return Object.freeze(
    normalizeSeedWorldShaderVariants(recordedEntries).filter(
      (entry) => !manifestKeys.has(seedWorldNormalizedShaderVariantKey(entry))
    )
  );
}

export function seedWorldShaderVariantKey(entry: SeedWorldShaderVariantEntry): string {
  const specifications = entry.macros.map((macro) => `${macro.n}=${macro.v ?? ""}`);
  for (let index = 1; index < specifications.length; index++) {
    if (specifications[index - 1]! > specifications[index]!) {
      specifications.sort();
      break;
    }
  }
  const macroKey = specifications.join(";");
  return `${entry.shader}/${entry.si}/${entry.pi}?${macroKey}`;
}

function seedWorldNormalizedShaderVariantKey(entry: SeedWorldShaderVariantEntry): string {
  const macroKey = entry.macros.map((macro) => `${macro.n}=${macro.v ?? ""}`).join(";");
  return `${entry.shader}/${entry.si}/${entry.pi}?${macroKey}`;
}
/** Compact vegetation supports per-instance entrance in addition to whole-renderer entrance. */
export function withSeedWorldInstanceEntranceVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) => {
      const has = (name: string) => entry.macros.some((macro) => macro.n === name);
      const supported =
        entry.shader === "Terrain/Vegetation" &&
        (has("RENDERER_ASSET_ASSEMBLY_COMPACT_INSTANCE") || has("RENDERER_SEED_WORLD_DETAIL_COMPACT"));
      return supported && has("RENDERER_GENERATION_REVEAL") && !has("RENDERER_INSTANCE_GENERATION_REVEAL")
        ? [entry, { ...entry, macros: [...entry.macros, { n: "RENDERER_INSTANCE_GENERATION_REVEAL" }] }]
        : [entry];
    })
  );
}

const WATER_ENVIRONMENT_REFLECTION_SHADER_PATTERN = /^(?:Water(?:Far)?|AIWorld)\/(?:HeightfieldWater|Lake|Ocean|River)/;

/**
 * Staged Water materials receive their reflection binding at publication. Add the possible distant-environment
 * Forward variant while preserving the captured variant for analytic reflection and unavailable probes.
 */
export function withSeedWorldWaterEnvironmentReflectionVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) => {
      if (
        entry.pi !== 0 ||
        !WATER_ENVIRONMENT_REFLECTION_SHADER_PATTERN.test(entry.shader) ||
        !entry.macros.some((macro) => macro.n === "SCENE_USE_SPECULAR_ENV") ||
        entry.macros.some((macro) => macro.n === "MATERIAL_WATER_ENVIRONMENT_REFLECTION")
      ) {
        return [entry];
      }
      return [entry, { ...entry, macros: [...entry.macros, { n: "MATERIAL_WATER_ENVIRONMENT_REFLECTION" }] }];
    })
  );
}

/** Secondary IBL is reachable wherever the scene already supplies a specular environment. */
export function withSeedWorldIblBlendVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) => {
      if (!entry.macros.some((macro) => macro.n === "SCENE_USE_SPECULAR_ENV")) return [entry];
      const hasBlend = entry.macros.some((macro) => macro.n === "SCENE_USE_SPECULAR_ENV_BLEND");
      const isWaterForward = entry.pi === 0 && WATER_ENVIRONMENT_REFLECTION_SHADER_PATTERN.test(entry.shader);
      if (isWaterForward) {
        const hasWaterEnv = entry.macros.some((macro) => macro.n === "MATERIAL_WATER_ENVIRONMENT_REFLECTION");
        const hasWaterSecondary = entry.macros.some(
          (macro) => macro.n === "MATERIAL_WATER_SECONDARY_ENVIRONMENT_REFLECTION"
        );
        // Retain analytic reflection and add the distant and blended environment variants.
        const steadyEntry = hasWaterEnv
          ? entry
          : { ...entry, macros: [...entry.macros, { n: "MATERIAL_WATER_ENVIRONMENT_REFLECTION" }] };
        const blendExtra: SeedWorldShaderVariantMacro[] = [];
        if (!hasBlend) blendExtra.push({ n: "SCENE_USE_SPECULAR_ENV_BLEND" });
        if (!hasWaterSecondary) blendExtra.push({ n: "MATERIAL_WATER_SECONDARY_ENVIRONMENT_REFLECTION" });
        return blendExtra.length > 0
          ? [entry, steadyEntry, { ...steadyEntry, macros: [...steadyEntry.macros, ...blendExtra] }]
          : [steadyEntry];
      }
      return hasBlend
        ? [entry]
        : [entry, { ...entry, macros: [...entry.macros, { n: "SCENE_USE_SPECULAR_ENV_BLEND" }] }];
    })
  );
}

const SURFACE_CLIMATE_DRY = "SCENE_SURFACE_CLIMATE_DRY";
const CLIMATE_TERRAIN_SHADER_PATTERN = /^Terrain\/(?:Terrain|Surface|Grass|Vegetation|Billboard)$/;
const CLIMATE_WATER_SHADER_PATTERN = /^(?:Water|AIWorld)\/(?:HeightfieldWater|Lake)/;

/** Prewarm both surface climates, including when the saved world starts wet. */
export function withSeedWorldWetClimateVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) => {
      if (entry.macros.some((macro) => macro.n === SURFACE_CLIMATE_DRY)) {
        return [entry, { ...entry, macros: entry.macros.filter((macro) => macro.n !== SURFACE_CLIMATE_DRY) }];
      }
      // Only the climate-aware Forward/SSRReceiver passes need a dry variant.
      const usesClimate =
        (CLIMATE_TERRAIN_SHADER_PATTERN.test(entry.shader) &&
          (entry.pi === 0 || (entry.shader === "Terrain/Terrain" && entry.pi === 1))) ||
        (CLIMATE_WATER_SHADER_PATTERN.test(entry.shader) && entry.pi <= 1);
      return usesClimate ? [entry, { ...entry, macros: [...entry.macros, { n: SURFACE_CLIMATE_DRY }] }] : [entry];
    })
  );
}

const MASONRY_RESIDENT_SHADER_PATTERN = /^Masonry\/[0-9a-f]{64}$/;

function masonryDitherMacroForShader(shader: string): string | undefined {
  if (MASONRY_RESIDENT_SHADER_PATTERN.test(shader)) return "RENDERER_MASONRY_DITHER";
  if (shader === "Masonry/SupportSurface") return "MASONRY_SURFACE_DITHER";
  if (shader === "Masonry/FarProxy") return "MASONRY_FAR_DITHER";
  if (shader === "Masonry/GlobalProxy") return "GLOBAL_PROXY_DITHER";
  return undefined;
}

const MASONRY_ENTRANCE_MACROS = new Set(["RENDERER_MASONRY_ENTRANCE", "GLOBAL_PROXY_ENTRANCE"]);

/** Masonry shaders toggle their dither macro between steady state and LOD/unit crossfades.
 * Startup entrance (`RENDERER_MASONRY_ENTRANCE` / `GLOBAL_PROXY_ENTRANCE`) does not simultaneously
 * crossfade LODs, so skip adding the dither macro onto entrance-only variants. */
export function withSeedWorldMasonryDitherVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) => {
      const ditherMacro = masonryDitherMacroForShader(entry.shader);
      if (!ditherMacro) return [entry];
      const hasDither = entry.macros.some((macro) => macro.n === ditherMacro);
      if (hasDither) {
        return [entry, { ...entry, macros: entry.macros.filter((macro) => macro.n !== ditherMacro) }];
      }
      if (entry.macros.some((macro) => MASONRY_ENTRANCE_MACROS.has(macro.n))) return [entry];
      return [entry, { ...entry, macros: [...entry.macros, { n: ditherMacro }] }];
    })
  );
}

/**
 * Building renderers enable `RENDERER_MASONRY_ENTRANCE` or `GLOBAL_PROXY_ENTRANCE` during startup
 * reveal and disable it once the entrance finishes; precompile the steady-state (macro-off) variant alongside it.
 */
export function withSeedWorldMasonryEntranceVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) =>
      entry.macros.some((macro) => MASONRY_ENTRANCE_MACROS.has(macro.n))
        ? [entry, { ...entry, macros: entry.macros.filter((macro) => !MASONRY_ENTRANCE_MACROS.has(macro.n)) }]
        : [entry]
    )
  );
}

/**
 * Vegetation shaders toggle `RENDERER_LOD_DITHER` when plants/trees instantiate from resource templates
 * or transition across LOD bands (changing the GPU-instancing UBO layout by adding `renderer_LodFade`).
 */
export function withSeedWorldLodDitherVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) => {
      if (entry.shader !== "Terrain/Vegetation") return [entry];
      const hasDither = entry.macros.some((macro) => macro.n === "RENDERER_LOD_DITHER");
      return hasDither
        ? [entry, { ...entry, macros: entry.macros.filter((macro) => macro.n !== "RENDERER_LOD_DITHER") }]
        : [entry, { ...entry, macros: [...entry.macros, { n: "RENDERER_LOD_DITHER" }] }];
    })
  );
}

/**
 * Authoring CRUD rainbow effects toggle `RENDERER_GENERATION_REVEAL` on `Terrain/Vegetation` and
 * `Terrain/Surface` (trees, shrubs, rocks) and `TERRAIN_PROJECT_ENTRANCE_WAVE` on `Terrain/Terrain`.
 */
export function withSeedWorldGenerationRevealVariants(
  entries: readonly SeedWorldShaderVariantEntry[]
): readonly SeedWorldShaderVariantEntry[] {
  return normalizeSeedWorldShaderVariants(
    entries.flatMap((entry) => {
      if (entry.macros.some((macro) => macro.n === "RENDERER_WORLD_PICK")) return [entry];
      if (entry.shader === "Terrain/Vegetation" || entry.shader === "Terrain/Surface") {
        const has = (name: string) => entry.macros.some((macro) => macro.n === name);
        if (
          has("RENDERER_GENERATION_REVEAL") ||
          has("RENDERER_SEED_WORLD_DETAIL_COMPACT") ||
          has("RENDERER_ASSET_ASSEMBLY_INSTANCE") ||
          has("RENDERER_PROCEDURAL_TREE_VARIATION_CATALOG")
        ) {
          return [entry];
        }
        return [entry, { ...entry, macros: [...entry.macros, { n: "RENDERER_GENERATION_REVEAL" }] }];
      }
      if (entry.shader === "Terrain/Terrain") {
        if (entry.macros.some((macro) => macro.n === "TERRAIN_PROJECT_ENTRANCE_WAVE")) return [entry];
        return [entry, { ...entry, macros: [...entry.macros, { n: "TERRAIN_PROJECT_ENTRANCE_WAVE" }] }];
      }
      return [entry];
    })
  );
}
