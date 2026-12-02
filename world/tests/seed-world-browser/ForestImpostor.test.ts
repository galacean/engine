import { expect, it } from "vitest";
import { ShaderLanguage } from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { ShaderMacroProcessor } from "../../../packages/core/src/shader/ShaderMacroProcessor";
import packedData from "../../demos/tree-billboard/ImpostorData.glsl?raw";
import lighting from "../../demos/tree-billboard/TreeLighting.glsl?raw";
import billboard from "../../demos/tree-billboard/Billboard.glsl?raw";
import source from "../../demos/tree-billboard/Octahedral.glsl?raw";
import {
  captureDirection,
  captureTile,
  isCaptureView,
  neighboringViews,
  octahedralLayout,
  OCTAHEDRAL_GRID_SIZES,
  type Direction
} from "../../demos/tree-billboard/OctahedralViews";

import { billboardView } from "../../demos/tree-billboard/BillboardViews";

const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const includes = {
  ...Object.fromEntries(
    Object.entries(
      import.meta.glob("../../../packages/shader/src/ShaderLibrary/**/*.glsl", { eager: true, as: "raw" })
    ).map(([path, value]) => ["ShaderLibrary/" + path.split("/ShaderLibrary/")[1], value])
  ),
  ...Object.fromEntries(
    Object.entries(import.meta.glob("../../../packages/terrain/src/shaders/**/*.glsl", { eager: true, as: "raw" })).map(
      ([path, value]) => [path.split("/shaders/")[1], value]
    )
  ),
  "TreeLab/ImpostorData.glsl": packedData,
  "TreeLab/Lighting.glsl": lighting
};

it.each(OCTAHEDRAL_GRID_SIZES.flatMap((axis) => [false, true].map((shadow) => ({ axis, shadow }))))(
  "selects $axis-wide hemisphere views per transformed tree (shadow=$shadow)",
  ({ axis, shadow }) => {
    const compiler = new ShaderCompiler();
    compiler._setIncludeMap(includes);
    const generated = compiler._parseShaderPass(source, "vert", "frag", ShaderLanguage.GLSLES300)!;
    expect(generated).toBeDefined();
    const macros = new Map([
      ["GRAPHICS_API_WEBGL2", ""],
      ["OCTAHEDRAL_FOREST", ""]
    ]);
    if (shadow) macros.set("OCTAHEDRAL_SHADOW", "");
    const vertex = ShaderMacroProcessor.evaluate(generated.vertexShaderInstructions!, macros);
    const fragment = ShaderMacroProcessor.evaluate(generated.fragmentShaderInstructions!, macros);
    const outputs = [...vertex.matchAll(/\bout\s+vec3\s+(\w+)\s*;/g)].map((m) => m[1]);
    const frames = [0, 1, 2].map((i) => outputs.find((name) => name.endsWith(`view${i}`))!);
    expect(frames.every(Boolean), vertex).toBe(true);
    const gl = document.createElement("canvas").getContext("webgl2")!;
    const program = gl.createProgram()!;
    try {
      for (const [type, code] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment]
      ]) {
        const shader = gl.createShader(type as number)!;
        gl.shaderSource(shader, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + code);
        gl.compileShader(shader);
        expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader) ?? "").toBe(true);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.transformFeedbackVaryings(program, ["gl_Position", ...frames], gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(program);
      expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? "").toBe(true);
      expect(gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES)).toBeLessThanOrEqual(16);
      gl.useProgram(program);
      const uniform = (name: string) => gl.getUniformLocation(program, name);
      const attribute = (name: string, x: number, y: number, z: number, w = 1) => {
        const index = gl.getAttribLocation(program, name);
        if (index >= 0) gl.vertexAttrib4f(index, x, y, z, w);
      };
      gl.bindVertexArray(gl.createVertexArray());
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0]), gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, "POSITION");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
      gl.uniformMatrix4fv(uniform("camera_VPMat"), false, identity);
      gl.uniform4f(uniform("material_Atlas"), axis, 128, 20, 1);
      const result = gl.createBuffer();
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, result);
      gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 13 * 4, gl.STREAM_READ);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, result);
      gl.enable(gl.RASTERIZER_DISCARD);
      const center = [23, 7, -41];
      const scale = [0.7, 1.3, 0.7];
      attribute("ASSEMBLY_POSITION", ...(center as [number, number, number]));
      attribute("ASSEMBLY_SCALE", ...(scale as [number, number, number]));
      for (const yaw of [0, 0.9, 3, 5.2]) {
        attribute("ASSEMBLY_ROTATION", 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
        for (const elevation of [-0.2, 0, 0.4, 1.3]) {
          for (const heading of [0, 0.7, 1.57, 3.14, 4.7, 6.283]) {
            const world = [
              Math.sin(heading) * Math.cos(elevation),
              Math.sin(elevation),
              Math.cos(heading) * Math.cos(elevation)
            ];
            gl.uniform3f(
              uniform("camera_Position"),
              ...(world.map((v, i) => center[i] + v * 60) as [number, number, number])
            );
            gl.uniform3f(uniform("material_Sun"), ...(world as [number, number, number]));
            const local: Direction = [
              (Math.cos(yaw) * world[0] - Math.sin(yaw) * world[2]) / scale[0],
              world[1] / scale[1],
              (Math.sin(yaw) * world[0] + Math.cos(yaw) * world[2]) / scale[2]
            ];
            gl.beginTransformFeedback(gl.POINTS);
            gl.drawArrays(gl.POINTS, 0, 1);
            gl.endTransformFeedback();
            const values = new Float32Array(13);
            gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, values);
            center.forEach((value, i) => expect(values[i]).toBeCloseTo(value, 4));
            const actual = new Map<number, number>();
            for (let i = 4; i < 13; i += 3) {
              expect(isCaptureView(Math.round(values[i]), Math.round(values[i + 1]), axis)).toBe(true);
              const key = Math.round(values[i + 1]) * axis + Math.round(values[i]);
              actual.set(key, (actual.get(key) ?? 0) + values[i + 2]);
            }
            const expected = new Map<number, number>();
            for (const [x, y, weight] of neighboringViews(local, axis))
              expected.set(y * axis + x, (expected.get(y * axis + x) ?? 0) + weight);
            for (const key of new Set([...actual.keys(), ...expected.keys()])) {
              expect(actual.get(key) ?? 0).toBeCloseTo(expected.get(key) ?? 0, 4);
            }
          }
        }
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
);

function pixelProgram(macros: Map<string, string>, probeSource: string, shaderSource = source) {
  const compiler = new ShaderCompiler();
  compiler._setIncludeMap(includes);
  const probe = probeSource
    .replaceAll("uniform ", "")
    .replaceAll("output_color", "gl_FragColor")
    .replace(/void\s+main\s*\(/, "void impostorProbe(");
  const generated = compiler._parseShaderPass(shaderSource + probe, "vert", "impostorProbe", ShaderLanguage.GLSLES300)!;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext("webgl2")!;
  const program = gl.createProgram()!;
  const vertex = ShaderMacroProcessor.evaluate(generated.vertexShaderInstructions!, new Map(macros));
  const fragment = ShaderMacroProcessor.evaluate(generated.fragmentShaderInstructions!, macros);
  for (const [type, code] of [
    [
      gl.VERTEX_SHADER,
      vertex.replace(/void\s+main\s*\(/, "void cardVertex(") +
        "void main(){gl_Position=vec4(0,0,0,1);gl_PointSize=1.0;}"
    ],
    [gl.FRAGMENT_SHADER, fragment]
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + code);
    gl.compileShader(shader);
    expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader) ?? "").toBe(true);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? "").toBe(true);
  gl.useProgram(program);
  return {
    gl,
    uniform: (name: string) => gl.getUniformLocation(program, name),
    sample() {
      gl.drawArrays(gl.POINTS, 0, 1);
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      expect(gl.getError()).toBe(gl.NO_ERROR);
      return Array.from(pixel, (v) => v / 255);
    }
  };
}

it.each(OCTAHEDRAL_GRID_SIZES)("samples the packed half-grid atlas and capture directions for %i × %i", (axis) => {
  const { gl, uniform, sample } = pixelProgram(
    new Map([["GRAPHICS_API_WEBGL2", ""]]),
    `
    uniform vec3 probe;
    void main() {
      if (probe.z > 0.5) output_color = vec4(octahedralDirection(probe.xy) * 0.5 + 0.5, 1.0);
      else output_color = textureLod(material_ColorAtlas, atlasUV(vec2(0.5), probe.xy, 0.0), 0.0);
    }`
  );
  try {
    const { columns, rows } = octahedralLayout(axis);
    const pixels = new Uint8Array(columns * rows * 4);
    for (let y = 0; y < axis; y++) {
      for (let x = 0; x < axis; x++) {
        if (!isCaptureView(x, y, axis)) continue;
        const [column, row] = captureTile(x, y, axis);
        const index = row * columns + column;
        pixels.set([index + 1, x * 20, y * 20, 255], index * 4);
      }
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, columns, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.uniform1i(uniform("material_ColorAtlas"), 0);
    gl.uniform4f(uniform("material_Atlas"), axis, 1, 20, 1);
    for (let y = 0; y < axis; y++) {
      for (let x = 0; x < axis; x++) {
        if (!isCaptureView(x, y, axis)) continue;
        gl.uniform3f(uniform("probe"), x, y, 0);
        const [column, row] = captureTile(x, y, axis);
        expect(sample().map((v) => Math.round(v * 255))).toEqual([row * columns + column + 1, x * 20, y * 20, 255]);
        gl.uniform3f(uniform("probe"), x, y, 1);
        const actual = sample();
        captureDirection(x, y, axis).forEach((v, i) => expect(actual[i]).toBeCloseTo(v * 0.5 + 0.5, 2));
      }
    }
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
});

it("keeps zero-weight horizon captures finite at a straight-down view", () => {
  const { gl, uniform, sample } = pixelProgram(
    new Map([["GRAPHICS_API_WEBGL2", ""]]),
    `
    void main() {
      Capture c = sampleCapture(vec3(1.0, 3.0, 0.0), vec3(0.0), vec3(0.0, -1.0, 0.0), vec3(0.0));
      bool finite = !any(isnan(c.color)) && !any(isnan(c.normal)) && !isnan(c.rayDistance) && !isinf(c.rayDistance);
      output_color = finite ? vec4(0.0, 1.0, 0.0, 1.0) : vec4(1.0, 0.0, 0.0, 1.0);
    }`
  );
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.uniform4f(uniform("material_Atlas"), 4, 1, 20, 1);
    expect(sample()).toEqual([0, 1, 0, 1]);
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
});

it.each(["octahedral", "billboard"].flatMap((kind) => [0, 1, 2, 4].map((cascades) => ({ kind, cascades }))))(
  "$kind relights normals and retains canopy/scene shadows with $cascades cascades",
  ({ kind, cascades }) => {
    const macros = new Map([
      ["GRAPHICS_API_WEBGL2", ""],
      [kind === "billboard" ? "BILLBOARD_FOREST" : "OCTAHEDRAL_FOREST", ""],
      ["SCENE_DIRECT_LIGHT_COUNT", "1"],
      ["MATERIAL_ENABLE_TRANSLUCENCY", ""],
      ["MATERIAL_VEGETATION_CLIMATE_LEAF", ""],
      ["MATERIAL_PROCEDURAL_TREE_CANOPY_OCCLUSION", ""]
    ]);
    if (cascades) {
      macros.set("RENDERER_IS_RECEIVE_SHADOWS", "");
      macros.set("SCENE_SHADOW_TYPE", "2");
      macros.set("SCENE_SHADOW_CASCADED_COUNT", String(cascades));
    }
    const { gl, uniform, sample } = pixelProgram(
      macros,
      `
    uniform vec4 probe;
    uniform vec3 probeNormal;
    void main() {
      Varyings v;
      v.positionWS=vec3(0.0); v.positionCS=vec4(0,0,0,1);
      v.scale=vec3(0.7,1.3,0.7); v.yaw=vec2(sin(probe.y),cos(probe.y));
      ${cascades === 1 ? "v.shadowCoord=vec3(0.5);" : ""}
      vec3 normal=${kind === "billboard" ? "billboardWorldNormal(probeNormal,v)" : "normalize(toWorld(probeNormal/(v.scale*v.scale),v))"};
      output_color=vec4(lightImpostor(v,vec3(1),normal,probe.x,1.0,1.0),1);
    }`,
      kind === "billboard" ? billboard : source
    );
    try {
      gl.uniform4i(uniform("renderer_Layer"), 1, 0, 0, 0);
      gl.uniform2i(uniform("scene_DirectLightCullingMask[0]"), 1, 0);
      gl.uniform3f(uniform("scene_DirectLightColor[0]"), 1, 1, 1);
      gl.uniform3f(uniform("scene_DirectLightDirection[0]"), 0, -1, 0);
      gl.uniform3f(uniform("camera_Position"), 0, 10, 10);
      gl.uniform4f(uniform("material_LeafSurface"), 0, 0, 0, 1.5);
      gl.uniform4f(uniform("material_BarkSurface"), 0, 0, 0, 1.5);
      gl.uniform4f(uniform("material_ProceduralTreeCanopyOcclusionColor"), 1, 1, 1, 1);
      gl.uniform4f(uniform("material_SnowResponse"), 0, 0, 1, 0);
      gl.uniform3f(uniform("probeNormal"), 0, 1, 0);
      gl.uniform4f(uniform("probe"), 1, 0, 0, 0);
      function shadowDepth(value: number) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.DEPTH_COMPONENT32F,
          1,
          1,
          0,
          gl.DEPTH_COMPONENT,
          gl.FLOAT,
          new Float32Array([value])
        );
      }
      if (cascades) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        shadowDepth(1);
        gl.uniform1i(uniform("scene_ShadowMap"), 0);
        gl.uniform4f(uniform("scene_ShadowMapSize"), 1, 1, 1, 1);
        gl.uniform4f(uniform("scene_ShadowInfo"), 1, 0, 0, 0);
        for (let i = 0; i < cascades; i++) {
          gl.uniform4f(uniform(`scene_ShadowSplitSpheres[${i}]`), 0, 0, 0, 1000000);
          const matrix = identity.slice();
          matrix[12] = matrix[13] = matrix[14] = 0.5;
          gl.uniformMatrix4fv(uniform(`scene_ShadowMatrices[${i}]`), false, matrix);
        }
      }
      const lit = sample()[0];
      expect(lit).toBeGreaterThan(0.25);
      gl.uniform4f(uniform("probe"), 0.25, 0, 0, 0);
      expect(sample()[0] / lit).toBeCloseTo(0.25, 1);
      gl.uniform4f(uniform("probe"), 1, 0, 0, 0);
      gl.uniform3f(uniform("scene_DirectLightDirection[0]"), 0, 1, 0);
      expect(sample()[0]).toBeLessThan(0.01);
      gl.uniform3f(uniform("scene_DirectLightDirection[0]"), -1, 0, 0);
      gl.uniform3f(uniform("probeNormal"), 1, 0, 0);
      expect(sample()[0]).toBeCloseTo(lit, 2);
      gl.uniform3f(uniform("camera_Position"), 10, 0, -10);
      expect(sample()[0]).toBeCloseTo(lit, 2);
      gl.uniform4f(uniform("probe"), 1, Math.PI, 0, 0);
      expect(sample()[0]).toBeLessThan(0.01);
      if (cascades) {
        gl.uniform4f(uniform("probe"), 1, 0, 0, 0);
        shadowDepth(0);
        expect(sample()[0]).toBeLessThan(0.01);
      }
    } finally {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
);

it("retains normal precision with RGBA8 surface data", () => {
  const { gl, uniform, sample } = pixelProgram(
    new Map([["GRAPHICS_API_WEBGL2", ""]]),
    `
    uniform vec3 probeNormal; uniform vec2 probe;
    void main(){
      vec2 encoded=impostorEncodeNormal(normalize(probeNormal));
      vec3 normal=impostorDecodeNormal(floor(encoded*255.0+0.5)/255.0);
      output_color=vec4(normal*0.5+0.5,1.0);
    }`
  );
  try {
    for (const direction of [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
      [1, -2, -3]
    ]) {
      gl.uniform3f(uniform("probeNormal"), ...(direction as [number, number, number]));
      const pixel = sample();
      direction.forEach((v, i) => expect(pixel[i]).toBeCloseTo((v / Math.hypot(...direction)) * 0.5 + 0.5, 1));
    }
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
});

it.each([false, true].flatMap((instanced) => [false, true].map((shadow) => ({ instanced, shadow }))))(
  "faces the viewport or sun with one card and selects one of nine captures (instanced=$instanced, shadow=$shadow)",
  ({ instanced, shadow }) => {
    const compiler = new ShaderCompiler();
    compiler._setIncludeMap(includes);
    const generated = compiler._parseShaderPass(billboard, "vert", "frag", ShaderLanguage.GLSLES300)!;
    expect(generated).toBeDefined();
    const macros = new Map([["GRAPHICS_API_WEBGL2", ""]]);
    if (instanced) macros.set("BILLBOARD_FOREST", "");
    if (shadow) macros.set("BILLBOARD_SHADOW", "");
    const vertex = ShaderMacroProcessor.evaluate(generated.vertexShaderInstructions!, macros);
    const fragment = ShaderMacroProcessor.evaluate(generated.fragmentShaderInstructions!, macros);
    const tile = [...vertex.matchAll(/\bout\s+vec2\s+(\w+)\s*;/g)]
      .map((m) => m[1])
      .find((name) => name.endsWith("tile"))!;
    expect(tile).toBeDefined();
    const gl = document.createElement("canvas").getContext("webgl2")!;
    const program = gl.createProgram()!;
    try {
      for (const [type, code] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment]
      ]) {
        const shader = gl.createShader(type as number)!;
        gl.shaderSource(shader, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + code);
        gl.compileShader(shader);
        expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader) ?? "").toBe(true);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.transformFeedbackVaryings(program, ["gl_Position", tile], gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(program);
      expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? "").toBe(true);
      expect(gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES)).toBeLessThanOrEqual(16);
      gl.useProgram(program);
      const uniform = (name: string) => gl.getUniformLocation(program, name);
      const attribute = (name: string, x: number, y: number, z: number, w = 1) => {
        const index = gl.getAttribLocation(program, name);
        if (index >= 0) gl.vertexAttrib4f(index, x, y, z, w);
      };
      gl.bindVertexArray(gl.createVertexArray());
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-2, -3, 0, 2, -3, 0, 2, 3, 0, -2, 3, 0]), gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, "POSITION");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
      gl.uniformMatrix4fv(uniform("camera_VPMat"), false, identity);
      gl.uniform4f(uniform("material_Atlas"), 3, 3, 256, 20);
      const result = gl.createBuffer();
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, result);
      gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 24 * 4, gl.STREAM_READ);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, result);
      gl.enable(gl.RASTERIZER_DISCARD);
      const center = [23, 7, -41];
      const scale = instanced ? [0.7, 1.3, 0.7] : [1, 1, 1];
      gl.uniform3f(uniform("material_Center"), ...(center as [number, number, number]));
      attribute("ASSEMBLY_POSITION", ...(center as [number, number, number]));
      attribute("ASSEMBLY_SCALE", ...(scale as [number, number, number]));
      for (const yaw of instanced ? [0, 0.9, 3, 5.2] : [0]) {
        attribute("ASSEMBLY_ROTATION", 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
        for (const viewer of [
          [0, 0, 60],
          [60, 0, 0],
          [0, 60, 0],
          [-40, -20, -40]
        ]) {
          const sun = [0.35, 0.8, 0.2];
          gl.uniform3f(uniform("camera_Position"), center[0] + viewer[0], center[1] + viewer[1], center[2] + viewer[2]);
          gl.uniform3f(uniform("material_Sun"), ...(sun as [number, number, number]));
          // Pan without moving the eye: geometry must follow the viewport, frame selection the eye.
          for (const pan of [0, 0.4]) {
            const facing = shadow ? sun : [viewer[0] + 60 * pan, viewer[1] + 20 * pan, viewer[2]];
            const length = Math.hypot(...facing);
            const normal = facing.map((v) => v / length);
            gl.uniform3f(uniform("camera_Forward"), -normal[0], -normal[1], -normal[2]);
            const lookup = shadow ? sun : viewer;
            const frame = billboardView([
              (Math.cos(yaw) * lookup[0] - Math.sin(yaw) * lookup[2]) / scale[0],
              lookup[1] / scale[1],
              (Math.sin(yaw) * lookup[0] + Math.cos(yaw) * lookup[2]) / scale[2]
            ]);
            gl.beginTransformFeedback(gl.POINTS);
            gl.drawArrays(gl.POINTS, 0, 4);
            gl.endTransformFeedback();
            const values = new Float32Array(24);
            gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, values);
            const vertices = Array.from({ length: 4 }, (_, i) => Array.from(values.slice(i * 6, i * 6 + 3)));
            for (let i = 0; i < 4; i++) {
              expect(vertices[i].reduce((dot, v, axis) => dot + (v - center[axis]) * normal[axis], 0)).toBeCloseTo(
                0,
                4
              );
              expect(values[i * 6 + 4]).toBeCloseTo(frame % 3, 4);
              expect(values[i * 6 + 5]).toBeCloseTo(Math.floor(frame / 3), 4);
            }
            for (let axis = 0; axis < 3; axis++)
              expect(vertices.reduce((sum, p) => sum + p[axis], 0) / 4).toBeCloseTo(center[axis], 4);
            const heading = (frame * Math.PI) / 4;
            const captureAxes =
              frame === 8
                ? [
                    [-1, 0, 0],
                    [0, 0, 1]
                  ]
                : [
                    [Math.cos(heading), 0, -Math.sin(heading)],
                    [0, 1, 0]
                  ];
            for (const [axis, captured] of captureAxes.entries()) {
              const scaled = captured.map((v, i) => v * scale[i]);
              const world = [
                Math.cos(yaw) * scaled[0] + Math.sin(yaw) * scaled[2],
                scaled[1],
                -Math.sin(yaw) * scaled[0] + Math.cos(yaw) * scaled[2]
              ];
              const depth = world.reduce((sum, v, i) => sum + v * normal[i], 0);
              const projected = world.map((v, i) => v - normal[i] * depth);
              const edge = vertices[axis + 1].map((v, i) => v - vertices[axis][i]);
              edge.forEach((value, i) => expect(value).toBeCloseTo(projected[i] * (axis ? 6 : 4), 4));
            }
          }
        }
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
);

// Regression: the old signed visibility/material field cancelled to zero at a
// fully lit bark/leaf boundary, producing a black outline after filtering.
it("filters canopy visibility independently of leaf weight and empty coverage", () => {
  const { gl, uniform, sample } = pixelProgram(
    new Map([["GRAPHICS_API_WEBGL2", ""]]),
    `uniform vec3 probe;
     void main() {
       vec4 bark = vec4(0.5, 0.5, probe.z, 0.5);
       vec4 leaf = vec4(0.5, 0.5, 1.0, 0.5);
       vec4 filtered = mix(bark, leaf, probe.x) * probe.y;
       vec2 weights = impostorSurfaceWeights(filtered, probe.x * probe.y, probe.y);
       output_color = vec4(weights, 0.0, 1.0);
     }`
  );
  try {
    for (const visibility of [0.25, 1])
      for (const coverage of [0.4, 0.7, 1])
        for (const leaf of [0, 0.25, 0.5, 0.75, 1]) {
          gl.uniform3f(uniform("probe"), leaf, coverage, visibility);
          const pixel = sample();
          expect(pixel[0]).toBeCloseTo(visibility * (1 - leaf) + leaf, 2);
          expect(pixel[1]).toBeCloseTo(leaf, 2);
        }
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
});

it("reconstructs billboard shadow receivers from captured depth instead of the flat card", () => {
  const { gl, uniform, sample } = pixelProgram(
    new Map([["GRAPHICS_API_WEBGL2", ""]]),
    `
    uniform float probeDepth;
    void main() {
      Varyings v;
      v.capturePlaneWS=vec3(0.5); v.captureDepthWS=vec3(0.2,0.4,0.6);
      output_color=vec4(billboardSurfacePosition(v,probeDepth),1);
    }`,
    billboard
  );
  try {
    gl.uniform4f(uniform("material_Atlas"), 3, 3, 256, 1);
    for (const depth of [0.1, 0.5, 0.9]) {
      gl.uniform1f(uniform("probeDepth"), depth);
      const pixel = sample();
      [0.2, 0.4, 0.6].forEach((direction, i) => expect(pixel[i]).toBeCloseTo(0.5 + direction * (depth - 0.5), 2));
    }
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
});

it.each(
  ["octahedral", "billboard"].flatMap((kind) =>
    [true, false].flatMap((normals) => [true, false].map((depth) => ({ kind, normals, depth })))
  )
)("$kind independently disables captured normals=$normals and depth=$depth", ({ kind, normals, depth }) => {
  const macros = new Map([["GRAPHICS_API_WEBGL2", ""]]);
  if (!normals) macros.set("TREE_CAPTURE_NO_NORMALS", "");
  if (!depth) macros.set("TREE_CAPTURE_NO_DEPTH", "");
  const { gl, uniform, sample } = pixelProgram(
    macros,
    kind === "octahedral"
      ? `void main() {
          Varyings v;
          Capture c = sampleCapture(vec3(1.0), vec3(0.0), vec3(0.0, -1.0, 0.0), vec3(0.0));
          vec3 normal = octahedralSurfaceNormal(c.normal, v);
          output_color = vec4(normal.x * 0.5 + 0.5, c.visibility, c.rayDistance + 0.5, 1.0);
        }`
      : `void main() {
          Varyings v;
          v.positionWS = vec3(0.0, 0.0, 0.5);
          v.capturePlaneWS = v.positionWS;
          v.captureDepthWS = vec3(0.0, 0.0, 1.0);
          vec4 data = billboardSurfaceData(vec2(0.5), 0.0, 1.0);
          vec3 normal = billboardSurfaceNormal(data, v);
          vec3 position = billboardSurfacePosition(v, data.a);
          output_color = vec4(normal.x * 0.5 + 0.5, data.b, position.z, 1.0);
        }`,
    kind === "octahedral" ? source : billboard
  );
  const dataUniform = uniform(kind === "octahedral" ? "material_NormalDepthAtlas" : "material_NormalDataAtlas");
  function texture(unit: number, name: string, pixels: number[]) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels));
    gl.uniform1i(uniform(name), unit);
  }
  try {
    texture(0, "material_ColorAtlas", [255, 255, 255, 255]);
    texture(2, "material_LeafAtlas", [255, 0, 0, 255]);
    gl.uniform3f(uniform("material_Facing"), 0, 1, 0);
    gl.uniform3f(uniform("camera_Forward"), 0, 0, -1);
    gl.uniform4f(uniform("material_Atlas"), 3, 8, 1, 1);
    if (normals || depth) {
      expect(dataUniform).not.toBeNull();
      texture(1, kind === "octahedral" ? "material_NormalDepthAtlas" : "material_NormalDataAtlas", [255, 128, 64, 64]);
    } else {
      // No normal/depth texture is even bound in this case. The linked shader
      // must eliminate its sampler, including the shared canopy channel.
      expect(dataUniform).toBeNull();
    }
    for (const packed of [
      [255, 128, 64, 64],
      [128, 255, 64, 191]
    ]) {
      if (normals || depth)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(packed));
      const pixel = sample();
      expect(pixel[0]).toBeCloseTo(normals && packed[0] === 255 ? 1 : 0.5, 2);
      expect(pixel[1]).toBeCloseTo(normals || depth ? 64 / 255 : 1, 2);
      const capturedDepth = packed[3] / 255;
      expect(pixel[2]).toBeCloseTo(depth ? (kind === "octahedral" ? 1 - capturedDepth : capturedDepth) : 0.5, 2);
    }
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
});
