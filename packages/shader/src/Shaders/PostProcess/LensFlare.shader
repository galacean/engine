Shader "PostProcess/LensFlare" {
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

      mediump sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;
      highp vec2 material_LensFlareExtractParams; // threshold, tap scale

      float softKneeScale(float brightness, float threshold, float knee) {
        float excess = brightness - threshold;
        float softness = clamp(excess + knee, 0.0, 2.0 * knee);
        softness *= softness / (4.0 * knee + 1e-4);
        return max(excess, softness) / max(brightness, 1e-4);
      }

      mediump vec3 sampleHighlight(vec2 uv, float threshold, float knee) {
        mediump vec3 color = clamp(texture2D(renderer_BlitTexture, uv).rgb, 0.0, HDR_SAFE_MAX);
        return color * softKneeScale(max3(color), threshold, knee);
      }

      void frag(Varyings v) {
        // Above twice the limit the soft knee cannot admit any highlight.
        float threshold = min(material_LensFlareExtractParams.x, 2.0 * HDR_SAFE_MAX);
        float knee = 0.5 * threshold;
        float tapScale = material_LensFlareExtractParams.y;
        mediump vec3 color;
        if (tapScale > 0.0) {
          vec2 t = renderer_texelSize.xy * tapScale;
          color = sampleHighlight(v.v_uv + vec2(-t.x, -t.y), threshold, knee) * 0.25;
          color += sampleHighlight(v.v_uv + vec2(t.x, -t.y), threshold, knee) * 0.25;
          color += sampleHighlight(v.v_uv + vec2(-t.x, t.y), threshold, knee) * 0.25;
          color += sampleHighlight(v.v_uv + vec2(t.x, t.y), threshold, knee) * 0.25;
        } else {
          color = sampleHighlight(v.v_uv, threshold, knee);
        }
        gl_FragColor = vec4(min(color, vec3(HDR_SAFE_MAX)), 0.0);
      }
    }

    // See Chris Oat's Real-Time 3D Scene Post-processing (2003) for Kawase's light streak filter.
    // https://chrisoat.com/papers/Oat-ScenePostprocessing.pdf#page=23
    Pass "Streak Blur" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      mediump sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;
      float material_LensFlareStreakStep;

      mediump vec3 sampleStreak(vec2 uv) {
        // Blend with a virtual black texel beyond each horizontal edge.
        mediump float coverage = clamp(min(uv.x, 1.0 - uv.x) * renderer_texelSize.z + 0.5, 0.0, 1.0);
        return texture2D(renderer_BlitTexture, uv).rgb * coverage;
      }

      void frag(Varyings v) {
        vec2 stepUV = vec2(material_LensFlareStreakStep, 0.0);
        mediump vec3 color = texture2D(renderer_BlitTexture, v.v_uv).rgb * (3.0 / 9.0);
        color += sampleStreak(v.v_uv - stepUV) * (2.0 / 9.0);
        color += sampleStreak(v.v_uv + stepUV) * (2.0 / 9.0);
        color += sampleStreak(v.v_uv - 2.0 * stepUV) * (1.0 / 9.0);
        color += sampleStreak(v.v_uv + 2.0 * stepUV) * (1.0 / 9.0);
        gl_FragColor = vec4(color, 0.0);
      }
    }

    // See John Chapman's Screen Space Lens Flare (2017) for the ghost and halo sampling technique.
    // https://john-chapman.github.io/2017/11/05/pseudo-lens-flare.html
    Pass "Lens Flare" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      mediump sampler2D renderer_BlitTexture;
      mediump sampler2D material_LensFlareStreakTexture;
      vec3 material_LensFlareWeights;
      vec4 material_LensFlareShape; // aspect, ghost spacing, chromatic aberration, starburst intensity
      vec2 material_LensFlareHalo; // radius, half thickness in screen-height units

      float viewportFeather(vec2 uv) {
        vec2 radial = abs(2.0 * uv - 1.0);
        float boundary = max(radial.x, radial.y);
        float edge = 1.0 - smoothstep(0.85, 1.0, boundary);
        return edge * (1.0 - smoothstep(0.75, sqrt(2.0), length(radial)));
      }

      vec3 sampleHighlights(vec2 uv) {
        return texture2D(renderer_BlitTexture, uv).rgb * viewportFeather(uv);
      }

      vec3 sampleDispersedHighlights(vec2 uv, vec2 offset) {
        return vec3(sampleHighlights(uv + offset).r, sampleHighlights(uv).g, sampleHighlights(uv - offset).b);
      }

      vec3 sampleGhostHighlights(vec2 uv, float aspect) {
        float dispersion = material_LensFlareShape.z;
        if (dispersion > 0.0) {
          vec2 radial = uv - 0.5;
          vec2 offset = radial * (dispersion / max(0.5, length(radial * vec2(aspect, 1.0))));
          return sampleDispersedHighlights(uv, offset);
        }
        return sampleHighlights(uv);
      }

      vec3 ghosts(vec2 uv, float aspect) {
        vec2 reflected = 0.5 - uv;
        float spacing = material_LensFlareShape.y;
        vec3 color = sampleGhostHighlights(0.5 + reflected, aspect) * (1.0 / 3.0);
        color += sampleGhostHighlights(0.5 + (1.0 + spacing) * reflected, aspect) * (1.0 / 3.0);
        color += sampleGhostHighlights(0.5 + (1.0 + 2.0 * spacing) * reflected, aspect) * (1.0 / 3.0);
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
        vec3 weights = material_LensFlareWeights;
        float aspect = material_LensFlareShape.x;
        vec3 color = vec3(0.0);
        if (weights.x > 0.0) {
          color += weights.x * ghosts(v.v_uv, aspect);
        }

        float starburstIntensity = material_LensFlareShape.w;
        if (weights.y > 0.0 || starburstIntensity > 0.0) {
          vec2 radial = (v.v_uv - 0.5) * vec2(aspect, 1.0);
          float radius = length(radial);
          vec2 direction = radial / max(radius, EPSILON);
          if (weights.y > 0.0) {
            vec2 halo = material_LensFlareHalo;
            float ring = 1.0 - smoothstep(0.0, halo.y, abs(radius - halo.x));
            if (ring > 0.0) {
              // The output ray keeps the channel offsets continuous across the ring.
              vec2 haloDirection = direction / vec2(aspect, 1.0);
              vec2 haloUV = v.v_uv - haloDirection * halo.x;
              float dispersion = material_LensFlareShape.z;
              vec3 highlights = dispersion > 0.0
                ? sampleDispersedHighlights(haloUV, haloDirection * dispersion)
                : sampleHighlights(haloUV);
              color += weights.y * ring * highlights;
            }
          }
          if (starburstIntensity > 0.0) {
            color *= starburst(direction, radius, starburstIntensity);
          }
        }
        if (weights.z > 0.0) {
          vec3 streak = texture2D(material_LensFlareStreakTexture, v.v_uv).rgb;
          color += weights.z * streak * viewportFeather(v.v_uv);
        }
        gl_FragColor = vec4(min(color, vec3(HDR_SAFE_MAX)), 0.0);
      }
    }

    Pass "Soft Lens Flare" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      mediump sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;

      void frag(Varyings v) {
        // Four bilinear taps implement a separable 3x3 tent at quarter resolution.
        vec2 t = renderer_texelSize.xy * 0.5;
        mediump vec3 color = texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, t.y)).rgb * 0.25;
        gl_FragColor = vec4(color, 0.0);
      }
    }

    Pass "Karis Downsample" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      mediump sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;

      // Inverse-brightness weighting from Brian Karis's Tone Mapping notes.
      // https://graphicrants.blogspot.com/2013/12/tone-mapping.html
      highp vec4 karisWeightedSample(mediump vec3 color) {
        color = max(mix(vec3(0.0), color, lessThanEqual(abs(color), vec3(HALF_MAX))), vec3(0.0));
        highp float brightness = max3(color);
        highp float weight = 1.0 / (1.0 + brightness);
        return vec4(color * weight, weight);
      }

      void frag(Varyings v) {
        // At 2x, the bilinear taps give a [1, 3, 3, 1] kernel along each axis.
        vec2 t = renderer_texelSize.xy * 0.75;
        highp vec4 sum = karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, -t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, -t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, t.y)).rgb);
        mediump vec3 color = min(sum.rgb / sum.a, vec3(HALF_MAX));
        gl_FragColor = vec4(color, 0.0);
      }
    }
  }
}
