Shader "PostProcess/Exposure" {
  SubShader "Default" {
    mediump sampler2D renderer_BlitTexture;
    vec4 material_ExposureParams; // x: minEV, y: maxEV, z: speedUp * dt (< 0 resets), w: speedDown * dt
    vec2 material_ExposureStep;

    Pass "Luminance Extract" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      const float LOG2_MIDDLE_GRAY = -2.473931188332412; // log2(0.18)
      const float MIN_LUMINANCE = 1e-5;
      const vec3 LUMA_WEIGHTS = vec3(0.2126, 0.7152, 0.0722);

      vec2 sampleWeightedEV(vec2 uv) {
        mediump vec3 color = texture2D(renderer_BlitTexture, uv).rgb;
        // Reject NaN/Inf and negatives before metering.
        color = max(mix(vec3(0.0), color, lessThanEqual(abs(color), vec3(HALF_MAX))), vec3(0.0));
        float lum = dot(color, LUMA_WEIGHTS);
        float ev = clamp(log2(max(lum, MIN_LUMINANCE)) - LOG2_MIDDLE_GRAY, material_ExposureParams.x, material_ExposureParams.y);
        vec2 centered = 2.0 * clamp(uv, 0.0, 1.0) - 1.0;
        float weight = 1.0 - 0.75 * clamp(dot(centered, centered) * 0.5, 0.0, 1.0);
        return vec2(ev * weight, weight);
      }

      void frag(Varyings v) {
        vec2 stepUV = material_ExposureStep;
        vec2 sum = sampleWeightedEV(v.v_uv + vec2(-stepUV.x, -stepUV.y));
        sum += sampleWeightedEV(v.v_uv + vec2(stepUV.x, -stepUV.y));
        sum += sampleWeightedEV(v.v_uv + vec2(-stepUV.x, stepUV.y));
        sum += sampleWeightedEV(v.v_uv + vec2(stepUV.x, stepUV.y));
        gl_FragColor = vec4(sum * 0.25, 0.0, 1.0);
      }
    }

    Pass "Luminance Downsample" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      void frag(Varyings v) {
        vec2 stepUV = material_ExposureStep;
        vec2 sum = texture2D(renderer_BlitTexture, v.v_uv + vec2(-stepUV.x, -stepUV.y)).rg;
        sum += texture2D(renderer_BlitTexture, v.v_uv + vec2(stepUV.x, -stepUV.y)).rg;
        sum += texture2D(renderer_BlitTexture, v.v_uv + vec2(-stepUV.x, stepUV.y)).rg;
        sum += texture2D(renderer_BlitTexture, v.v_uv + vec2(stepUV.x, stepUV.y)).rg;
        gl_FragColor = vec4(sum * 0.25, 0.0, 1.0);
      }
    }

    Pass "Exposure Adapt" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      // Preserve small adaptation steps when sampling RG32F history.
      highp sampler2D material_ExposureHistoryTexture;
      float material_ExposureCompensation;

      void frag(Varyings v) {
        vec2 reduced = texture2D(renderer_BlitTexture, vec2(0.5)).rg;
        float targetEV = clamp(reduced.r / max(reduced.g, 1e-4), material_ExposureParams.x, material_ExposureParams.y);
        float prevEV = texture2D(material_ExposureHistoryTexture, vec2(0.5)).g;
        float rate = targetEV > prevEV ? material_ExposureParams.z : material_ExposureParams.w;
        float adaptedEV = rate < 0.0
          ? targetEV
          : prevEV + (targetEV - prevEV) * (1.0 - exp(-rate));
        float exposure = clamp(exp2(material_ExposureCompensation - adaptedEV), 1e-4, HDR_SAFE_MAX);
        gl_FragColor = vec4(exposure, adaptedEV, 0.0, 1.0);
      }
    }
  }
}
