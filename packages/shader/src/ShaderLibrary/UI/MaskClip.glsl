#ifdef RENDERER_UI_RECT_MASK
#include "ShaderLibrary/Common/Common.glsl"
vec4 camera_UIClipViewport;

// Snap both edges to the first covered/excluded pixel of the bound viewport.
vec4 getUIClipPosition(vec4 position, vec4 bounds) {
  vec2 size = camera_UIClipViewport.zw;
  #ifdef CAMERA_UI_OVERLAY
    vec4 edges = ceil(bounds - (1.0 / 1024.0) - 0.5);
  #else
    // Mask bounds use the unflipped camera. Apply the target flip before breaking edge ties.
    vec4 b = camera_ProjectionParams.x < 0.0 ? vec4(bounds.x, -bounds.w, bounds.z, -bounds.y) : bounds;
    vec4 pixel = floor((b + 1.0) * (0.5 * size.xyxy));
    vec4 center = (pixel + 0.5 - 0.5 * size.xyxy) * (2.0 / size.xyxy);
    vec4 tolerance = (1.0 + abs(center)) * 4.7683716e-7;
    vec4 edges = pixel + (1.0 - step(b - tolerance, center));
  #endif
  edges = clamp(edges, vec4(0.0), size.xyxy);
  vec2 span = edges.zw - edges.xy;
  // Scale both sides by W for perspective interpolation. A zero span excludes every fragment.
  vec2 offset = size - edges.xy - edges.zw;
  return vec4(position.xy * size + position.w * offset, position.w * span);
}

void clipUIRect(vec4 relativePosition) {
  if (any(greaterThanEqual(abs(relativePosition.xy), relativePosition.zw))) discard;
}
#elif defined(RENDERER_UI_MASK)
#include "ShaderLibrary/UI/MaskSampling.glsl"
vec4 renderer_UIFragCoordToNDC;
vec4 renderer_UIMaskDirections;
vec4 renderer_UIMaskBounds;
mat4 renderer_UIMaskRect0;
mat4 renderer_UIMaskRect1;
mat4 renderer_UIMaskRect2;
mat4 renderer_UIMaskSprite;
vec4 renderer_UIMaskUV;
vec4 renderer_UIMaskSampling;
sampler2D renderer_UIMaskTexture;

// On an edge, the inward normal chooses the same owner as single-sample stencil rasterization.
// Allow for float roundoff in the sample coordinates.
bool insideUIEdge(float e, vec2 g, vec2 sampleTolerance) {
  if (abs(e) > dot(abs(g), sampleTolerance)) return e > 0.0;
  return abs(g.x) > 1.0e-7 * abs(g.y) ? g.x > 0.0 : g.y * renderer_UIFragCoordToNDC.y > 0.0;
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
  vec4 samplePoint = uiMaskSamplePoint(renderer_UIFragCoordToNDC);
  #ifdef CAMERA_UI_OVERLAY
    // Canvas pixels: keep the edge tie band smaller than half a 1/256-pixel raster step.
    vec2 sampleTolerance = vec2(1.0 / 1024.0);
  #else
    vec2 sampleTolerance = (vec2(1.0) + abs(samplePoint.xy)) * 4.7683716e-7;
  #endif
  vec4 modes = renderer_UIMaskDirections;
  if (modes.x == 2.0) {
    // Match insideUIEdge: the inclusive Y edge switches on flipped targets.
    vec4 b = renderer_UIMaskBounds;
    vec2 p = samplePoint.xy;
    if (p.x < b.x - sampleTolerance.x || p.x >= b.z - sampleTolerance.x) discard;
    if (renderer_UIFragCoordToNDC.y < 0.0) {
      if (p.y <= b.y + sampleTolerance.y || p.y > b.w + sampleTolerance.y) discard;
    } else if (p.y < b.y - sampleTolerance.y || p.y >= b.w - sampleTolerance.y) discard;
  } else if (modes.x != 0.0 && insideUIQuad(renderer_UIMaskRect0, renderer_UIMaskRect0 * samplePoint, sampleTolerance) != (modes.x > 0.0)) discard;
  if (modes.y != 0.0 && insideUIQuad(renderer_UIMaskRect1, renderer_UIMaskRect1 * samplePoint, sampleTolerance) != (modes.y > 0.0)) discard;
  if (modes.z != 0.0 && insideUIQuad(renderer_UIMaskRect2, renderer_UIMaskRect2 * samplePoint, sampleTolerance) != (modes.z > 0.0)) discard;
  if (modes.w != 0.0) {
    vec4 q = renderer_UIMaskSprite * samplePoint;
    bool covered = sampleUIMask(renderer_UIMaskTexture, uiMaskUnitXY(q), renderer_UIMaskUV, renderer_UIMaskSampling, insideUIQuad(renderer_UIMaskSprite, q, sampleTolerance));
    if (covered != (modes.w > 0.0)) discard;
  }
}
#endif
