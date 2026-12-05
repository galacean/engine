import { Shader, MeshRenderer, type Material, type Camera, type ShaderPass } from "@galacean/engine";
import type {
  RuntimePickBatch,
  RuntimePickSource,
  RuntimePickVisitor
} from "@galacean/engine-project/rendering/runtime-pick-source";
import type { RuntimeSceneInspection } from "./runtime-scene-inspection";

export type StandardMeshPickMode = "standard" | "vertex-alpha";
export const WORLD_PICK_MACRO = "RENDERER_WORLD_PICK";

const BUILTIN_STANDARD_MESH_PICK_MODES = new Map<string, StandardMeshPickMode>([
  ["Unlit", "standard"],
  ["PBR", "vertex-alpha"],
  ["BlinnPhong", "vertex-alpha"]
]);

function forwardPasses(shader: Shader): ShaderPass[] {
  return shader.subShaders.flatMap((sub) =>
    sub.passes.filter((pass) => (pass.getTagValue("pipelineStage") ?? "Forward") === "Forward")
  );
}

export function hasNativePickPass(pass: ShaderPass): boolean {
  const contains = (value: unknown): boolean =>
    value === WORLD_PICK_MACRO || (Array.isArray(value) && value.some(contains));
  return contains(pass._fragmentShaderInstructions);
}

function hasSingleIdentityNativePick(shader: Shader): boolean {
  const passes = forwardPasses(shader);
  // A native macro may encode packed instance IDs. Only opt in single-identity draws here.
  return (
    passes.length > 0 &&
    passes.every((pass) => pass.getTagValue("runtimeMeshPick") === "native" && hasNativePickPass(pass))
  );
}

/**
 * Custom Forward passes can opt into the standard mesh vertex and alpha-cutoff pipeline.
 * All Forward passes must agree because replacement swaps the material's entire shader.
 */
export function standardMeshPickMode(shader: Shader | null | undefined): StandardMeshPickMode | null {
  if (!shader) return null;
  if (shader.name.startsWith("RuntimeMeshPick_")) {
    return shader.name === "RuntimeMeshPick_VertexAlpha" ? "vertex-alpha" : "standard";
  }
  const builtin = BUILTIN_STANDARD_MESH_PICK_MODES.get(shader.name);
  if (builtin && shader === Shader.find(shader.name)) return builtin;
  const passes = forwardPasses(shader);
  const mode = passes[0]?.getTagValue("runtimeMeshPick");
  if (mode !== "standard" && mode !== "vertex-alpha") return null;
  return passes.every((pass) => pass.getTagValue("runtimeMeshPick") === mode && !hasNativePickPass(pass)) ? mode : null;
}

export function meshPickShader(original: Shader): Shader {
  if (original.name.startsWith("RuntimeMeshPick_")) return original;
  const mode = standardMeshPickMode(original) ?? (original.name === "Unlit" ? "standard" : "vertex-alpha");
  const useVertexAlpha = mode === "vertex-alpha";
  const name = useVertexAlpha ? "RuntimeMeshPick_VertexAlpha" : "RuntimeMeshPick_Standard";
  const vertexColorVarying = !useVertexAlpha
    ? ""
    : `
            #if defined(MATERIAL_IS_ALPHA_CUTOFF) && defined(RENDERER_ENABLE_VERTEXCOLOR)
              float vertexAlpha;
            #endif`;
  const vertexColorAssign = !useVertexAlpha
    ? ""
    : `
            #if defined(MATERIAL_IS_ALPHA_CUTOFF) && defined(RENDERER_ENABLE_VERTEXCOLOR)
              v.vertexAlpha = attr.COLOR_0.a;
            #endif`;
  const vertexColorMul = !useVertexAlpha
    ? ""
    : `
              #ifdef RENDERER_ENABLE_VERTEXCOLOR
                alpha *= v.vertexAlpha;
              #endif`;
  return (
    Shader.find(name) ??
    Shader.create(`
    Shader "${name}" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          CullMode rasterStateCullMode;
          CompareFunction material_WorldPickDepthCompare;
          DepthState = { WriteEnabled = true; CompareFunction = material_WorldPickDepthCompare; }
          RasterState = { CullMode = rasterStateCullMode; }
          BlendState = { Enabled = false; }
          VertexShader = MeshPickVertex;
          FragmentShader = MeshPickFragment;
          #include "ShaderLibrary/Common/Common.glsl"
          #include "ShaderLibrary/Common/Transform.glsl"
          #include "ShaderLibrary/Common/Attributes.glsl"
          #include "ShaderLibrary/Skin/Skin.glsl"
          #include "ShaderLibrary/Skin/BlendShape.glsl"
          #ifdef MATERIAL_IS_ALPHA_CUTOFF
            vec4 material_TilingOffset;
            vec4 material_BaseColor;
            float material_AlphaCutoff;
            #ifdef MATERIAL_HAS_BASETEXTURE
              sampler2D material_BaseTexture;
            #endif
          #endif
          float renderer_WorldPickBase;
          struct MeshPickVaryings {
            vec2 uv;
            ${vertexColorVarying}
          };
          MeshPickVaryings MeshPickVertex(Attributes attr) {
            MeshPickVaryings v;
            vec4 position = vec4(attr.POSITION, 1.0);
            #ifdef RENDERER_HAS_BLENDSHAPE
              #ifdef RENDERER_HAS_NORMAL
                vec3 normal = vec3(attr.NORMAL);
                #ifdef RENDERER_HAS_TANGENT
                  vec4 tangent = vec4(attr.TANGENT);
                #endif
              #endif
              calculateBlendShape(attr, position
                #ifdef RENDERER_HAS_NORMAL
                  , normal
                  #ifdef RENDERER_HAS_TANGENT
                    , tangent
                  #endif
                #endif
              );
            #endif
            #ifdef RENDERER_HAS_SKIN
              mat4 skinMatrix = getSkinMatrix(attr);
              position = skinMatrix * position;
            #endif
            #ifdef MATERIAL_IS_ALPHA_CUTOFF
              vec2 uv = vec2(0.0);
              #ifdef RENDERER_HAS_UV
                uv = attr.TEXCOORD_0;
              #endif
              #ifdef MATERIAL_NEED_TILING_OFFSET
                uv = uv * material_TilingOffset.xy + material_TilingOffset.zw;
              #endif
              v.uv = uv;
              ${vertexColorAssign}
            #else
              v.uv = vec2(0.0);
            #endif
            gl_Position = renderer_MVPMat * position;
            return v;
          }
          void MeshPickFragment(MeshPickVaryings v) {
            // Same animated vertex path and alpha coverage as the visible mesh without PBR lighting/fog/shadow macros.
            #ifdef MATERIAL_IS_ALPHA_CUTOFF
              float alpha = material_BaseColor.a;
              #ifdef MATERIAL_HAS_BASETEXTURE
                alpha *= texture2D(material_BaseTexture, v.uv).a;
              #endif
              ${vertexColorMul}
              if (alpha < material_AlphaCutoff) discard;
            #endif
            float id = floor(renderer_WorldPickBase + 0.5);
            #ifdef RENDERER_WORLD_PICK_DEPTH
              id = floor(gl_FragCoord.z * 16777215.0 + 0.5);
            #endif
            gl_FragColor = vec4(mod(id, 256.0), mod(floor(id / 256.0), 256.0), floor(id / 65536.0), 255.0) / 255.0;
          }
        }
      }
    }
  `)
  );
}

/** Borrow rigid mesh materials during the synchronous pick. Slots with a native pick path keep their deformation and cutout. */
export class MeshPickBatch implements RuntimePickBatch {
  readonly count = 1;
  private saved: { material: Material; shader: Shader }[] = [];
  constructor(
    readonly renderer: MeshRenderer,
    private readonly id?: string,
    private readonly hasNativePick?: (material: Material) => boolean
  ) {}
  resolve(): string | undefined {
    return this.id;
  }
  prepare(): void {
    for (const material of this.renderer.getMaterials()) {
      if (!material || this.hasNativePick?.(material) || forwardPasses(material.shader).some(hasNativePickPass))
        continue;
      this.saved.push({ material, shader: material.shader });
      material.shader = meshPickShader(material.shader);
    }
  }
  restore(): void {
    for (let i = this.saved.length - 1; i >= 0; i--) this.saved[i]!.material.shader = this.saved[i]!.shader;
    this.saved.length = 0;
  }
}

/** Built-in mesh deformation supports rigid, skinned and blend-shape meshes without domain registration.
 * Custom geometry/coverage and packed instance layouts belong to the draw producer's common port. */
export class RuntimeMeshPickSource {
  private readonly meshes = new WeakMap<MeshRenderer, MeshPickBatch>();
  constructor(
    private readonly camera: Camera,
    private readonly inspection: RuntimeSceneInspection,
    private readonly custom: RuntimePickSource
  ) {}
  visit(visitor: RuntimePickVisitor): void {
    const seen = new Set<MeshRenderer>();
    this.custom((batch) => {
      seen.add(batch.renderer);
      visitor(batch);
    });
    for (const root of this.camera.scene!.rootEntities) {
      for (const renderer of root.getComponentsIncludeChildren(MeshRenderer, [])) {
        if (
          seen.has(renderer) ||
          renderer.destroyed ||
          renderer.pendingDestroy ||
          renderer.entity.pendingDestroy ||
          !renderer.enabled ||
          !renderer.entity.isActiveInHierarchy ||
          !renderer.mesh
        )
          continue;
        if (
          !renderer
            .getMaterials()
            .every(
              (material) =>
                !material ||
                standardMeshPickMode(material.shader) !== null ||
                hasSingleIdentityNativePick(material.shader)
            )
        )
          continue;
        if ("instanceCount" in renderer.mesh && Number(renderer.mesh.instanceCount) > 1) continue;
        let batch = this.meshes.get(renderer);
        if (!batch) {
          this.inspection.id(renderer);
          batch = new MeshPickBatch(renderer);
          this.meshes.set(renderer, batch);
        }
        visitor(batch);
      }
    }
  }
}
