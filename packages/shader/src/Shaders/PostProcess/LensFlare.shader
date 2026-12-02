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

    // Normalized symmetric Gaussian weights for sigma = 1.8.
    const mediump float STREAK_DOWNSAMPLE_CENTER_WEIGHT = 0.224174;
    const mediump vec4 STREAK_DOWNSAMPLE_WEIGHTS = vec4(0.192116, 0.120921, 0.055898, 0.018978);
    // Normalized exp(-2.7 * t) * cos(0.5 * PI * t)^1.3 weights with t = tap / 11.
    const mediump float STREAK_CENTER_WEIGHT = 0.163187;
    const mediump vec4 STREAK_WEIGHTS_1_TO_4 = vec4(0.125982, 0.094654, 0.069090, 0.048831);
    const mediump vec4 STREAK_WEIGHTS_5_TO_8 = vec4(0.033234, 0.021582, 0.013160, 0.007310);
    const mediump vec2 STREAK_WEIGHTS_9_TO_10 = vec2(0.003452, 0.001112);
    const mediump float STREAK_CORE_MIX = 0.08;

    mediump sampler2D renderer_BlitTexture;
    vec4 renderer_texelSize;
    vec2 material_LensFlareStreakStep; // horizontal stride, vertical offset in UV

    mediump vec3 sampleStreak(vec2 uv, mediump float weight) {
      // Blend with a virtual black texel beyond each horizontal edge.
      mediump float coverage = clamp(min(uv.x, 1.0 - uv.x) * renderer_texelSize.z + 0.5, 0.0, 1.0);
      return texture2D(renderer_BlitTexture, uv).rgb * (coverage * weight);
    }

    mediump vec3 sampleStreakPair(vec2 uv, vec2 offset, mediump float weight) {
      return sampleStreak(uv - offset, weight) + sampleStreak(uv + offset, weight);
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

    Pass "Streak Downsample" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      void frag(Varyings v) {
        vec2 center = v.v_uv + vec2(0.0, material_LensFlareStreakStep.y);
        vec2 stepUV = vec2(material_LensFlareStreakStep.x, 0.0);
        mediump vec3 color = sampleStreak(center, STREAK_DOWNSAMPLE_CENTER_WEIGHT);
        color += sampleStreakPair(center, stepUV, STREAK_DOWNSAMPLE_WEIGHTS.x);
        color += sampleStreakPair(center, 2.0 * stepUV, STREAK_DOWNSAMPLE_WEIGHTS.y);
        color += sampleStreakPair(center, 3.0 * stepUV, STREAK_DOWNSAMPLE_WEIGHTS.z);
        color += sampleStreakPair(center, 4.0 * stepUV, STREAK_DOWNSAMPLE_WEIGHTS.w);
        gl_FragColor = vec4(min(color, vec3(HDR_SAFE_MAX)), 0.0);
      }
    }

    // Windowed exponential streak filter proposed in #3307.
    // https://github.com/galacean/engine/pull/3307#issuecomment-7336528026
    Pass "Streak Blur" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      void frag(Varyings v) {
        vec2 center = v.v_uv + vec2(0.0, material_LensFlareStreakStep.y);
        vec2 stepUV = vec2(material_LensFlareStreakStep.x, 0.0);
        mediump vec3 color = sampleStreak(center, STREAK_CENTER_WEIGHT);
        color += sampleStreakPair(center, stepUV, STREAK_WEIGHTS_1_TO_4.x);
        color += sampleStreakPair(center, 2.0 * stepUV, STREAK_WEIGHTS_1_TO_4.y);
        color += sampleStreakPair(center, 3.0 * stepUV, STREAK_WEIGHTS_1_TO_4.z);
        color += sampleStreakPair(center, 4.0 * stepUV, STREAK_WEIGHTS_1_TO_4.w);
        color += sampleStreakPair(center, 5.0 * stepUV, STREAK_WEIGHTS_5_TO_8.x);
        color += sampleStreakPair(center, 6.0 * stepUV, STREAK_WEIGHTS_5_TO_8.y);
        color += sampleStreakPair(center, 7.0 * stepUV, STREAK_WEIGHTS_5_TO_8.z);
        color += sampleStreakPair(center, 8.0 * stepUV, STREAK_WEIGHTS_5_TO_8.w);
        color += sampleStreakPair(center, 9.0 * stepUV, STREAK_WEIGHTS_9_TO_10.x);
        color += sampleStreakPair(center, 10.0 * stepUV, STREAK_WEIGHTS_9_TO_10.y);
        gl_FragColor = vec4(min(color, vec3(HDR_SAFE_MAX)), 0.0);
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
          mediump vec3 streak = texture2D(material_LensFlareStreakTexture, v.v_uv).rgb;
          mediump vec3 core = texture2D(renderer_BlitTexture, v.v_uv).rgb;
          color += weights.z * mix(streak, core, STREAK_CORE_MIX) * viewportFeather(v.v_uv);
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
