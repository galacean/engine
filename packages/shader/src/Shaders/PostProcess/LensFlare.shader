Shader "PostProcess/LensFlare" {
  SubShader "Default" {
    mediump sampler2D renderer_BlitTexture;
    vec4 renderer_texelSize;

    float material_LensFlareStreakStep;

    mediump vec3 sampleStreak(vec2 uv, mediump float weight) {
      // Blend with a virtual black texel beyond each horizontal edge.
      mediump float coverage = clamp(min(uv.x, 1.0 - uv.x) * renderer_texelSize.z + 0.5, 0.0, 1.0);
      return coverage > 0.0 ? texture2D(renderer_BlitTexture, uv).rgb * (coverage * weight) : vec3(0.0);
    }

    mediump vec3 sampleStreakPair(vec2 uv, vec2 offset, mediump float weight) {
      return sampleStreak(uv - offset, weight) + sampleStreak(uv + offset, weight);
    }

    vec3 compressFlare(vec3 color) {
      const float FLARE_LOG_KNEE = 0.45;
      float peak = max(max(color.r, color.g), color.b);
      float logInput = 1.0 + peak / FLARE_LOG_KNEE;
      // Reuse the rounded logarithm argument to keep the gain stable near zero.
      return logInput > 1.0 ? color * (log(logInput) / (logInput - 1.0)) : color;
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

      // Start the soft knee above ordinary sky highlights at the default threshold.
      const float SOFT_KNEE_RATIO = 0.25;

      float material_LensFlareThreshold;

      // Inverse-brightness weighting from Brian Karis's Tone Mapping notes.
      // https://graphicrants.blogspot.com/2013/12/tone-mapping.html
      vec4 karisWeightedSample(mediump vec3 color) {
        color = max(mix(vec3(0.0), color, lessThanEqual(abs(color), vec3(HALF_MAX))), vec3(0.0));
        float brightness = max3(color);
        float weight = 1.0 / (1.0 + brightness);
        return vec4(color * weight, weight);
      }

      float softKneeScale(float brightness, float threshold, float knee) {
        float excess = brightness - threshold;
        float softness = clamp(excess + knee, 0.0, 2.0 * knee);
        softness *= softness / (4.0 * knee + 1e-4);
        return max(excess, softness) / max(brightness, 1e-4);
      }

      void frag(Varyings v) {
        // Center the separated bilinear taps on disjoint texel pairs, including at odd sizes.
        vec2 t = renderer_texelSize.xy;
        vec2 center = floor(v.v_uv * renderer_texelSize.zw + 0.5) * t;
        vec4 sum = karisWeightedSample(texture2D(renderer_BlitTexture, center + vec2(-t.x, -t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, center + vec2(t.x, -t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, center + vec2(-t.x, t.y)).rgb);
        sum += karisWeightedSample(texture2D(renderer_BlitTexture, center + vec2(t.x, t.y)).rgb);
        mediump vec3 color = min(sum.rgb / sum.a, vec3(HDR_SAFE_MAX));
        float threshold = min(material_LensFlareThreshold, HDR_SAFE_MAX / (1.0 - SOFT_KNEE_RATIO));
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

      // Normalized symmetric Gaussian weights for sigma = 1.8.
      const mediump float STREAK_DOWNSAMPLE_CENTER_WEIGHT = 0.224174;
      const mediump vec4 STREAK_DOWNSAMPLE_WEIGHTS = vec4(0.192116, 0.120921, 0.055898, 0.018978);

      void frag(Varyings v) {
        vec2 stepUV = vec2(material_LensFlareStreakStep, 0.0);
        mediump vec3 color = sampleStreak(v.v_uv, STREAK_DOWNSAMPLE_CENTER_WEIGHT);
        color += sampleStreakPair(v.v_uv, stepUV, STREAK_DOWNSAMPLE_WEIGHTS.x);
        color += sampleStreakPair(v.v_uv, 2.0 * stepUV, STREAK_DOWNSAMPLE_WEIGHTS.y);
        color += sampleStreakPair(v.v_uv, 3.0 * stepUV, STREAK_DOWNSAMPLE_WEIGHTS.z);
        color += sampleStreakPair(v.v_uv, 4.0 * stepUV, STREAK_DOWNSAMPLE_WEIGHTS.w);
        gl_FragColor = vec4(min(color, vec3(HDR_SAFE_MAX)), 0.0);
      }
    }

    // 21-tap windowed exponential horizontal streak filter.
    Pass "Streak Blur" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      // Normalized exp(-2.7 * t) * cos(0.5 * PI * t)^1.3 weights with t = tap / 11.
      const mediump float STREAK_CENTER_WEIGHT = 0.163187;
      const mediump vec4 STREAK_WEIGHTS_1_TO_4 = vec4(0.125982, 0.094654, 0.069090, 0.048831);
      const mediump vec4 STREAK_WEIGHTS_5_TO_8 = vec4(0.033234, 0.021582, 0.013160, 0.007310);
      const mediump vec2 STREAK_WEIGHTS_9_TO_10 = vec2(0.003452, 0.001112);

      void frag(Varyings v) {
        vec2 stepUV = vec2(material_LensFlareStreakStep, 0.0);
        mediump vec3 color = sampleStreak(v.v_uv, STREAK_CENTER_WEIGHT);
        color += sampleStreakPair(v.v_uv, stepUV, STREAK_WEIGHTS_1_TO_4.x);
        color += sampleStreakPair(v.v_uv, 2.0 * stepUV, STREAK_WEIGHTS_1_TO_4.y);
        color += sampleStreakPair(v.v_uv, 3.0 * stepUV, STREAK_WEIGHTS_1_TO_4.z);
        color += sampleStreakPair(v.v_uv, 4.0 * stepUV, STREAK_WEIGHTS_1_TO_4.w);
        color += sampleStreakPair(v.v_uv, 5.0 * stepUV, STREAK_WEIGHTS_5_TO_8.x);
        color += sampleStreakPair(v.v_uv, 6.0 * stepUV, STREAK_WEIGHTS_5_TO_8.y);
        color += sampleStreakPair(v.v_uv, 7.0 * stepUV, STREAK_WEIGHTS_5_TO_8.z);
        color += sampleStreakPair(v.v_uv, 8.0 * stepUV, STREAK_WEIGHTS_5_TO_8.w);
        color += sampleStreakPair(v.v_uv, 9.0 * stepUV, STREAK_WEIGHTS_9_TO_10.x);
        color += sampleStreakPair(v.v_uv, 10.0 * stepUV, STREAK_WEIGHTS_9_TO_10.y);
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

      #ifdef LENS_FLARE_GHOST
        mediump sampler2D material_LensFlareGhostTexture;
      #endif
      #ifdef LENS_FLARE_HALO
        // Halo dimensions are fractions of the shorter viewport dimension.
        const float HALO_RADIUS = 0.34;
        const float HALO_HALF_THICKNESS = HALO_RADIUS / 4.0;
      #endif
      #ifdef LENS_FLARE_STREAK
        const mediump float STREAK_CORE_MIX = 0.08;
        mediump sampler2D material_LensFlareStreakTexture;
      #endif

      vec3 material_LensFlareWeights;
      vec2 material_LensFlareShape; // aspect ratio, dispersion as a fraction of the shorter viewport dimension

      float viewportFeather1D(float coord) {
        float clamped = clamp(2.0 * coord - 1.0, -1.0, 1.0);
        return 1.0 - clamped * clamped;
      }

      float viewportFeather(vec2 uv) {
        return viewportFeather1D(uv.x) * viewportFeather1D(uv.y);
      }

      #ifdef LENS_FLARE_HALO
      vec3 sampleHighlights(vec2 uv) {
        float feather = viewportFeather(uv);
        return feather > 0.0 ? compressFlare(texture2D(renderer_BlitTexture, uv).rgb) * feather : vec3(0.0);
      }

      vec3 sampleDispersedHighlights(vec2 uv, vec2 offset) {
        return vec3(sampleHighlights(uv + offset).r, sampleHighlights(uv).g, sampleHighlights(uv - offset).b);
      }
      #endif

      #ifdef LENS_FLARE_GHOST
      vec3 sampleGhost(vec2 uv) {
        float feather = viewportFeather(uv);
        return feather > 0.0 ? texture2D(material_LensFlareGhostTexture, uv).rgb * feather : vec3(0.0);
      }

      vec3 sampleGhostMip(vec2 uv, vec2 aspectScale) {
        float dispersion = material_LensFlareShape.y;
        if (dispersion > 0.0) {
          vec2 radial = uv - 0.5;
          vec2 offset = radial * (dispersion / max(0.5, length(radial * aspectScale)));
          return vec3(sampleGhost(uv + offset).r, sampleGhost(uv).g, sampleGhost(uv - offset).b);
        }
        return sampleGhost(uv);
      }

      vec3 ghosts(vec2 uv, vec2 aspectScale) {
        float rNorm = length((uv - 0.5) * aspectScale) * 2.0;
        float innerMask = smoothstep(0.34, 0.74, rNorm);
        float softCenter = mix(0.10, 1.0, smoothstep(0.28, 0.78, rNorm));

        vec2 reflected = 0.5 - uv;
        vec3 color = sampleGhostMip(0.5 + 1.42 * reflected, aspectScale) * vec3(0.84, 0.98, 1.14) * (0.45 * innerMask);
        color += sampleGhostMip(0.5 + reflected, aspectScale) * vec3(1.00, 0.95, 0.88) * (0.95 * softCenter);
        color += sampleGhostMip(0.5 + 0.72 * reflected, aspectScale) * vec3(1.06, 0.90, 0.86) * (0.72 * softCenter);
        color += sampleGhostMip(0.5 - 0.72 * reflected, aspectScale) * vec3(0.84, 0.96, 1.08) * (0.45 * softCenter);
        return color / 2.25;
      }
      #endif

      void frag(Varyings v) {
        vec3 weights = material_LensFlareWeights;
        float aspect = material_LensFlareShape.x;
        vec2 aspectScale = vec2(max(aspect, 1.0), max(1.0 / aspect, 1.0));
        vec3 color = vec3(0.0);
        #ifdef LENS_FLARE_GHOST
          color += weights.x * ghosts(v.v_uv, aspectScale);
        #endif

        #ifdef LENS_FLARE_HALO
          vec2 radial = v.v_uv - 0.5;
          float radius = length(radial * aspectScale);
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
        #endif

        #ifdef LENS_FLARE_STREAK
          mediump vec3 streak = texture2D(material_LensFlareStreakTexture, v.v_uv).rgb;
          mediump vec3 core = texture2D(renderer_BlitTexture, v.v_uv).rgb;
          color += weights.z * compressFlare(mix(streak, core, STREAK_CORE_MIX)) * viewportFeather1D(v.v_uv.y);
        #endif
        gl_FragColor = vec4(color, 0.0);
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

    Pass "Ghost Blur" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/PostProcess/PostCommon.glsl"

      vec2 material_LensFlareGhostStep;

      void frag(Varyings v) {
        // Pair adjacent taps of a sigma = 1.8 Gaussian (4.44 sigma radius) for nine bilinear samples.
        vec2 offset1 = 1.386283 * material_LensFlareGhostStep;
        vec2 offset2 = 3.253459 * material_LensFlareGhostStep;
        vec2 offset3 = 5.154788 * material_LensFlareGhostStep;
        vec2 offset4 = 7.089903 * material_LensFlareGhostStep;
        mediump vec3 color = texture2D(renderer_BlitTexture, v.v_uv).rgb * 0.221636;
        color += texture2D(renderer_BlitTexture, v.v_uv - offset1).rgb * 0.309492;
        color += texture2D(renderer_BlitTexture, v.v_uv + offset1).rgb * 0.309492;
        color += texture2D(renderer_BlitTexture, v.v_uv - offset2).rgb * 0.074028;
        color += texture2D(renderer_BlitTexture, v.v_uv + offset2).rgb * 0.074028;
        color += texture2D(renderer_BlitTexture, v.v_uv - offset3).rgb * 0.005535;
        color += texture2D(renderer_BlitTexture, v.v_uv + offset3).rgb * 0.005535;
        color += texture2D(renderer_BlitTexture, v.v_uv - offset4).rgb * 0.000127;
        color += texture2D(renderer_BlitTexture, v.v_uv + offset4).rgb * 0.000127;
        color = min(color, vec3(HDR_SAFE_MAX));
        // Compress on the final vertical pass so ghost taps interpolate in log space.
        if (material_LensFlareGhostStep.y > 0.0) {
          color = compressFlare(color);
        }
        gl_FragColor = vec4(color, 0.0);
      }
    }
  }
}
