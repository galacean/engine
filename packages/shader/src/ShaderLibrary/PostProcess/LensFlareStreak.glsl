#ifndef LENS_FLARE_STREAK_INCLUDED
#define LENS_FLARE_STREAK_INCLUDED

vec2 material_LensFlareStreakStep; // horizontal stride, vertical offset in UV

mediump vec3 sampleStreak(vec2 uv, mediump float weight) {
  // Blend with a virtual black texel beyond each horizontal edge.
  mediump float coverage = clamp(min(uv.x, 1.0 - uv.x) * renderer_texelSize.z + 0.5, 0.0, 1.0);
  return coverage > 0.0 ? texture2D(renderer_BlitTexture, uv).rgb * (coverage * weight) : vec3(0.0);
}

mediump vec3 sampleStreakPair(vec2 uv, vec2 offset, mediump float weight) {
  return sampleStreak(uv - offset, weight) + sampleStreak(uv + offset, weight);
}

#endif
