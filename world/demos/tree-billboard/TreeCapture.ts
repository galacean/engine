import { Color, type Entity, Material, MeshRenderer, Shader, ShaderFactory, Vector3, Vector4 } from "@galacean/engine";
import type { TreeColors } from "./TreeColors";
import vegetationSource from "@galacean/engine-terrain/shaders/Vegetation.shader?raw";
import surfaceSource from "@galacean/engine-terrain/shaders/Surface.shader?raw";
import packedData from "./ImpostorData.glsl?raw";
import lighting from "./TreeLighting.glsl?raw";
const includeSources = import.meta.glob("../../../packages/terrain/src/shaders/**/*.glsl", { eager: true, as: "raw" });

export function registerTreeLightingIncludes() {
  for (const [path, source] of Object.entries(includeSources)) {
    const include = path.split("/shaders/")[1];
    if (!ShaderFactory.includeMap[include]) ShaderFactory.registerInclude(include, source);
  }
  for (const [include, source] of Object.entries({
    "TreeLab/ImpostorData.glsl": packedData,
    "TreeLab/Lighting.glsl": lighting
  }))
    if (!ShaderFactory.includeMap[include]) ShaderFactory.registerInclude(include, source);
}

function captureShader(kind: "Vegetation" | "Surface", originalSource: string) {
  const name = `TreeLab/${kind}Capture`;
  const existing = Shader.find(name);
  if (existing) return existing;
  registerTreeLightingIncludes();
  // Reuse the production vertex transforms, material normals, and alpha rejection.
  // Only the final outputs change, so all maps describe the same visible surface.
  const output = "gl_FragColor = color;";
  if (!originalSource.includes(output)) throw new Error(`${kind} capture output changed`);
  const source = originalSource
    .replace(`Shader "Terrain/${kind}"`, `Shader "${name}"`)
    .replace(
      `void ${kind}Fragment(Varyings varyings)`,
      `
      ${packedData}
      vec4 camera_CaptureCenterSize;
      vec3 camera_CaptureDirection;
      float camera_CaptureDisplay;
      void ${kind}Fragment(Varyings varyings)`
    )
    .replace(
      output,
      `
      vec3 captureNormal = normalize(surfaceData.normal);
      vec2 encodedNormal = impostorEncodeNormal(captureNormal);
      float captureDepth = dot(varyings.positionWS - camera_CaptureCenterSize.xyz,
        camera_CaptureDirection) / camera_CaptureCenterSize.w + 0.5;
      // Albedo is independent of the capture light and view. Canopy visibility
      // uses B; RG stores the normal and A retains depth. Leaf weight is
      // independent so mip/bilinear filtering keeps both quantities linear.
      color = vec4(surfaceData.albedoColor, 1.0);
      if (camera_CaptureDisplay > 1.5) color.rgb = vec3(captureDepth);
      else if (camera_CaptureDisplay > 0.5) color.rgb = captureNormal * 0.5 + 0.5;
      gl_FragData[0] = color;
      gl_FragData[1] = vec4(encodedNormal, surfaceData.ambientOcclusion, captureDepth);
      gl_FragData[2] = vec4(${kind === "Vegetation" ? "1.0" : "0.0"});`
    )
    .replaceAll("gl_FragColor", "gl_FragData[0]");
  return Shader.create(source);
}

export function configureTreeLighting(material: Material, source: Material, leaf: boolean) {
  const data = material.shaderData;
  const properties = source.shaderData;
  data.setVector4(
    leaf ? "material_LeafSurface" : "material_BarkSurface",
    new Vector4(
      leaf ? 0 : (properties.getFloat("material_Metallic") ?? 0),
      leaf ? 0.15 : (properties.getFloat("material_Smoothness") ?? 0),
      1,
      1.5
    )
  );
  if (!leaf) return;
  for (const name of [
    "MATERIAL_VEGETATION_CLIMATE_LEAF",
    "MATERIAL_PROCEDURAL_TREE_CANOPY_OCCLUSION",
    "MATERIAL_ENABLE_TRANSLUCENCY"
  ]) {
    if (properties.getMacros().some((macro) => macro.name === name)) data.enableMacro(name);
    else data.disableMacro(name);
  }
  for (const suffix of [
    "Intensity",
    "BacklightThreshold",
    "NormalWrap",
    "EnergyScale",
    "AOInfluence",
    "NormalDistortion",
    "Scattering",
    "Direct",
    "Ambient",
    "ShadowStrength"
  ]) {
    const name = `material_Translucency${suffix}`;
    data.setFloat(name, properties.getFloat(name) ?? 0);
  }
  if (!properties.getMacros().some((macro) => macro.name === "MATERIAL_ENABLE_TRANSLUCENCY"))
    data.setFloat("material_TranslucencyIntensity", 0);
  for (const name of ["material_TranslucencyColor", "material_ProceduralTreeCanopyOcclusionColor"]) {
    const color = properties.getColor(name);
    if (color) data.setColor(name, color);
  }
  const snow = properties.getVector4("material_SnowResponse");
  data.setVector4("material_SnowResponse", snow ?? new Vector4(0, 0, 1, 0));
}

export function initializeTreeLighting(material: Material, centerY: number) {
  const data = material.shaderData;
  data.setFloat("material_CaptureCenterY", centerY);
  data.setVector4("material_BarkSurface", new Vector4(0, 0, 1, 1.5));
  data.setVector4("material_LeafSurface", new Vector4(0, 0, 1, 1.5));
  data.setColor("material_ProceduralTreeCanopyOcclusionColor", new Color(1, 1, 1, 1));
  setTreeColors(material, { foliage: [1, 1, 1], bark: [1, 1, 1] });
}

export function setTreeColors(material: Material, colors: TreeColors) {
  material.shaderData.setVector3("material_FoliageColor", new Vector3(...colors.foliage));
  material.shaderData.setVector3("material_BarkColor", new Vector3(...colors.bark));
}

/** Compile out disabled capture values in both the visible and shadow passes. */
export function setTreeCaptureUsage(material: Material, normals: boolean, depth: boolean) {
  for (const [macro, enabled] of [
    ["TREE_CAPTURE_NO_NORMALS", normals],
    ["TREE_CAPTURE_NO_DEPTH", depth]
  ] as const) {
    if (enabled) material.shaderData.disableMacro(macro);
    else material.shaderData.enableMacro(macro);
  }
}

/** Keep capture geometry, alpha rejection and physical material settings shared by both representations. */
export function createTreeCapture(owner: Entity, destination: Material) {
  const captures = new Map([
    ["Terrain/Vegetation", captureShader("Vegetation", vegetationSource)],
    ["Terrain/Surface", captureShader("Surface", surfaceSource)]
  ]);
  function useCaptureMaterials() {
    const originals = new Map<Material, Shader>();
    const renderers = owner.getComponentsIncludeChildren(MeshRenderer, []);
    const visibleMaterials = new Set(
      renderers
        .filter((renderer) => renderer.enabled && renderer.entity.isActiveInHierarchy)
        .flatMap((renderer) => renderer.getMaterials())
    );
    for (const renderer of renderers) {
      for (const material of renderer.getMaterials()) {
        if (!material || originals.has(material)) continue;
        const capture = captures.get(material.shader.name);
        if (!capture) continue;
        if (visibleMaterials.has(material))
          configureTreeLighting(destination, material, material.shader.name === "Terrain/Vegetation");
        originals.set(material, material.shader);
        material.shader = capture;
      }
    }
    return () => {
      for (const [material, shader] of originals) material.shader = shader;
    };
  }
  return useCaptureMaterials;
}
