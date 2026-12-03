Shader "Lighting/ScreenSpaceReflection" {
  SubShader "Default" {
    Pass "BuildLinearDepth" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = buildLinearDepthFragment;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      #ifdef SSR_DOWNSAMPLE_FROM_FULL_DEPTH
        vec4 renderer_texelSize;
        vec4 material_SSRDestTexelSize;
      #endif

      void buildLinearDepthFragment(Varyings v) {
        #ifdef SSR_DOWNSAMPLE_FROM_FULL_DEPTH
          ivec2 srcSize = max(ivec2(renderer_texelSize.zw), ivec2(1));
          vec2 invSrc = 1.0 / vec2(srcSize);
          ivec2 dstSize = ivec2(material_SSRDestTexelSize.zw);
          ivec2 coord = ivec2(gl_FragCoord.xy);
          // Inclusive source footprint (covers shared edge pixels at odd sizes).
          ivec2 first = clamp(coord * srcSize / dstSize, ivec2(0), srcSize - 1);
          ivec2 last = clamp(((coord + 1) * srcSize + dstSize - 1) / dstSize - 1, first, srcSize - 1);
          float minD = 1.0;
          for (int dy = 0; dy < 3; ++dy) {
            int sy = first.y + dy;
            if (sy > last.y) {
              break;
            }
            for (int dx = 0; dx < 3; ++dx) {
              int sx = first.x + dx;
              if (sx > last.x) {
                break;
              }
              vec2 sampleUV = (vec2(float(sx), float(sy)) + vec2(0.5)) * invSrc;
              minD = min(minD, textureLod(renderer_BlitTexture, sampleUV, 0.0).r);
            }
          }
        #else
          float minD = textureLod(renderer_BlitTexture, v.v_uv, 0.0).r;
        #endif

        float farClip = camera_ProjectionParams.z;
        float eyeDepth = minD >= 1.0 ? farClip : remapDepthBufferEyeDepth(minD);
        // Clamp below R16_SFloat max finite value (65504) to avoid Inf.
        gl_FragColor = vec4(clamp(eyeDepth, 0.0, 65000.0), 0.0, 0.0, 1.0);
      }
    }

    Pass "Trace" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = traceFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRTrace.glsl"
    }

    Pass "CaptureColor" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = captureColorFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;
      vec4 renderer_SourceScaleOffset;
      #ifndef SSR_COLOR_PYRAMID_FULL_RES
        vec4 material_SSRDestTexelSize;
      #endif

      // Clamp below R11G11B10_UFloat 10-bit blue max finite (64512) to prevent Inf re-overflow during mip generation.
      vec3 sanitizeHDR(vec3 c) {
        vec3 nonNeg = vec3(
          c.r >= 0.0 ? c.r : 0.0,
          c.g >= 0.0 ? c.g : 0.0,
          c.b >= 0.0 ? c.b : 0.0
        );
        return min(nonNeg, vec3(64512.0));
      }

      #ifndef SSR_COLOR_PYRAMID_FULL_RES
        float karisWeight(vec3 c) {
          return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722)));
        }
      #endif

      void captureColorFragment(Varyings v) {
        vec2 scale = renderer_SourceScaleOffset.xy;
        vec2 offset = renderer_SourceScaleOffset.zw;
        vec2 baseUV = v.v_uv * scale + offset;
        #ifdef SSR_COLOR_PYRAMID_FULL_RES
          vec2 hs = renderer_texelSize.xy * 0.5;
        #else
          vec2 hs = max(renderer_texelSize.xy * 0.5, material_SSRDestTexelSize.xy * scale * 0.25);
        #endif
        vec2 inset = min(hs, scale * 0.5);
        vec2 uvMin = offset + inset;
        vec2 uvMax = offset + scale - inset;
        #ifdef SSR_COLOR_PYRAMID_FULL_RES
          gl_FragColor = vec4(sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV, uvMin, uvMax), 0.0).rgb), 1.0);
        #else
          vec3 c0 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2(-hs.x, -hs.y), uvMin, uvMax), 0.0).rgb);
          vec3 c1 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2( hs.x, -hs.y), uvMin, uvMax), 0.0).rgb);
          vec3 c2 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2(-hs.x,  hs.y), uvMin, uvMax), 0.0).rgb);
          vec3 c3 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2( hs.x,  hs.y), uvMin, uvMax), 0.0).rgb);

          float w0 = karisWeight(c0);
          float w1 = karisWeight(c1);
          float w2 = karisWeight(c2);
          float w3 = karisWeight(c3);
          gl_FragColor = vec4((c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / (w0 + w1 + w2 + w3), 1.0);
        #endif
      }
    }
  }
}
