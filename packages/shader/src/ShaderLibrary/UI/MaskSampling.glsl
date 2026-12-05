// UV endpoints preserve the sprite's Y orientation. Only the texture lookup is inset.
bool sampleUIMask(sampler2D tex, vec2 unitXY, vec4 uvRect, vec4 sampling, bool inBounds) {
  vec2 uv = mix(uvRect.xy, uvRect.zw, unitXY);
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);
  vec2 center = 0.5 * (uvRect.xy + uvRect.zw);
  vec2 lo = min(min(uvRect.xy, uvRect.zw) + sampling.xy, center);
  vec2 hi = max(max(uvRect.xy, uvRect.zw) - sampling.xy, center);
  if (inBounds) {
    return textureGrad(tex, clamp(uv, lo, hi), dx, dy).a >= sampling.z;
  }
  return false;
}
