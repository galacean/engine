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

      vec4 weightedHighlight(vec2 uv, float threshold, float knee, float reference) {
        vec3 color = clamp(texture2D(renderer_BlitTexture, uv).rgb, vec3(0.0), material_ScreenSpaceLensFlareColorParams.yzw);
        float brightness = max3(color);
        // Inverse-brightness weighting lets neighboring samples suppress isolated HDR spikes.
        float weight = 1.0 / (1.0 + brightness * reference);
        return vec4(color * (weight * softKneeScale(brightness, threshold, knee)), weight);
      }

      void frag(Varyings v) {
        // Four bilinear taps cover the quarter-resolution footprint. Threshold each tap
        // before downsampling to keep small lights that would disappear in the average.
        vec2 t = renderer_texelSize.xy;
        float threshold = material_ScreenSpaceLensFlareColorParams.x;
        float knee = 0.5 * threshold;
        float reference = 1.0 / max(1.0, threshold);
        vec4 sum = weightedHighlight(v.v_uv + vec2(-t.x, -t.y), threshold, knee, reference);
        sum += weightedHighlight(v.v_uv + vec2(t.x, -t.y), threshold, knee, reference);
        sum += weightedHighlight(v.v_uv + vec2(-t.x, t.y), threshold, knee, reference);
        sum += weightedHighlight(v.v_uv + vec2(t.x, t.y), threshold, knee, reference);
        gl_FragColor = vec4(min(sum.rgb / max(sum.a, 1e-8), material_ScreenSpaceLensFlareColorParams.yzw), 0.0);
      }
    }

    Pass "Streak Blur" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      float material_ScreenSpaceLensFlareStreakStep;

      void frag(Varyings v) {
        vec2 stepUV = vec2(material_ScreenSpaceLensFlareStreakStep, 0.0);
        // Normalized five-tap tent. The CPU increases the stride for each pass.
        vec3 color = texture2D(renderer_BlitTexture, v.v_uv).rgb * (3.0 / 9.0);
        color += texture2D(renderer_BlitTexture, v.v_uv - stepUV).rgb * (2.0 / 9.0);
        color += texture2D(renderer_BlitTexture, v.v_uv + stepUV).rgb * (2.0 / 9.0);
        color += texture2D(renderer_BlitTexture, v.v_uv - 2.0 * stepUV).rgb * (1.0 / 9.0);
        color += texture2D(renderer_BlitTexture, v.v_uv + 2.0 * stepUV).rgb * (1.0 / 9.0);
        gl_FragColor = vec4(color, 0.0);
      }
    }

    Pass "Synthesize Flare" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      highp sampler2D renderer_BlitTexture;
      highp sampler2D material_ScreenSpaceLensFlareStreakTexture;
      vec4 material_ScreenSpaceLensFlareColorParams;
      vec3 material_ScreenSpaceLensFlareWeights;
      vec4 material_ScreenSpaceLensFlareShape; // aspect, ghost spacing, chromatic aberration, starburst intensity
      vec2 material_ScreenSpaceLensFlareHalo; // radius, half thickness in screen-height units

      float viewportFeather(vec2 uv) {
        vec2 radial = abs(2.0 * uv - 1.0);
        // Fade to zero along each ray in the last 15% before it reaches the viewport edge.
        float boundary = max(radial.x, radial.y);
        float edge = 1.0 - smoothstep(0.85, 1.0, boundary);
        return edge * (1.0 - smoothstep(0.75, sqrt(2.0), length(radial)));
      }

      vec3 sampleHighlights(vec2 uv, float aspect) {
        float dispersion = material_ScreenSpaceLensFlareShape.z;
        vec3 color = texture2D(renderer_BlitTexture, uv).rgb * viewportFeather(uv);
        if (dispersion > 0.0) {
          vec2 radial = uv - 0.5;
          vec2 offset = radial * (dispersion / max(0.5, length(radial * vec2(aspect, 1.0))));
          vec2 redUV = uv + offset;
          vec2 blueUV = uv - offset;
          color.r = texture2D(renderer_BlitTexture, redUV).r * viewportFeather(redUV);
          color.b = texture2D(renderer_BlitTexture, blueUV).b * viewportFeather(blueUV);
        }
        return color;
      }

      vec3 ghosts(vec2 uv, float aspect) {
        vec2 reflected = 0.5 - uv;
        float spacing = material_ScreenSpaceLensFlareShape.y;
        vec3 color = sampleHighlights(0.5 + reflected, aspect) * (1.0 / 3.0);
        color += sampleHighlights(0.5 + (1.0 + spacing) * reflected, aspect) * (1.0 / 3.0);
        color += sampleHighlights(0.5 + (1.0 + 2.0 * spacing) * reflected, aspect) * (1.0 / 3.0);
        return color;
      }

      float starburst(vec2 direction, float radius, float intensity) {
        // The dot product with the closest of eight evenly spaced rays is the angular response.
        vec2 axis = abs(direction);
        float alignment = max(max(axis.x, axis.y), (axis.x + axis.y) * sqrt(0.5));
        float beams = smoothstep(cos(PI / 12.0), 1.0, alignment);
        return mix(1.0, beams, intensity * smoothstep(0.0, 0.3, radius));
      }

      void frag(Varyings v) {
        vec3 weights = material_ScreenSpaceLensFlareWeights;
        float aspect = material_ScreenSpaceLensFlareShape.x;
        vec3 color = vec3(0.0);
        if (weights.x > 0.0) {
          color += weights.x * ghosts(v.v_uv, aspect);
        }

        float starburstIntensity = material_ScreenSpaceLensFlareShape.w;
        if (weights.y > 0.0 || starburstIntensity > 0.0) {
          vec2 radial = (v.v_uv - 0.5) * vec2(aspect, 1.0);
          float radius = length(radial);
          vec2 direction = radial / max(radius, EPSILON);
          if (weights.y > 0.0) {
            vec2 halo = material_ScreenSpaceLensFlareHalo;
            float ring = 1.0 - smoothstep(0.0, halo.y, abs(radius - halo.x));
            vec2 haloUV = v.v_uv - direction * halo.x / vec2(aspect, 1.0);
            color += weights.y * ring * sampleHighlights(haloUV, aspect);
          }
          if (starburstIntensity > 0.0) {
            color *= starburst(direction, radius, starburstIntensity);
          }
        }
        if (weights.z > 0.0) {
          vec3 streak = texture2D(material_ScreenSpaceLensFlareStreakTexture, v.v_uv).rgb;
          color += weights.z * streak * viewportFeather(v.v_uv);
        }
        gl_FragColor = vec4(min(color, material_ScreenSpaceLensFlareColorParams.yzw), 0.0);
      }
    }

    Pass "Soften Flare" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;

      void frag(Varyings v) {
        // Four bilinear taps implement a separable 3x3 tent at quarter resolution.
        vec2 t = renderer_texelSize.xy * 0.5;
        vec3 color = texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, t.y)).rgb * 0.25;
        gl_FragColor = vec4(color, 0.0);
      }
    }
  }
}
