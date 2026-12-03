// RG stores octahedral normals; B stores canopy visibility and A stores depth.
// Leaf weight is a separate R8 texture so filtering across bark/leaf boundaries
// cannot turn a material-ID transition into a black occlusion fringe.
vec2 impostorEncodeNormal(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  vec2 p = n.xy;
  if (n.z < 0.0) p = (1.0 - abs(p.yx)) * (step(vec2(0.0), p) * 2.0 - 1.0);
  return p * 0.5 + 0.5;
}

vec3 impostorDecodeNormal(vec2 encoded) {
  vec2 p = encoded * 2.0 - 1.0;
  vec3 n = vec3(p, 1.0 - abs(p.x) - abs(p.y));
  float t = max(-n.z, 0.0);
  n.xy -= (step(vec2(0.0), n.xy) * 2.0 - 1.0) * t;
  return normalize(n);
}

vec2 impostorSurfaceWeights(vec4 data, float leaf, float coverage) {
  return clamp(vec2(data.b, leaf) / max(coverage, 0.00001), 0.0, 1.0);
}
