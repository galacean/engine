// Bottom-left to top-right decreases atlas V for upright sprites and increases it for clockwise-packed sprites.
bool sampleUIMask(sampler2D tex, vec2 unitXY, vec4 uvRect, vec4 sampling, bool inBounds) {
  if (!inBounds) return false;
  vec2 uv = mix(uvRect.xy, uvRect.zw, uvRect.w > uvRect.y ? unitXY.yx : unitXY);
  vec2 center = 0.5 * (uvRect.xy + uvRect.zw);
  vec2 lo = min(min(uvRect.xy, uvRect.zw) + sampling.xy, center);
  vec2 hi = max(max(uvRect.xy, uvRect.zw) - sampling.xy, center);
  return textureLod(tex, clamp(uv, lo, hi), 0.0).a >= sampling.z;
}
