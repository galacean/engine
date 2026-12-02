Shader "PostProcess/LensFlare" {
  SubShader "Default" {
    // Start the soft knee above ordinary sky highlights at the default threshold.
    const float SOFT_KNEE_RATIO = 0.25;
    // Increasing the sampling scale moves successive ghosts inward and makes them smaller.
    const float GHOST_SCALE_STEP = 0.55;
    // Karis's HDR compression preserves RGB ratios while limiting bright ghost peaks.
    const float GHOST_SOFT_CAP = 5.0;
    // Halo dimensions are fractions of the viewport height.
    const float HALO_RADIUS = 0.34;
    const float HALO_HALF_THICKNESS = HALO_RADIUS / 4.0;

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
      highp float material_LensFlareThreshold;

      // Inverse-brightness weighting from Brian Karis's Tone Mapping notes.
      // https://graphicrants.blogspot.com/2013/12/tone-mapping.html
      highp vec4 karisWeightedSample(mediump vec3 color) {
        color = max(mix(vec3(0.0), color, lessThanEqual(abs(color), vec3(HALF_MAX))), vec3(0.0));
        highp float brightness = max3(color);
        highp float weight = 1.0 / (1.0 + brightness);
        return vec4(color * weight, weight);
      }

      float softKneeScale(float brightness, float threshold, float knee) {
        float excess = brightness - threshold;
        float softness = clamp(excess + knee, 0.0, 2.0 * knee);
        softness *= softness / (4.0 * knee + 1e-4);
        return max(excess, softness) / max(brightness, 1e-4);
      }

      void frag(Varyings v) {
        // Separate the bilinear footprints so an isolated hot texel cannot fill every tap.
        vec2 t = renderer_texelSize.xy;
        highp vec4 sum = karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, -t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, -t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, t.y)).rgb);
        mediump vec3 color = min(sum.rgb / sum.a, vec3(HDR_SAFE_MAX));
        float threshold = min(material_LensFlareThreshold, 2.0 * HDR_SAFE_MAX);
        float knee = SOFT_KNEE_RATIO * threshold;
        gl_FragColor = vec4(color * softKneeScale(max3(color), threshold, knee), 0.0);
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
      vec2 material_LensFlareShape; // aspect, chromatic aberration

      float viewportFeather(vec2 uv) {
        vec2 clamped = clamp(2.0 * uv - 1.0, -1.0, 1.0);
        vec2 edge = 1.0 - clamped * clamped;
        float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
        return edge.x * edge.y * inside;
      }

      vec3 sampleHighlights(vec2 uv) {
        return texture2D(renderer_BlitTexture, uv).rgb * viewportFeather(uv);
      }

      vec3 sampleDispersedHighlights(vec2 uv, vec2 offset) {
        return vec3(sampleHighlights(uv + offset).r, sampleHighlights(uv).g, sampleHighlights(uv - offset).b);
      }

      vec3 sampleGhostHighlights(vec2 uv, float aspect) {
        float dispersion = material_LensFlareShape.y;
        mediump vec3 color;
        if (dispersion > 0.0) {
          vec2 radial = uv - 0.5;
          vec2 offset = radial * (dispersion / max(0.5, length(radial * vec2(aspect, 1.0))));
          color = sampleDispersedHighlights(uv, offset);
        } else {
          color = sampleHighlights(uv);
        }
        return color * (GHOST_SOFT_CAP / (GHOST_SOFT_CAP + max3(color)));
      }

      vec3 ghosts(vec2 uv, float aspect) {
        const float middleScale = 1.0 + GHOST_SCALE_STEP;
        const float innerScale = 1.0 + 2.0 * GHOST_SCALE_STEP;
        const float weightSum = 1.0 + 1.0 / middleScale + 1.0 / innerScale;
        vec2 reflected = 0.5 - uv;
        vec3 color = sampleGhostHighlights(0.5 + reflected, aspect);
        color += sampleGhostHighlights(0.5 + middleScale * reflected, aspect) / middleScale;
        color += sampleGhostHighlights(0.5 + innerScale * reflected, aspect) / innerScale;
        return color / weightSum;
      }

      void frag(Varyings v) {
        vec3 weights = material_LensFlareWeights;
        float aspect = material_LensFlareShape.x;
        vec3 color = vec3(0.0);
        if (weights.x > 0.0) {
          color += weights.x * ghosts(v.v_uv, aspect);
        }

        if (weights.y > 0.0) {
          vec2 radial = v.v_uv - 0.5;
          float radius = length(radial * vec2(aspect, 1.0));
          float ring = 1.0 - smoothstep(0.0, HALO_HALF_THICKNESS, abs(radius - HALO_RADIUS));
          if (ring > 0.0) {
            // The output ray keeps the channel offsets continuous across the ring.
            vec2 haloDirection = radial / radius;
            vec2 haloUV = v.v_uv - haloDirection * HALO_RADIUS;
            float dispersion = material_LensFlareShape.y;
            vec3 highlights = dispersion > 0.0
              ? sampleDispersedHighlights(haloUV, haloDirection * dispersion)
              : sampleHighlights(haloUV);
            color += weights.y * ring * highlights;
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
        // Four bilinear taps implement a separable 3x3 tent.
        vec2 t = renderer_texelSize.xy * 0.5;
        mediump vec3 color = texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(t.x, t.y)).rgb * 0.25;
        gl_FragColor = vec4(color, 0.0);
      }
    }
  }
}
