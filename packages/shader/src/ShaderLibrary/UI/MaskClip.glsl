#ifdef RENDERER_UI_MASK
#include "ShaderLibrary/UI/MaskSampling.glsl"
vec4 renderElement_UIMaskDirections;
vec4 renderElement_UIMaskBounds;
mat4 renderElement_UIMaskRect0;
mat4 renderElement_UIMaskRect1;
mat4 renderElement_UIMaskRect2;
mat4 renderElement_UIMaskSprite;
vec4 renderElement_UIMaskUV;
vec4 renderElement_UIMaskSampling;
sampler2D renderElement_UIMaskTexture;

// On an edge, the inward normal chooses the same owner as single-sample stencil rasterization.
// Allow for float roundoff in the sample coordinates.
bool insideUIEdge(float e, vec2 g, vec2 sampleTolerance) {
  if (abs(e) > dot(abs(g), sampleTolerance)) return e > 0.0;
  return abs(g.x) > 1.0e-7 * abs(g.y) ? g.x > 0.0 : g.y * renderElement_UIFragCoordToNDC.y > 0.0;
}

// q = (unit.x/w, unit.y/w, 1/w, clip.z/w). Overlay has w=1 and clip.z=0.
bool insideUIQuad(mat4 m, vec4 q, vec2 sampleTolerance) {
  #ifndef CAMERA_UI_OVERLAY
    if (q.z <= 0.0 || abs(q.w) > 1.0) return false;
  #endif
  vec2 gx = vec2(m[0].x, m[1].x);
  vec2 gy = vec2(m[0].y, m[1].y);
  vec2 gw = vec2(m[0].z, m[1].z);
  return insideUIEdge(q.x, gx, sampleTolerance) && insideUIEdge(q.z - q.x, gw - gx, sampleTolerance) &&
         insideUIEdge(q.y, gy, sampleTolerance) && insideUIEdge(q.z - q.y, gw - gy, sampleTolerance);
}

// 【Mask】 Shader 裁剪核心 · 先测 3 个低开销矩形算术槽，再做 Sprite 纹理 textureLod 采样，不满足则 discard。
void clipUI() {
  vec4 samplePoint = uiMaskSamplePoint();
  #ifdef CAMERA_UI_OVERLAY
    // Canvas pixels: keep the edge tie band smaller than half a 1/256-pixel raster step.
    vec2 sampleTolerance = vec2(1.0 / 1024.0);
  #else
    vec2 sampleTolerance = (vec2(1.0) + abs(samplePoint.xy)) * 4.7683716e-7;
  #endif
  vec4 modes = renderElement_UIMaskDirections;
  if (modes.x == 2.0) {
    // Match insideUIEdge: the inclusive Y edge switches on flipped targets.
    vec4 b = renderElement_UIMaskBounds;
    vec2 p = samplePoint.xy;
    if (p.x < b.x - sampleTolerance.x || p.x >= b.z - sampleTolerance.x) discard;
    if (renderElement_UIFragCoordToNDC.y < 0.0) {
      if (p.y <= b.y + sampleTolerance.y || p.y > b.w + sampleTolerance.y) discard;
    } else if (p.y < b.y - sampleTolerance.y || p.y >= b.w - sampleTolerance.y) discard;
  } else if (modes.x != 0.0 && insideUIQuad(renderElement_UIMaskRect0, renderElement_UIMaskRect0 * samplePoint, sampleTolerance) != (modes.x > 0.0)) discard;
  if (modes.y != 0.0 && insideUIQuad(renderElement_UIMaskRect1, renderElement_UIMaskRect1 * samplePoint, sampleTolerance) != (modes.y > 0.0)) discard;
  if (modes.z != 0.0 && insideUIQuad(renderElement_UIMaskRect2, renderElement_UIMaskRect2 * samplePoint, sampleTolerance) != (modes.z > 0.0)) discard;
  if (modes.w != 0.0) {
    vec4 q = renderElement_UIMaskSprite * samplePoint;
    bool covered = sampleUIMask(renderElement_UIMaskTexture, uiMaskUnitXY(q), renderElement_UIMaskUV, renderElement_UIMaskSampling, insideUIQuad(renderElement_UIMaskSprite, q, sampleTolerance));
    if (covered != (modes.w > 0.0)) discard;
  }
}
#endif
