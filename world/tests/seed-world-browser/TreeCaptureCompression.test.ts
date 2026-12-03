import { expect, it } from "vitest";
import { Texture2D, TextureFormat, WebGLEngine } from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import {
  captureTextureBytes,
  captureTextureInfo,
  captureTexturePixels,
  compressCaptureTexture
} from "../../demos/tree-billboard/CaptureCompression";

it("encodes real KTX2, retains alpha/mips and uploads the supported albedo format", async () => {
  const canvas = document.createElement("canvas");
  const engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
  const source = new Texture2D(engine, 16, 8, TextureFormat.R8G8B8A8_UNorm, true, true);
  let compressed: Texture2D | undefined;
  try {
    const pixels = new Uint8Array(16 * 8 * 4);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) pixels.set([40, 150, 70, 255], (y * 16 + x) * 4);
    source.setPixelBuffer(pixels);
    source.generateMipmaps();
    compressed = await compressCaptureTexture(source);
    const info = captureTextureInfo(compressed)!;
    expect(info.ktx2Bytes).toBeGreaterThan(80);
    expect(info.colorSpace).toBe("srgb");
    expect(info.mipLevels).toBe(5);
    expect(info.gpuBytes).toBe(captureTextureBytes(16, 8, compressed));
    expect(compressed._memorySize).toBe(info.gpuBytes);
    expect(await compressCaptureTexture(compressed)).toBe(compressed);
    const decoded = captureTexturePixels(compressed);
    for (const [x, alpha] of [
      [2, 255],
      [13, 0]
    ]) {
      const offset = (4 * 16 + x) * 4;
      expect(Math.abs(decoded[offset + 3] - alpha)).toBeLessThanOrEqual(3);
      if (alpha)
        [40, 150, 70].forEach((value, channel) => expect(Math.abs(decoded[offset + channel] - value)).toBeLessThan(8));
    }
    expect(canvas.getContext("webgl2")!.getError()).toBe(0);
  } finally {
    compressed?.destroy();
    source.destroy();
    engine.destroy();
  }
});

it("keeps all four packed surface channels and their mip filtering linear on the GPU", async () => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
  const source = new Texture2D(engine, 16, 8, TextureFormat.R8G8B8A8_UNorm, true, false);
  let compressed: Texture2D | undefined;
  const gl = canvas.getContext("webgl2")!;
  const program = gl.createProgram()!;
  try {
    const pixels = new Uint8Array(16 * 8 * 4);
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 16; x++) pixels.set(x < 8 ? [64, 96, 160, 191] : [192, 160, 96, 63], (y * 16 + x) * 4);
    source.setPixelBuffer(pixels);
    source.generateMipmaps();
    compressed = await compressCaptureTexture(source);
    expect(compressed.isSRGBColorSpace).toBe(false);
    expect(captureTextureInfo(compressed)!.colorSpace).toBe("linear");
    expect(compressed._memorySize).toBe(captureTextureBytes(16, 8, compressed));
    for (const [type, code] of [
      [gl.VERTEX_SHADER, "void main(){gl_Position=vec4(0,0,0,1);gl_PointSize=1.0;}"],
      [
        gl.FRAGMENT_SHADER,
        "uniform sampler2D atlas; uniform float mip; out vec4 color; void main(){color=textureLod(atlas,vec2(0.25,0.5),mip);}"
      ]
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, "#version 300 es\nprecision highp float;\n" + code);
      gl.compileShader(shader);
      expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader) ?? "").toBe(true);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? "").toBe(true);
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, 1, 1);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, (compressed._platformTexture as unknown as { _glTexture: WebGLTexture })._glTexture);
    gl.uniform1i(gl.getUniformLocation(program, "atlas"), 0);
    for (const [mip, expected] of [
      [0, [64, 96, 160, 191]],
      [4, [128, 128, 128, 127]]
    ] as const) {
      gl.uniform1f(gl.getUniformLocation(program, "mip"), mip);
      gl.drawArrays(gl.POINTS, 0, 1);
      const actual = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, actual);
      expected.forEach((value, channel) => expect(Math.abs(actual[channel] - value)).toBeLessThanOrEqual(8));
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally {
    gl.deleteProgram(program);
    compressed?.destroy();
    source.destroy();
    engine.destroy();
  }
});
