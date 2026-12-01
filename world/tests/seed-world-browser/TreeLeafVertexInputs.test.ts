import { expect, it } from "vitest";
import type { ShaderInstruction } from "@galacean/engine-design";
import { ShaderMacroProcessor } from "../../../packages/core/src/shader/ShaderMacroProcessor";
import vegetation from "../../../packages/terrain/src/data/seed-world/public/Shader/Vegetation.shaderc?raw";

const passes: {
  name: string;
  vertexShaderInstructions: ShaderInstruction[];
  fragmentShaderInstructions: ShaderInstruction[];
}[] = JSON.parse(vegetation).subShaders[0].passes;

// Native fir foliage has full shape, UV, color, frame and variation data. The old
// shader declared both instance colors, exceeding the 16-input WebGL contract.
it.each(passes)("links framed foliage within the vertex-input budget in $name", (pass) => {
  const gl = document.createElement("canvas").getContext("webgl2")!;
  try {
    for (const normalMapped of [false, true]) {
      const macros = new Map(
        [
          "GRAPHICS_API_WEBGL2",
          "RENDERER_HAS_NORMAL",
          "RENDERER_HAS_TANGENT",
          "RENDERER_HAS_UV",
          "RENDERER_HAS_UV1",
          "RENDERER_ENABLE_VERTEXCOLOR",
          "RENDERER_ASSET_ASSEMBLY_INSTANCE",
          "RENDERER_PROCEDURAL_TREE_GPU_VARIATION",
          "RENDERER_PROCEDURAL_TREE_GPU_LEAF_FRAME",
          "MATERIAL_HAS_BASETEXTURE",
          "MATERIAL_ENABLE_WIND",
          "MATERIAL_WIND_PROCEDURAL_TREE",
          "MATERIAL_ENABLE_TRANSLUCENCY",
          "MATERIAL_VEGETATION_CLIMATE_LEAF",
          "MATERIAL_PROCEDURAL_TREE_CANOPY_OCCLUSION",
          "SCENE_SURFACE_CLIMATE_DRY"
        ].map((name) => [name, ""])
      );
      if (normalMapped) macros.set("MATERIAL_HAS_NORMALTEXTURE", "");
      const vertex = ShaderMacroProcessor.evaluate(pass.vertexShaderInstructions, macros);
      const fragment = ShaderMacroProcessor.evaluate(pass.fragmentShaderInstructions, macros);
      const declarations = vertex.match(/^in\s+\w+\s+\w+\s*;/gm) ?? [];
      expect(declarations.length).toBeLessThanOrEqual(16);
      expect(vertex).not.toMatch(/^in\s+vec4\s+ASSEMBLY_COLOR\s*;/m);
      expect(vertex).toMatch(/^in\s+vec4\s+ASSEMBLY_TREE_LEAF_COLOR\s*;/m);
      const program = gl.createProgram()!;
      const shaders: WebGLShader[] = [];
      try {
        for (const [type, source] of [
          [gl.VERTEX_SHADER, vertex],
          [gl.FRAGMENT_SHADER, fragment]
        ] as const) {
          const shader = gl.createShader(type)!;
          shaders.push(shader);
          gl.shaderSource(shader, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + source);
          gl.compileShader(shader);
          expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader) ?? "").toBe(true);
          gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? "").toBe(true);
        expect(gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES)).toBeLessThanOrEqual(16);
      } finally {
        gl.deleteProgram(program);
        shaders.forEach((shader) => gl.deleteShader(shader));
      }
    }
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
});
