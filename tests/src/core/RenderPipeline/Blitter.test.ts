import {
  Blitter,
  Camera,
  Material,
  RenderTarget,
  Shader,
  Texture2D,
  TextureFilterMode,
  TextureFormat,
  TextureUsage,
  TextureWrapMode
} from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { beforeAll, describe, expect, it } from "vitest";

// Uses texelFetch with int(renderer_BlitMipLevel) and renderer_texelSize, mirroring Hi-Z / pyramid shaders.
const TEXEL_FETCH_ADDITIVE_SHADER = `
  Shader "Test/BlitterTexelFetchAdditive" {
    SubShader "Default" {
      Pass "Upsample" {
        DepthState = {
          Enabled = false;
          WriteEnabled = false;
        }

        BlendState = {
          Enabled = true;
          SourceColorBlendFactor = BlendFactor.One;
          DestinationColorBlendFactor = BlendFactor.One;
          ColorBlendOperation = BlendOperation.Add;
          SourceAlphaBlendFactor = BlendFactor.One;
          DestinationAlphaBlendFactor = BlendFactor.One;
          AlphaBlendOperation = BlendOperation.Add;
        }

        VertexShader = vert;
        FragmentShader = frag;

        mediump sampler2D renderer_BlitTexture;
        float renderer_BlitMipLevel;
        vec4 renderer_texelSize;

        struct Attributes {
          vec4 POSITION_UV;
        };

        struct Varyings {
          vec2 v_uv;
        };

        Varyings vert(Attributes attr) {
          Varyings v;
          gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
          v.v_uv = attr.POSITION_UV.zw;
          return v;
        }

        void frag(Varyings v) {
          ivec2 maxCoord = max(ivec2(renderer_texelSize.zw) - ivec2(1), ivec2(0));
          ivec2 coord = clamp(ivec2(floor(v.v_uv * renderer_texelSize.zw)), ivec2(0), maxCoord);
          gl_FragColor = texelFetch(renderer_BlitTexture, coord, int(renderer_BlitMipLevel));
        }
      }
    }
  }
`;

function fillSolid(width: number, height: number, rgba: [number, number, number, number]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = rgba[3];
  }
  return data;
}

function makeQuadrantData(size: number): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  const half = size >> 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const right = x >= half;
      const top = y >= half;
      if (!right && !top) {
        data[i] = 200;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 255;
      } else if (right && !top) {
        data[i] = 0;
        data[i + 1] = 200;
        data[i + 2] = 0;
        data[i + 3] = 255;
      } else if (!right && top) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 200;
        data[i + 3] = 255;
      } else {
        data[i] = 200;
        data[i + 1] = 200;
        data[i + 2] = 200;
        data[i + 3] = 255;
      }
    }
  }
  return data;
}

function readSinglePixel(texture: Texture2D, mipLevel: number, x = 0, y = 0): Uint8Array {
  const out = new Uint8Array(4);
  texture.getPixelBuffer(x, y, 1, 1, mipLevel, out);
  return out;
}

function drainGLErrors(gl: WebGL2RenderingContext): number[] {
  const errors: number[] = [];
  let err: number;
  while ((err = gl.getError()) !== gl.NO_ERROR) {
    errors.push(err);
  }
  return errors;
}

describe("Blitter", () => {
  let engine: WebGLEngine;
  let camera: Camera;
  let gl: WebGL2RenderingContext;

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
    const scene = engine.sceneManager.activeScene;
    const root = scene.createRootEntity();
    const cameraEntity = root.createChild("camera");
    camera = cameraEntity.addComponent(Camera);
    // Ensure renderContext.camera is initialized as during normal rendering.
    engine._renderContext.camera = camera;
    gl = (engine._hardwareRenderer as any).gl as WebGL2RenderingContext;
  });

  it("downsamples progressively within the same immutable texture without feedback loops", () => {
    const size = 16;
    const tex = new Texture2D(engine, size, size, TextureFormat.R8G8B8A8_UNorm, true, false, TextureUsage.Static);
    tex.filterMode = TextureFilterMode.Bilinear;
    tex.wrapModeU = TextureWrapMode.Clamp;
    tex.wrapModeV = TextureWrapMode.Clamp;
    tex.setPixelBuffer(makeQuadrantData(size), 0);

    const rt = new RenderTarget(engine, size, size, tex, null);
    drainGLErrors(gl);

    for (let dstMip = 1; dstMip < tex.mipmapCount; dstMip++) {
      Blitter.blitTexture(engine, tex, rt, dstMip - 1, undefined, null, 0, undefined, dstMip);
      expect(drainGLErrors(gl)).toEqual([]);
    }

    // Verify mip3 (2x2) preserves quadrant color and mip4 (1x1) equals the average (100, 100, 100, 255).
    const mip3BL = readSinglePixel(tex, 3, 0, 0);
    expect(mip3BL[0]).toBeGreaterThanOrEqual(198);
    expect(mip3BL[0]).toBeLessThanOrEqual(202);
    expect(mip3BL[1]).toBeLessThanOrEqual(2);
    expect(mip3BL[2]).toBeLessThanOrEqual(2);

    const mip4Px = readSinglePixel(tex, 4, 0, 0);
    expect(mip4Px[0]).toBeGreaterThanOrEqual(98);
    expect(mip4Px[0]).toBeLessThanOrEqual(102);
    expect(mip4Px[1]).toBeGreaterThanOrEqual(98);
    expect(mip4Px[1]).toBeLessThanOrEqual(102);
    expect(mip4Px[2]).toBeGreaterThanOrEqual(98);
    expect(mip4Px[2]).toBeLessThanOrEqual(102);
    expect(mip4Px[3]).toBe(255);

    // Verify TEXTURE_BASE_LEVEL and TEXTURE_MAX_LEVEL were restored to the full mip chain.
    gl.bindTexture(gl.TEXTURE_2D, (tex._platformTexture as any)._glTexture);
    expect(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL)).toBe(0);
    expect(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL)).toBe(tex.mipmapCount - 1);

    // Verify subsequent cross-texture sampling across distinct mip levels still works normally.
    const probeTex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
    const probeRT = new RenderTarget(engine, 2, 2, probeTex, null);
    Blitter.blitTexture(engine, tex, probeRT, 4, undefined, null, 0, undefined, 0);
    expect(drainGLErrors(gl)).toEqual([]);
    const probePx = readSinglePixel(probeTex, 0, 0, 0);
    expect(probePx[0]).toBeGreaterThanOrEqual(98);
    expect(probePx[0]).toBeLessThanOrEqual(102);

    probeRT.destroy();
    probeTex.destroy();
    rt.destroy();
    tex.destroy();
  });

  it("upsamples within the same immutable texture using additive blending and texelFetch relative lod=0", () => {
    const shader = Shader.create(TEXEL_FETCH_ADDITIVE_SHADER);
    const material = new Material(engine, shader);

    const size = 16;
    const tex = new Texture2D(engine, size, size, TextureFormat.R8G8B8A8_UNorm, true, false, TextureUsage.Static);
    tex.filterMode = TextureFilterMode.Point;
    tex.wrapModeU = TextureWrapMode.Clamp;
    tex.wrapModeV = TextureWrapMode.Clamp;

    // Clear all mip levels, seed mip0 with (10, 10, 10, 255) and mip4 with (40, 20, 10, 255).
    for (let lvl = 0; lvl < tex.mipmapCount; lvl++) {
      const dim = Math.max(1, size >> lvl);
      tex.setPixelBuffer(fillSolid(dim, dim, [0, 0, 0, 0]), lvl);
    }
    tex.setPixelBuffer(fillSolid(size, size, [10, 10, 10, 255]), 0);
    tex.setPixelBuffer(fillSolid(1, 1, [40, 20, 10, 255]), 4);

    const rt = new RenderTarget(engine, size, size, tex, null);
    drainGLErrors(gl);

    for (let dstMip = tex.mipmapCount - 2; dstMip >= 0; dstMip--) {
      Blitter.blitTexture(engine, tex, rt, dstMip + 1, undefined, material, 0, undefined, dstMip);
      expect(drainGLErrors(gl)).toEqual([]);
    }

    const mip0Px = readSinglePixel(tex, 0, 0, 0);
    expect(mip0Px[0]).toBe(50);
    expect(mip0Px[1]).toBe(30);
    expect(mip0Px[2]).toBe(20);
    expect(mip0Px[3]).toBe(255);

    rt.destroy();
    tex.destroy();
    material.destroy();
  });

  it("handles non-square NPOT dimensions down to 1x1 without zero-height viewports", () => {
    const tex = new Texture2D(engine, 12, 6, TextureFormat.R8G8B8A8_UNorm, true, false, TextureUsage.Static);
    tex.filterMode = TextureFilterMode.Bilinear;
    tex.wrapModeU = TextureWrapMode.Clamp;
    tex.wrapModeV = TextureWrapMode.Clamp;
    tex.setPixelBuffer(fillSolid(12, 6, [60, 120, 180, 255]), 0);

    const rt = new RenderTarget(engine, 12, 6, tex, null);
    drainGLErrors(gl);

    // mip 0: 12x6, mip 1: 6x3, mip 2: 3x1, mip 3: 1x1 (height would be 0 without Math.max(1, ...))
    for (let dstMip = 1; dstMip < tex.mipmapCount; dstMip++) {
      Blitter.blitTexture(engine, tex, rt, dstMip - 1, undefined, null, 0, undefined, dstMip);
      expect(drainGLErrors(gl)).toEqual([]);
    }

    const lastMip = tex.mipmapCount - 1;
    const px = readSinglePixel(tex, lastMip, 0, 0);
    expect(px[0]).toBeGreaterThanOrEqual(58);
    expect(px[0]).toBeLessThanOrEqual(62);
    expect(px[1]).toBeGreaterThanOrEqual(118);
    expect(px[1]).toBeLessThanOrEqual(122);
    expect(px[2]).toBeGreaterThanOrEqual(178);
    expect(px[2]).toBeLessThanOrEqual(182);

    rt.destroy();
    tex.destroy();
  });

  it("supports cross-texture source and destination mip selection and restores flipProjection", () => {
    const srcTex = new Texture2D(engine, 8, 8, TextureFormat.R8G8B8A8_UNorm, true, false);
    srcTex.filterMode = TextureFilterMode.Point;
    srcTex.setPixelBuffer(fillSolid(8, 8, [255, 0, 0, 255]), 0);
    srcTex.setPixelBuffer(fillSolid(4, 4, [0, 255, 0, 255]), 1);

    const dstTex = new Texture2D(engine, 8, 8, TextureFormat.R8G8B8A8_UNorm, true, false);
    dstTex.setPixelBuffer(fillSolid(8, 8, [0, 0, 0, 0]), 0);
    dstTex.setPixelBuffer(fillSolid(4, 4, [0, 0, 0, 0]), 1);
    const dstRT = new RenderTarget(engine, 8, 8, dstTex, null);

    engine._renderContext.flipProjection = false;
    Blitter.blitTexture(engine, srcTex, dstRT, 1, undefined, null, 0, undefined, 0);
    expect(engine._renderContext.flipProjection).toBe(false);

    Blitter.blitTexture(engine, srcTex, dstRT, 0, undefined, null, 0, undefined, 1);
    expect(engine._renderContext.flipProjection).toBe(false);

    expect(Array.from(readSinglePixel(dstTex, 0, 0, 0))).toEqual([0, 255, 0, 255]);
    expect(Array.from(readSinglePixel(dstTex, 1, 0, 0))).toEqual([255, 0, 0, 255]);

    dstRT.destroy();
    dstTex.destroy();
    srcTex.destroy();
  });

  it("allows same-mip blit into a 4x MSAA render target writing to an independent color renderbuffer", () => {
    const tex = new Texture2D(engine, 8, 8, TextureFormat.R8G8B8A8_UNorm, true, false, TextureUsage.Static);
    tex.filterMode = TextureFilterMode.Point;
    tex.setPixelBuffer(fillSolid(8, 8, [255, 0, 0, 255]), 0);

    const msaaRT = new RenderTarget(engine, 8, 8, tex, null, 4);
    const glRT = (msaaRT as any)._platformRenderTarget;

    // Clear the 4x MSAA color renderbuffer to green before blitting the red texture into it.
    glRT.activeRenderTarget(0);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 1, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    drainGLErrors(gl);
    Blitter.blitTexture(engine, tex, msaaRT);
    expect(drainGLErrors(gl)).toEqual([]);

    // Explicit resolve copies the blitted red MSAA pixels back into tex mip 0.
    msaaRT._blitRenderTarget();
    expect(drainGLErrors(gl)).toEqual([]);
    expect(Array.from(readSinglePixel(tex, 0, 0, 0))).toEqual([255, 0, 0, 255]);

    msaaRT.destroy();
    tex.destroy();
  });

  it("rejects invalid same-texture mip blits before mutating texture parameters", () => {
    const staticTex = new Texture2D(engine, 8, 8, TextureFormat.R8G8B8A8_UNorm, true, false, TextureUsage.Static);
    const staticRT = new RenderTarget(engine, 8, 8, staticTex, null);

    // Same mip level on single-sample render target
    expect(() => Blitter.blitTexture(engine, staticTex, staticRT, 0, undefined, null, 0, undefined, 0)).toThrow(
      /same mip level/
    );

    // Non-integer and out-of-range mip levels
    expect(() => Blitter.blitTexture(engine, staticTex, staticRT, 1.5, undefined, null, 0, undefined, 1)).toThrow(
      RangeError
    );
    expect(() => Blitter.blitTexture(engine, staticTex, staticRT, 0, undefined, null, 0, undefined, 1.5)).toThrow(
      RangeError
    );
    expect(() => Blitter.blitTexture(engine, staticTex, staticRT, 0, undefined, null, 0, undefined, 10)).toThrow(
      RangeError
    );

    // Dynamic (mutable texImage2D) texture
    const dynamicTex = new Texture2D(engine, 8, 8, TextureFormat.R8G8B8A8_UNorm, true, false, TextureUsage.Dynamic);
    const dynamicRT = new RenderTarget(engine, 8, 8, dynamicTex, null);
    expect(() => Blitter.blitTexture(engine, dynamicTex, dynamicRT, 0, undefined, null, 0, undefined, 1)).toThrow(
      /immutable texture/
    );

    // Texture range remains default (0, 1000)
    gl.bindTexture(gl.TEXTURE_2D, (staticTex._platformTexture as any)._glTexture);
    expect(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL)).toBe(0);
    expect(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL)).toBe(1000);

    dynamicRT.destroy();
    dynamicTex.destroy();
    staticRT.destroy();
    staticTex.destroy();
  });
});
