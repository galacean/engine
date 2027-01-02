import {
  OCEAN_MATERIAL_PROPERTY_UI,
  OCEAN_MATERIAL_PROPERTY_RANGES,
  OCEAN_MATERIAL_HIDDEN_PROPERTIES,
  OCEAN_MATERIAL_PROPERTY_PRESENTATION
} from "./OceanMaterialPropertyUI";
import { MAX_WATER_REFLECTION_INTENSITY, MAX_WATER_REFRACTION_STRENGTH } from "../authoring/optics/WaterOpticalLimits";
import { validateWaterSurfaceAppearanceV2Asset } from "../compiler/surface/WaterSurfaceAppearanceV2Validator";
import type { Material } from "@galacean/engine-core";
import { Color } from "@galacean/engine-math";
import { registerOceanLook } from "../authoring/ocean/OceanAuthoring";
import { FARMLANDS_RIVER_LOOK_ID, registerFarmlandsRiverLook } from "../authoring/river/FarmlandsRiverLook";
import { registerRiverWaterBodyPresets } from "../authoring/river/RiverWaterBodyAuthoring";
import type { WaterLookAuthoringComponents } from "../authoring/surface/WaterLookAuthoringSnapshot";
import * as Surface from "../authoring/surface/WaterSurfaceAppearanceTypes";
import { LAKE_WATER_LOOK_PRESET_ID, registerLakeWaterLook } from "../presets/lake/LakeWaterLook";
import { OCEAN_LOOK_ID } from "../presets/ocean/index";
import { WaterBodyAssetRegistry } from "../runtime/body/WaterBodyAssetRegistry";
import { resolveWaterMaterialProfile } from "./WaterAuthoring";
import { WATER_MATERIAL_TEXTURE_SLOTS } from "./WaterMaterialTextureSlots";
import { hashStableValue } from "../compiler/shared/determinism";
export {
  WATER_MATERIAL_TEXTURE_SLOTS,
  validateWaterMaterialTextureMetadata,
  type WaterMaterialTextureSlot,
  type WaterMaterialTextureMetadata
} from "./WaterMaterialTextureSlots";
import { WATER_BUILTIN_SHADER_NAMES } from "./WaterBuiltinShaderNames";

type ParameterType = "Float" | "Integer" | "Boolean" | "Vector2" | "Vector3" | "Vector4" | "Color";
interface Parameter {
  $waterParameter: string;
  type: ParameterType;
  options?: readonly string[];
}
interface TextureParameter {
  $waterTexture: string;
}
export interface WaterMaterialFile {
  name: string;
  shader: string;
  screenSpaceReflectionIntensity?: number;
  screenSpaceReflectionBilateral?: boolean;
  macros: { name: string; value?: string }[];
  shaderData: Record<string, { type: ParameterType | "Texture"; value: unknown }>;
}
export type WaterMaterialProfile = "lake" | "river" | "ocean";
const profiles: WaterMaterialProfile[] = ["lake", "river", "ocean"];
const definitions = new Map<string, WaterLookAuthoringComponents>();
/** Fixed shader/field structure comes from the existing compiler presets, never an author asset. */
/** @internal Shared native/file decoder implementation. */
export function defaultLook(profile: WaterMaterialProfile, drops: boolean): WaterLookAuthoringComponents {
  const key = `${profile}:${drops}`;
  let value = definitions.get(key);
  if (!value) {
    const registry = new WaterBodyAssetRegistry();
    const id =
      profile === "lake" ? LAKE_WATER_LOOK_PRESET_ID : profile === "river" ? FARMLANDS_RIVER_LOOK_ID : OCEAN_LOOK_ID;
    if (profile === "lake") registerLakeWaterLook(registry);
    else if (profile === "river") {
      registerRiverWaterBodyPresets(registry);
      registerFarmlandsRiverLook(registry);
    } else registerOceanLook(registry);
    value = registry.getLookAuthoringSnapshot(id)!;
    if (!drops) {
      const { riverDrops: _drops, ...look } = value.look;
      value = { ...value, look };
    }
    definitions.set(key, value);
  }
  return value;
}

const enumFields: Record<string, readonly string[]> = {
  "reflectionPolicy.policy.preferred": ["environment", "ssr", "analytic"],
  "renderState.queue": ["opaque", "alpha-test", "transparent"],
  "renderState.cullMode": ["off", "front", "back"],
  "renderState.blendMode": ["opaque", "alpha", "premultiplied-alpha", "additive"],
  "appearance.appearance.refraction.normalSource": Object.values(Surface.WaterRefractionNormalSourceV2),
  "appearance.appearance.refraction.validation": Object.values(Surface.WaterRefractionValidationModeV2),
  "appearance.appearance.composition": Object.values(Surface.WaterSurfaceCompositionV2),
  "appearance.appearance.primaryColorClosure": Object.values(Surface.WaterSurfacePrimaryColorClosure)
};
for (const [field, values] of Object.entries({
  space: Surface.WaterSurfaceDetailSpace,
  normalConvention: Surface.WaterSurfaceNormalConvention,
  strengthMode: Surface.WaterSurfaceNormalStrengthModeV2,
  blend: Surface.WaterSurfaceDetailBlend
}))
  for (let i = 0; i < 2; i++) enumFields[`appearance.appearance.detailLayers.${i}.${field}`] = Object.values(values);

function property(path: string): string {
  const direct: Record<string, string> = {
    "appearance.appearance.depthResponse.color": "material_AppearanceV2DepthColor",
    "appearance.appearance.depthResponse.shallowColor": "material_AppearanceV2DepthShallowColor",
    "appearance.appearance.depthResponse.deepColor": "material_AppearanceV2DepthDeepColor",
    "appearance.appearance.depthResponse.distanceMeters": "material_AppearanceV2DepthDistance",
    "appearance.appearance.depthResponse.exponent": "material_AppearanceV2DepthExponent",
    "appearance.appearance.refraction.uvScale": "material_AppearanceV2RefractionUvScale",
    "appearance.appearance.detailNormalStrength": "material_AppearanceV2DetailNormalStrength",
    "appearance.appearance.macroNormalStrength": "material_AppearanceV2MacroNormalStrength"
  };
  return direct[path] ?? `material_Water_${path.replaceAll(".", "_")}`;
}

/** One native Material owns visual values and appearance policies; textures are ordinary native references. */
export function createWaterMaterialFile(
  look: WaterLookAuthoringComponents,
  profile: WaterMaterialProfile
): WaterMaterialFile {
  if (look.look.riverDrops)
    throw new TypeError("NOT_SUPPORTED: River Drops is not part of the public Water material contract.");
  const policy = look.reflectionPolicy.policy;
  const ssrEnabled =
    profile !== "ocean" &&
    (policy.preferred === "ssr" || policy.fallbacks.includes("ssr")) &&
    look.look.reflectionSampling.screenSpaceCompositeIntensity > 0;
  const material: WaterMaterialFile = {
    name: look.look.id,
    shader: WATER_BUILTIN_SHADER_NAMES[profile],
    screenSpaceReflectionIntensity: ssrEnabled ? 1 : 0,
    ...(profile !== "ocean" ? { screenSpaceReflectionBilateral: false } : {}),
    macros: [],
    shaderData: {
      material_WaterProfile: { type: "Integer", value: profiles.indexOf(profile) }
    }
  };
  materialDefinition(look, (name, type, value) => {
    if (type !== "Texture") material.shaderData[name] = { type, value };
  });
  for (const { slot } of WATER_MATERIAL_TEXTURE_SLOTS[profile])
    material.shaderData[slot] = { type: "Texture", value: null };
  return material;
}

/** Derive binding addresses and immutable field dependencies from shader-family code. */
/** @internal Shared native/file decoder implementation. */
export function materialDefinition(
  look: WaterLookAuthoringComponents,
  write?: (name: string, type: ParameterType | "Texture", value: unknown) => void,
  texturePath?: (id: string) => unknown
): Record<string, any> {
  const texture = (id: string, name: string): TextureParameter => {
    write?.(name, "Texture", texturePath?.(id));
    return { $waterTexture: name };
  };
  const visit = (value: any, path: string): any => {
    if (look.look.id === LAKE_WATER_LOOK_PRESET_ID && path === "look.foam") return value;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (typeof value.assetId === "string" && typeof value.contentHash === "string")
        return texture(value.assetId, property(path));
      const result = Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => key !== "textureAssetId" && key !== "textureContentHash")
          .map(([key, child]) => [key, key === "schemaVersion" ? child : visit(child, path ? `${path}.${key}` : key)])
      );
      if (typeof value.textureAssetId === "string")
        result.$waterSurfaceTexture = texture(value.textureAssetId, property(`${path}.texture`));
      return result;
    }
    if (path === "reflectionPolicy.policy.fallbacks")
      return {
        $waterFallbacks: [0, 1].map((index) => {
          const name = `material_WaterReflectionFallback${index}`;
          write?.(
            name,
            "Integer",
            value[index] === undefined ? -1 : enumFields["reflectionPolicy.policy.preferred"].indexOf(value[index])
          );
          return name;
        })
      };
    const options = enumFields[path];
    const visual =
      (path.startsWith("look.") ||
        path.startsWith("appearance.") ||
        path.startsWith("optics.") ||
        path.startsWith("renderState.")) &&
      !path.includes("fieldDependencies") &&
      !path.endsWith(".schemaVersion");
    let type: ParameterType | undefined;
    if (options) type = "Integer";
    else if (visual && typeof value === "number") type = "Float";
    else if (visual && typeof value === "boolean") type = "Boolean";
    else if (path.endsWith(".octaves.weights")) type = "Vector3";
    else if (
      visual &&
      Array.isArray(value) &&
      value.length >= 2 &&
      value.length <= 4 &&
      value.every((item) => typeof item === "number")
    )
      type = `Vector${value.length}` as ParameterType;
    else if (visual && typeof value === "string" && /^#[a-f\d]{6}$/i.test(value)) type = "Color";
    if (type) {
      const name = property(path);
      const entry = options
        ? options.indexOf(value)
        : type.startsWith("Vector")
          ? Object.fromEntries(
              Array.from({ length: Number(type.slice(-1)) }, (_, index) => ["xyzw"[index], value[index] ?? 0])
            )
          : type === "Color"
            ? {
                r: parseInt(value.slice(1, 3), 16) / 255,
                g: parseInt(value.slice(3, 5), 16) / 255,
                b: parseInt(value.slice(5, 7), 16) / 255,
                a: 1
              }
            : value;
      write?.(name, type, entry);
      return { $waterParameter: name, type, ...(options ? { options } : {}) } satisfies Parameter;
    }
    return Array.isArray(value) ? value.map((child, index) => visit(child, `${path}.${index}`)) : value;
  };
  return visit(look, "");
}

/** CPU-only decoding and validation of native .mat parameters, shared with Editor save/build preflight. */
export function resolveWaterMaterialFileLook(file: WaterMaterialFile): WaterLookAuthoringComponents {
  const read = (name: string, type: ParameterType) => {
    const entry = file.shaderData?.[name];
    if (!entry || entry.type !== type) throw new TypeError(`Missing Water Material ${type} parameter '${name}'.`);
    return entry.value as any;
  };
  const data = {
    getInt: (name: string) => {
      const entry = file.shaderData?.[name];
      if (name === "material_WaterRiverDrops" && !entry) return 0;
      if (entry?.type === "Boolean") {
        if (typeof entry.value !== "boolean" && entry.value !== 0 && entry.value !== 1)
          throw new TypeError(`Invalid Water Material boolean '${name}'.`);
        return Number(entry.value);
      }
      return read(name, "Integer");
    },
    getFloat: (name: string) => read(name, "Float"),
    getVector2: (name: string) => read(name, "Vector2"),
    getVector3: (name: string) => read(name, "Vector3"),
    getVector4: (name: string) => read(name, "Vector4"),
    getColor: (name: string) => {
      const value = read(name, "Color");
      if (!value || ![value.r, value.g, value.b, value.a].every(Number.isFinite))
        throw new TypeError(`Invalid Water Material color '${name}'.`);
      return new Color(value.r, value.g, value.b, value.a);
    }
  };
  const drops = data.getInt("material_WaterRiverDrops");
  const profile = resolveWaterMaterialProfile(data.getInt("material_WaterProfile"), drops);
  return decodeWaterMaterialLook(
    materialDefinition(defaultLook(profile, !!drops)),
    data as Material["shaderData"],
    WATER_MATERIAL_TEXTURE_SLOTS[profile].flatMap(({ slot }) => {
      const entry = file.shaderData[slot];
      if (!entry) return [];
      if (entry.type !== "Texture") throw new TypeError(`Water texture '${slot}' requires a Texture property.`);
      if (entry.value === null) return [];
      const reference = entry.value as { $ref?: string; url?: string; refId?: string } | undefined;
      const id = reference && (reference.$ref ?? reference.url ?? reference.refId);
      if (!id || typeof id !== "string" || !id.trim())
        throw new TypeError(`Water texture '${slot}' requires a native Texture reference or null.`);
      // Compiler validation only: preserve the ordinary asset reference. This fingerprint
      // is never persisted and is not a claim about the image's source bytes.
      return [{ slot, descriptor: { id, contentHash: hashStableValue(id).repeat(4) } }];
    })
  );
}

/** @internal Shared native/file decoder implementation. */
export function decodeWaterMaterialLook(
  source: Record<string, any>,
  data: Material["shaderData"],
  bindings: readonly { slot: string; descriptor: { id: string; contentHash: string } }[]
): WaterLookAuthoringComponents {
  const textures = new Map(bindings.map((binding) => [binding.slot, binding.descriptor]));
  const readTexture = (value: TextureParameter) => {
    const identity = textures.get(value.$waterTexture);
    return identity ? { assetId: identity.id, contentHash: identity.contentHash } : undefined;
  };
  const enumValue = (name: string, options: readonly string[]) => {
    const value = data.getInt(name);
    if (!Number.isInteger(value) || options[value] === undefined)
      throw new TypeError(`Invalid Water Material policy '${name}'.`);
    return options[value];
  };
  const visit = (value: any): any => {
    if (!value || typeof value !== "object") return value;
    if (value.$waterTexture) return readTexture(value);
    if (value.$waterFallbacks)
      return value.$waterFallbacks.flatMap((name: string) =>
        data.getInt(name) === -1 ? [] : [enumValue(name, enumFields["reflectionPolicy.policy.preferred"])]
      );
    if (value.$waterParameter) {
      const name = value.$waterParameter;
      if (value.options) return enumValue(name, value.options);
      if (["Float", "Integer", "Boolean"].includes(value.type)) {
        const number = value.type === "Float" ? data.getFloat(name) : data.getInt(name);
        if (!Number.isFinite(number)) throw new TypeError(`Missing finite Water Material parameter '${name}'.`);
        if (value.type === "Boolean" && number !== 0 && number !== 1)
          throw new TypeError(`Invalid Water Material boolean '${name}'.`);
        return value.type === "Boolean" ? Boolean(number) : number;
      }
      if (value.type === "Color") {
        const color = data.getColor(name);
        if (!(color instanceof Color)) throw new TypeError(`Missing Water Material color '${name}'.`);
        return (
          "#" +
          [color.r, color.g, color.b]
            .map((channel) =>
              Math.round(channel * 255)
                .toString(16)
                .padStart(2, "0")
            )
            .join("")
        );
      }
      const vector =
        value.type === "Vector2"
          ? data.getVector2(name)
          : value.type === "Vector3"
            ? data.getVector3(name)
            : data.getVector4(name);
      if (!vector) throw new TypeError(`Missing Water Material vector '${name}'.`);
      return Array.from({ length: Number(value.type.slice(-1)) }, (_, index) => Reflect.get(vector, "xyzw"[index]));
    }
    if (Array.isArray(value)) return value.map(visit);
    const { $waterSurfaceTexture, ...fields } = value;
    const result = Object.fromEntries(Object.entries(fields).map(([key, child]) => [key, visit(child)]));
    if (fields.weights?.$waterParameter?.endsWith("_octaves_weights")) {
      if (!Number.isInteger(result.count) || result.count < 1 || result.count > 3)
        throw new TypeError("Expected an integer octave count in [1, 3].");
      if (
        !result.weights.every((weight: unknown) => typeof weight === "number" && Number.isFinite(weight) && weight >= 0)
      )
        throw new TypeError("Expected finite non-negative octave weights.");
      result.weights = result.weights.slice(0, result.count);
    }
    if ($waterSurfaceTexture) {
      const identity = readTexture($waterSurfaceTexture);
      if (identity) {
        result.textureAssetId = identity.assetId;
        result.textureContentHash = identity.contentHash;
      } else if (fields.source !== Surface.WaterSurfaceDetailSource.NormalTexture) {
        return undefined;
      }
      // Empty normal layers retain their structural position and numeric parameters.
      // The runtime sampling enable is zero until a native texture is bound.
    }
    return result;
  };
  const result = visit(source) as WaterLookAuthoringComponents;
  if (!result.appearance.appearance.caustics) delete (result.appearance.appearance as any).caustics;
  const validation = validateWaterSurfaceAppearanceV2Asset(result.appearance.appearance);
  if (!validation.valid)
    throw new TypeError(
      validation.diagnostics.map((diagnostic) => diagnostic.message).join("; ") || "Invalid Water surface appearance."
    );
  return result;
}

const PHYSICAL_VOLUME_ONLY_PROPERTIES: ReadonlySet<string> = new Set([
  "material_Water_optics_profile_absorptionCoefficient",
  "material_Water_optics_profile_scatteringColor",
  "material_Water_optics_profile_scatteringCoefficient",
  "material_Water_optics_profile_anisotropy"
]);

/** Validator-backed ranges for Lake and River native Material controls. */
export const INLAND_WATER_MATERIAL_PROPERTY_RANGES: Readonly<
  Record<string, readonly [min: number, max: number, step: number]>
> = {
  material_AppearanceV2DepthDistance: [0.01, 1000, 0.01],
  material_AppearanceV2DepthExponent: [0.01, 32, 0.01],
  material_Water_appearance_appearance_depthResponse_colorCoefficientPerMeter: [0, 20, 0.001],
  material_Water_appearance_appearance_depthResponse_opacityCoefficientPerMeter: [0, 20, 0.001],
  material_Water_appearance_appearance_depthResponse_maximumOpacity: [0, 1, 0.001],
  material_AppearanceV2RefractionUvScale: [0, 8, 0.01],
  material_AppearanceV2MacroNormalStrength: [0, 8, 0.01],
  material_AppearanceV2DetailNormalStrength: [0, 8, 0.01],
  material_Water_appearance_appearance_flowNormalStrength: [0, 8, 0.01],
  material_Water_appearance_appearance_detailLayers_0_strength: [0.001, 4, 0.001],
  material_Water_appearance_appearance_detailLayers_1_strength: [0.001, 4, 0.001],
  material_Water_appearance_appearance_detailLayers_0_rotationDegrees: [-360, 360, 1],
  material_Water_appearance_appearance_detailLayers_1_rotationDegrees: [-360, 360, 1],
  material_Water_appearance_appearance_boundaryEffects_0_rangeMeters: [0.01, 20, 0.01],
  material_Water_appearance_appearance_boundaryEffects_0_outputs_alpha: [0, 1, 0.01],
  material_Water_appearance_appearance_boundaryEffects_0_outputs_refractionSuppression: [0, 1, 0.01],
  material_Water_appearance_appearance_boundaryEffects_1_rangeMeters: [0.01, 20, 0.01],
  material_Water_appearance_appearance_boundaryEffects_1_pattern_opacity: [0, 1, 0.001],
  material_Water_appearance_appearance_boundaryEffects_1_outputs_roughness: [0, 1, 0.01],
  material_Water_appearance_appearance_caustics_intensity: [0, 100, 0.01],
  material_Water_appearance_appearance_caustics_distortion: [-8, 8, 0.01],
  material_Water_appearance_appearance_caustics_fadeCoefficientPerMeter: [0, 100, 0.01],
  material_Water_appearance_appearance_caustics_opacityContribution: [0, 1, 0.01],
  material_Water_look_foam_intensity: [0, 8, 0.01],
  material_Water_optics_profile_roughness: [0, 1, 0.01],
  material_Water_optics_profile_reflectionIntensity: [0, MAX_WATER_REFLECTION_INTENSITY, 0.01],
  material_Water_optics_profile_refractionStrength: [0, MAX_WATER_REFRACTION_STRENGTH, 0.01],
  material_Water_optics_profile_indexOfRefraction: [1, 4, 0.001],
  material_Water_optics_profile_maximumViewDistance: [0.001, 1_000_000, 0.1],
  material_Water_optics_profile_maximumSurfaceOpticalDistance: [0.001, 1_000_000, 0.1],
  material_Water_optics_profile_scatteringCoefficient: [0, 1000, 0.01],
  material_Water_look_reflectionSampling_screenSpaceCompositeIntensity: [0, 1, 0.01],
  material_Water_look_reflectionSampling_environmentFallbackIntensity: [0, 4, 0.01],
  material_Water_look_reflectionSampling_distortionStrength: [0, 0.25, 0.001],
  material_Water_look_reflectionSampling_maximumDistortionPixels: [0, 64, 1],
  material_Water_look_reflectionSampling_edgeFadeTexels: [1, 64, 0.1],
  material_Water_look_reflectionSampling_minimumClipW: [1e-6, 1, 1e-6],
  material_Water_look_reflectionSampling_roughnessFootprintTexels: [0.5, 8, 0.1]
};

function isInlandWaterPropertyHidden(name: string, isPhysicalVolumeClosure: boolean): boolean {
  if (name === "material_WaterProfile" || name === "material_WaterRiverDrops") return true;
  if (name.startsWith("material_Water_look_oceanResponse_")) return true;
  if (!isPhysicalVolumeClosure && PHYSICAL_VOLUME_ONLY_PROPERTIES.has(name)) return true;
  return false;
}

/** Shared editing metadata for native Material consumers. No parallel Agent property catalog. */
export function waterMaterialProperties(material: WaterMaterialFile) {
  const profile = resolveWaterMaterialProfile(material.shaderData.material_WaterProfile?.value, false);
  const ocean = profile === "ocean";
  const closureIndex = material.shaderData.material_Water_appearance_appearance_primaryColorClosure?.value;
  const primaryColorClosure =
    typeof closureIndex === "number" && Number.isInteger(closureIndex)
      ? enumFields["appearance.appearance.primaryColorClosure"]?.[closureIndex]
      : undefined;
  const isPhysicalVolumeClosure = primaryColorClosure === Surface.WaterSurfacePrimaryColorClosure.PhysicalVolume;
  return Object.entries(material.shaderData).map(([name, entry]) => {
    const path = Object.keys(enumFields).find((path) => property(path) === name);
    const labels = name === "material_WaterProfile" ? profiles : path ? enumFields[path] : undefined;
    const fallback = name.startsWith("material_WaterReflectionFallback");
    const supported = (label: string) =>
      !ocean ||
      !(
        (name === "material_Water_appearance_appearance_primaryColorClosure" && label === "physical-volume") ||
        (name === "material_Water_appearance_appearance_refraction_normalSource" && label === "first-detail-layer")
      );
    const options =
      ocean && name === "material_Water_look_reflectionSampling_highFilterSampleCount"
        ? [
            { label: "1", value: 1 },
            { label: "5", value: 5 }
          ]
        : labels || fallback
          ? [
              ...(fallback ? [{ label: "None", value: -1 }] : []),
              ...(labels ?? enumFields["reflectionPolicy.policy.preferred"]).flatMap((label, value) =>
                supported(label) ? [{ label, value }] : []
              )
            ]
          : undefined;
    const presentation = ocean ? OCEAN_MATERIAL_PROPERTY_UI[name] : undefined;
    const slot = WATER_MATERIAL_TEXTURE_SLOTS[profile].find((slot) => slot.slot === name);
    const range = ocean ? OCEAN_MATERIAL_PROPERTY_RANGES[name] : INLAND_WATER_MATERIAL_PROPERTY_RANGES[name];
    const hidden = ocean
      ? OCEAN_MATERIAL_HIDDEN_PROPERTIES.includes(name)
      : !slot && isInlandWaterPropertyHidden(name, isPhysicalVolumeClosure);
    return {
      name,
      type: entry.type,
      value: structuredClone(entry.value),
      label: presentation ? `water.materialFields.${presentation[1]}` : (slot?.label ?? name),
      group: ocean ? (presentation?.[0] ?? "advanced") : slot?.group,
      hidden,
      ...(presentation?.[2] ? { showIf: presentation[2] } : {}),
      ...(options ? { options } : {}),
      ...(range ? { range } : {}),
      ...(slot ? { texture: slot } : {})
    };
  });
}

/** Standard Shader Editor.Properties metadata; enum storage is backed by ordinary int declarations. */
export function waterMaterialShaderSource(source: string, material: WaterMaterialFile): string {
  const properties: string[] = [],
    declarations: string[] = [];
  const ocean = profiles[material.shaderData.material_WaterProfile.value as number] === "ocean";
  const textureGroups = new Map<string, string[]>(
    ocean
      ? ["surface", "textures", "foam", "caustics", "shoreline", "lighting", "advanced"].map((group) => [group, []])
      : []
  );
  const groupLabels = { normal: "Normal maps", caustics: "Caustics", foam: "Foam", intersection: "Intersection" };
  for (const field of waterMaterialProperties(material)) {
    const { name } = field;
    const entry = material.shaderData[name];
    const optionLabel = (label: string) =>
      ocean ? `water.materialOptions.${label === "None" ? "none" : label}` : label;
    const type = field.range
      ? `Range(${field.range.join(", ")})`
      : field.options
        ? `Enum(${field.options.map(({ label, value }) => `${/^[0-9]+$/.test(label) ? label : optionLabel(label)}:${value}`).join(", ")})`
        : entry.type === "Texture"
          ? "Texture2D"
          : entry.type === "Integer"
            ? "Int"
            : entry.type;
    const value = entry.value as any;
    const literal =
      entry.type === "Texture"
        ? ""
        : ` = ${typeof value === "object" ? `(${Object.values(value).join(", ")})` : String(value)}`;
    const slot = WATER_MATERIAL_TEXTURE_SLOTS[profiles[material.shaderData.material_WaterProfile.value as number]].find(
      (slot) => slot.slot === name
    );
    const presentation = ocean ? OCEAN_MATERIAL_PROPERTY_UI[name] : undefined;
    const visibility = presentation?.[2] ? `[ShowIf(${presentation[2]}, true)] ` : "";
    const colorPresentation = ocean ? OCEAN_MATERIAL_PROPERTY_PRESENTATION[name] : undefined;
    const color = presentation?.[3] ? "[Color] " : colorPresentation ? `[${colorPresentation}] ` : "";
    const hidden = field.hidden ? "[Hide] " : "";
    const declaration = `${hidden}${visibility}${color}${name}("${presentation ? `water.materialFields.${presentation[1]}` : (slot?.label ?? name)}", ${type})${literal};`;
    const groupName = ocean ? (presentation?.[0] ?? "advanced") : slot?.group;
    if (groupName) {
      const group = textureGroups.get(groupName) ?? [];
      group.push(declaration);
      textureGroups.set(groupName, group);
    } else properties.push(declaration);
    if (!new RegExp(`\\b${name}\\s*(?:;|\\[)`).test(source))
      declarations.push(
        `${entry.type === "Texture" ? "sampler2D" : entry.type === "Boolean" || entry.type === "Integer" ? "int" : entry.type === "Float" ? "float" : entry.type === "Color" ? "vec4" : `vec${entry.type.slice(-1)}`} ${name};`
      );
  }
  const textureProperties = [...textureGroups]
    .map(
      ([group, entries]) =>
        `${ocean && group !== "surface" ? "Collapsible" : "Header"}("${ocean ? `water.materialGroups.${group}` : groupLabels[group as keyof typeof groupLabels]}") {\n${entries.join("\n")}\n}`
    )
    .join("\n");
  return source.replace(
    /(Shader\s+"[^"\n]+"\s*\{)/,
    `$1\n${declarations.join("\n")}\nEditor { Properties {\n${textureProperties}\n${properties.join("\n")}\n} }\n`
  );
}

/** Write supported native parameters, preserving shader and texture identity. */
export function updateWaterMaterialParameters(
  file: WaterMaterialFile,
  next: WaterLookAuthoringComponents
): WaterMaterialFile {
  const result = structuredClone(file);
  const profile = resolveWaterMaterialProfile(result.shaderData.material_WaterProfile?.value, false);
  const policy = next.reflectionPolicy.policy;
  result.screenSpaceReflectionIntensity =
    profile !== "ocean" &&
    (policy.preferred === "ssr" || policy.fallbacks.includes("ssr")) &&
    next.look.reflectionSampling.screenSpaceCompositeIntensity > 0
      ? 1
      : 0;
  if (profile !== "ocean") {
    result.screenSpaceReflectionBilateral = false;
  } else {
    delete result.screenSpaceReflectionBilateral;
  }
  materialDefinition(next, (name, type, value) => {
    if (type !== "Texture") result.shaderData[name] = { type, value };
  });
  return result;
}

/** Detached .mat defaults for Editor and standalone callers; no shaderRef; every texture slot is explicitly empty. */
export function createWaterMaterialDefaults(profile: WaterMaterialProfile, riverDrops = false): WaterMaterialFile {
  if (riverDrops) throw new TypeError("NOT_SUPPORTED: River Drops is not part of the public Water material contract.");
  if (!profiles.includes(profile)) throw new TypeError("Unsupported Water material preset.");
  return createWaterMaterialFile(defaultLook(profile, riverDrops), profile);
}
