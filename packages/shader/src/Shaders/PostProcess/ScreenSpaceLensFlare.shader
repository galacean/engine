Shader "PostProcess/ScreenSpaceLensFlare" {
  SubShader "Default" {
    Pass "Extract Highlights" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      highp sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;
      vec4 material_ScreenSpaceLensFlareColorParams;

      vec3 extractHighlight(vec2 uv) {
        vec3 color = clamp(texture2D(renderer_BlitTexture, uv).rgb, vec3(0.0), material_ScreenSpaceLensFlareColorParams.yzw);
        float brightness = max3(color);
        float threshold = material_ScreenSpaceLensFlareColorParams.x;
        return brightness > threshold ? color * ((brightness - threshold) / brightness) : vec3(0.0);
      }

      void frag(Varyings v) {
        // At quarter resolution, each bilinear tap covers a 2x2 part of the source footprint.
        // Extract before averaging so small, bright lights remain visible in the highlight texture.
        vec2 t = renderer_texelSize.xy;
        vec3 highlights = extractHighlight(v.v_uv + vec2(-t.x, -t.y)) * 0.25;
        highlights += extractHighlight(v.v_uv + vec2(t.x, -t.y)) * 0.25;
        highlights += extractHighlight(v.v_uv + vec2(-t.x, t.y)) * 0.25;
        highlights += extractHighlight(v.v_uv + vec2(t.x, t.y)) * 0.25;
        gl_FragColor = vec4(highlights, 0.0);
      }
    }

    Pass "Ghosts and Streaks" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;
      vec4 material_ScreenSpaceLensFlareColorParams;
      vec2 material_ScreenSpaceLensFlareWeights;

      vec3 sampleHighlights(vec2 uv) {
        vec2 valid = step(vec2(0.0), uv) * step(uv, vec2(1.0));
        return texture2D(renderer_BlitTexture, uv).rgb * (valid.x * valid.y);
      }

      vec3 ghosts(vec2 uv) {
        // Mirror the image across the optical axis at three magnifications.
        vec2 center = vec2(0.5);
        vec2 reflected = center - uv;
        vec3 color = sampleHighlights(center + reflected) * (1.0 / 3.0);
        color += sampleHighlights(center + 2.0 * reflected) * (1.0 / 3.0);
        color += sampleHighlights(center + 3.0 * reflected) * (1.0 / 3.0);
        return color;
      }

      vec3 streaks(vec2 uv) {
        // A nine-tap horizontal tent filter with adjacent weights combined into bilinear taps.
        vec2 inner = vec2(renderer_texelSize.x * (10.0 / 7.0), 0.0);
        vec2 outer = vec2(renderer_texelSize.x * (10.0 / 3.0), 0.0);
        vec3 color = sampleHighlights(uv) * (5.0 / 25.0);
        color += sampleHighlights(uv - inner) * (7.0 / 25.0);
        color += sampleHighlights(uv + inner) * (7.0 / 25.0);
        color += sampleHighlights(uv - outer) * (3.0 / 25.0);
        color += sampleHighlights(uv + outer) * (3.0 / 25.0);
        return color;
      }

      void frag(Varyings v) {
        vec2 weights = material_ScreenSpaceLensFlareWeights;
        vec3 color = vec3(0.0);
        if (weights.x > 0.0) {
          color += weights.x * ghosts(v.v_uv);
        }
        if (weights.y > 0.0) {
          color += weights.y * streaks(v.v_uv);
        }
        gl_FragColor = vec4(min(color, material_ScreenSpaceLensFlareColorParams.yzw), 0.0);
      }
    }
  }
}
