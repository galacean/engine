ComputeShader "PostProcess/BloomCompute" {
  Kernel "Prefilter" {
    WorkgroupSize = (8, 8, 1);
    ComputeKernel = csPrefilter;

    sampler2D renderer_BlitTexture;
    layout(rgba16float) writeonly image2D renderer_BloomOutput;
    vec4 renderer_SrcTexelSize;
    vec4 renderer_DstTexelSize;
    vec4 material_BloomParams;
    float material_PostExposure;

    void csPrefilter() {
      uvec2 gid = gl_GlobalInvocationID.xy;
      uint dstW = uint(renderer_DstTexelSize.z);
      uint dstH = uint(renderer_DstTexelSize.w);
      if (gid.x >= dstW || gid.y >= dstH) {
        return;
      }

      vec2 uv = (vec2(gid) + 0.5) * renderer_DstTexelSize.xy;

      #ifdef BLOOM_HQ
        vec2 t = renderer_SrcTexelSize.xy * material_BloomParams.w;
        vec2 h = t * 0.5;

        vec3 color = textureLod(renderer_BlitTexture, uv + vec2(-t.x, -t.y), 0.0).rgb * 0.03125;
        color += textureLod(renderer_BlitTexture, uv + vec2( 0.0, -t.y), 0.0).rgb * 0.0625;
        color += textureLod(renderer_BlitTexture, uv + vec2( t.x, -t.y), 0.0).rgb * 0.03125;

        color += textureLod(renderer_BlitTexture, uv + vec2(-h.x, -h.y), 0.0).rgb * 0.125;
        color += textureLod(renderer_BlitTexture, uv + vec2( h.x, -h.y), 0.0).rgb * 0.125;

        color += textureLod(renderer_BlitTexture, uv + vec2(-t.x,  0.0), 0.0).rgb * 0.0625;
        color += textureLod(renderer_BlitTexture, uv,                    0.0).rgb * 0.125;
        color += textureLod(renderer_BlitTexture, uv + vec2( t.x,  0.0), 0.0).rgb * 0.0625;

        color += textureLod(renderer_BlitTexture, uv + vec2(-h.x,  h.y), 0.0).rgb * 0.125;
        color += textureLod(renderer_BlitTexture, uv + vec2( h.x,  h.y), 0.0).rgb * 0.125;

        color += textureLod(renderer_BlitTexture, uv + vec2(-t.x,  t.y), 0.0).rgb * 0.03125;
        color += textureLod(renderer_BlitTexture, uv + vec2( 0.0,  t.y), 0.0).rgb * 0.0625;
        color += textureLod(renderer_BlitTexture, uv + vec2( t.x,  t.y), 0.0).rgb * 0.03125;
      #else
        vec3 color;
        if (material_BloomParams.w > 1.5) {
          vec2 t = renderer_SrcTexelSize.xy;
          color = textureLod(renderer_BlitTexture, uv + vec2(-t.x, -t.y), 0.0).rgb * 0.25;
          color += textureLod(renderer_BlitTexture, uv + vec2( t.x, -t.y), 0.0).rgb * 0.25;
          color += textureLod(renderer_BlitTexture, uv + vec2(-t.x,  t.y), 0.0).rgb * 0.25;
          color += textureLod(renderer_BlitTexture, uv + vec2( t.x,  t.y), 0.0).rgb * 0.25;
        } else {
          color = textureLod(renderer_BlitTexture, uv, 0.0).rgb;
        }
      #endif

      // Reject NaN/Inf and negatives before thresholding
      color = mix(vec3(0.0), color, lessThanEqual(abs(color), vec3(65504.0)));
      color = clamp(color * material_PostExposure, vec3(0.0), vec3(65504.0));

      mediump vec3 bloomColor = color;
      mediump float brightness = max(max(bloomColor.r, bloomColor.g), bloomColor.b);
      mediump float threshold = material_BloomParams.x;
      mediump float thresholdKnee = material_BloomParams.y;
      mediump float softness = clamp(brightness - threshold + thresholdKnee, 0.0, 2.0 * thresholdKnee);
      softness = (softness * softness) / (4.0 * thresholdKnee + 1e-4);
      mediump float multiplier = max(brightness - threshold, softness) / max(brightness, 1e-4);
      bloomColor *= multiplier;

      imageStore(renderer_BloomOutput, ivec2(gid), vec4(bloomColor, 0.0));
    }
  }

  Kernel "Downsample" {
    WorkgroupSize = (8, 8, 1);
    ComputeKernel = csDownsample;

    sampler2D renderer_BlitTexture;
    layout(rgba16float) writeonly image2D renderer_BloomOutput;
    vec4 renderer_SrcTexelSize;
    vec4 renderer_DstTexelSize;

    void csDownsample() {
      uvec2 gid = gl_GlobalInvocationID.xy;
      uint dstW = uint(renderer_DstTexelSize.z);
      uint dstH = uint(renderer_DstTexelSize.w);
      if (gid.x >= dstW || gid.y >= dstH) {
        return;
      }

      // 5x5 shift-invariant filter in 9 bilinear taps (Castaño 2013; no odd-mip blind spots)
      vec2 t = renderer_SrcTexelSize.xy;
      vec2 uv = (vec2(gid) + 0.5) * renderer_DstTexelSize.xy * renderer_SrcTexelSize.zw + 0.5;
      vec2 base = (floor(uv) - 0.5) * t;
      vec2 s = fract(uv);

      vec2 w0 = 4.0 - 3.0 * s;
      vec2 w2 = 1.0 + 3.0 * s;
      vec2 o0 = ((3.0 - 2.0 * s) / w0 - 2.0) * t;
      vec2 o1 = ((3.0 + s) * (1.0 / 7.0)) * t;
      vec2 o2 = (s / w2 + 2.0) * t;

      w0 *= (1.0 / 12.0);
      w2 *= (1.0 / 12.0);
      float w1 = 7.0 / 12.0;

      float u0 = base.x + o0.x;
      float u1 = base.x + o1.x;
      float u2 = base.x + o2.x;
      float v0 = base.y + o0.y;
      float v1 = base.y + o1.y;
      float v2 = base.y + o2.y;

      mediump vec3 color = textureLod(renderer_BlitTexture, vec2(u0, v0), 0.0).rgb * (w0.x * w0.y);
      color += textureLod(renderer_BlitTexture, vec2(u1, v0), 0.0).rgb * (w1 * w0.y);
      color += textureLod(renderer_BlitTexture, vec2(u2, v0), 0.0).rgb * (w2.x * w0.y);

      color += textureLod(renderer_BlitTexture, vec2(u0, v1), 0.0).rgb * (w0.x * w1);
      color += textureLod(renderer_BlitTexture, vec2(u1, v1), 0.0).rgb * (w1 * w1);
      color += textureLod(renderer_BlitTexture, vec2(u2, v1), 0.0).rgb * (w2.x * w1);

      color += textureLod(renderer_BlitTexture, vec2(u0, v2), 0.0).rgb * (w0.x * w2.y);
      color += textureLod(renderer_BlitTexture, vec2(u1, v2), 0.0).rgb * (w1 * w2.y);
      color += textureLod(renderer_BlitTexture, vec2(u2, v2), 0.0).rgb * (w2.x * w2.y);

      imageStore(renderer_BloomOutput, ivec2(gid), vec4(color, 0.0));
    }
  }

  Kernel "Upsample" {
    WorkgroupSize = (8, 8, 1);
    ComputeKernel = csUpsample;

    sampler2D renderer_BlitTexture;
    sampler2D renderer_BloomHighMip;
    layout(rgba16float) writeonly image2D renderer_BloomOutput;
    vec4 renderer_SrcTexelSize;
    vec4 renderer_DstTexelSize;
    vec4 material_BloomParams;

    vec2 bSpline3MiddleLeft(vec2 x) {
      return 0.16666667 + x * (0.5 + x * (0.5 - x * 0.5));
    }

    vec2 bSpline3MiddleRight(vec2 x) {
      return 0.66666667 + x * (-1.0 + 0.5 * x) * x;
    }

    vec2 bSpline3Rightmost(vec2 x) {
      return 0.16666667 + x * (-0.5 + x * (0.5 - x * 0.16666667));
    }

    mediump vec3 sampleLowMipBicubic(vec2 coord, vec4 texSize) {
      vec2 xy = coord * texSize.zw + 0.5;
      vec2 ic = floor(xy);
      vec2 fc = fract(xy);

      vec2 r = bSpline3Rightmost(fc);
      vec2 mr = bSpline3MiddleRight(fc);
      vec2 ml = bSpline3MiddleLeft(fc);
      vec2 l = 1.0 - mr - ml - r;

      vec2 w0 = r + mr;
      vec2 w1 = ml + l;
      vec2 o0 = -1.0 + mr / w0;
      vec2 o1 = 1.0 + l / w1;

      mediump vec3 c00 = textureLod(renderer_BlitTexture, (ic + vec2(o0.x, o0.y) - 0.5) * texSize.xy, 0.0).rgb;
      mediump vec3 c10 = textureLod(renderer_BlitTexture, (ic + vec2(o1.x, o0.y) - 0.5) * texSize.xy, 0.0).rgb;
      mediump vec3 c01 = textureLod(renderer_BlitTexture, (ic + vec2(o0.x, o1.y) - 0.5) * texSize.xy, 0.0).rgb;
      mediump vec3 c11 = textureLod(renderer_BlitTexture, (ic + vec2(o1.x, o1.y) - 0.5) * texSize.xy, 0.0).rgb;

      return w0.y * (w0.x * c00 + w1.x * c10) + w1.y * (w0.x * c01 + w1.x * c11);
    }

    void csUpsample() {
      uvec2 gid = gl_GlobalInvocationID.xy;
      uint dstW = uint(renderer_DstTexelSize.z);
      uint dstH = uint(renderer_DstTexelSize.w);
      if (gid.x >= dstW || gid.y >= dstH) {
        return;
      }

      vec2 uv = (vec2(gid) + 0.5) * renderer_DstTexelSize.xy;

      #ifdef BLOOM_HQ
        mediump vec3 lowMip = sampleLowMipBicubic(uv, renderer_SrcTexelSize);
      #else
        vec2 halfTexel = renderer_SrcTexelSize.xy * 0.5;
        mediump vec3 lowMip = textureLod(renderer_BlitTexture, uv + vec2(-halfTexel.x, -halfTexel.y), 0.0).rgb * 0.25;
        lowMip += textureLod(renderer_BlitTexture, uv + vec2( halfTexel.x, -halfTexel.y), 0.0).rgb * 0.25;
        lowMip += textureLod(renderer_BlitTexture, uv + vec2(-halfTexel.x,  halfTexel.y), 0.0).rgb * 0.25;
        lowMip += textureLod(renderer_BlitTexture, uv + vec2( halfTexel.x,  halfTexel.y), 0.0).rgb * 0.25;
      #endif

      mediump vec3 highMip = textureLod(renderer_BloomHighMip, uv, 0.0).rgb;
      mediump vec3 color = mix(highMip, lowMip, material_BloomParams.z);

      imageStore(renderer_BloomOutput, ivec2(gid), vec4(color, 0.0));
    }
  }
}
