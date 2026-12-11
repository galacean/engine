#if defined(RENDERER_UI_MASK) || defined(RENDERER_UI_MASK_EXTENDED)
#include "ShaderLibrary/UI/MaskSampling.glsl"
vec4 renderElement_UIFragCoordToNDC;
#ifdef RENDERER_UI_MASK_EXTENDED
mat4 renderElement_UIExtendedPlanes[8];
vec4 renderElement_UIExtendedUVs[8];
sampler2D renderElement_UIExtendedTexture0;
sampler2D renderElement_UIExtendedTexture1;
sampler2D renderElement_UIExtendedTexture2;
sampler2D renderElement_UIExtendedTexture3;
sampler2D renderElement_UIExtendedTexture4;
sampler2D renderElement_UIExtendedTexture5;
sampler2D renderElement_UIExtendedTexture6;
sampler2D renderElement_UIExtendedTexture7;
#else
vec4 renderElement_UIMaskDirections;
mat4 renderElement_UIMaskRect0;
mat4 renderElement_UIMaskRect1;
mat4 renderElement_UIMaskRect2;
mat4 renderElement_UIMaskSprite;
vec4 renderElement_UIMaskUV;
vec4 renderElement_UIMaskSampling;
sampler2D renderElement_UIMaskTexture;
#endif

// On an edge, the inward normal chooses the same owner as single-sample stencil rasterization.
// Allow for float roundoff in the shared sample coordinates, independent of either tile's size.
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

#ifdef RENDERER_UI_MASK_EXTENDED
// The inverse projection occupies three columns. The fourth describes sampling and clip direction.
void clipExtendedUIPlane(int index, sampler2D tex, vec4 samplePoint, vec2 tolerance) {
  mat4 plane = renderElement_UIExtendedPlanes[index];
  vec4 sampling = plane[3];
  float mode = sampling.w;
  if (mode == 0.0) return;
  vec4 q = plane * samplePoint;
  bool covered = insideUIQuad(plane, q, tolerance);
  if (abs(mode) == 2.0) {
    vec2 unitXY = q.xy;
    #ifndef CAMERA_UI_OVERLAY
      unitXY /= (q.z == 0.0 ? 1.0 : q.z);
    #endif
    covered = sampleUIMask(tex, unitXY, renderElement_UIExtendedUVs[index], sampling, covered);
  }
  if (covered != (mode > 0.0)) discard;
}
#endif

// 【Mask】 Shader 裁剪核心 · 先测 3 个低开销矩形算术槽，再做 Sprite 纹理 textureLod 采样，不满足则 discard。
void clipUI() {
  vec3 p = vec3(gl_FragCoord.xy * renderElement_UIFragCoordToNDC.xy + renderElement_UIFragCoordToNDC.zw, 1.0);
  vec4 samplePoint = vec4(p, 0.0);
  #ifdef CAMERA_UI_OVERLAY
    // Canvas pixels: keep the edge tie band smaller than half a 1/256-pixel raster step.
    vec2 sampleTolerance = vec2(1.0 / 1024.0);
  #else
    vec2 sampleTolerance = (vec2(1.0) + abs(p.xy)) * 4.7683716e-7;
  #endif
  #ifdef RENDERER_UI_MASK_EXTENDED
    clipExtendedUIPlane(0, renderElement_UIExtendedTexture0, samplePoint, sampleTolerance);
    clipExtendedUIPlane(1, renderElement_UIExtendedTexture1, samplePoint, sampleTolerance);
    clipExtendedUIPlane(2, renderElement_UIExtendedTexture2, samplePoint, sampleTolerance);
    clipExtendedUIPlane(3, renderElement_UIExtendedTexture3, samplePoint, sampleTolerance);
    clipExtendedUIPlane(4, renderElement_UIExtendedTexture4, samplePoint, sampleTolerance);
    clipExtendedUIPlane(5, renderElement_UIExtendedTexture5, samplePoint, sampleTolerance);
    clipExtendedUIPlane(6, renderElement_UIExtendedTexture6, samplePoint, sampleTolerance);
    clipExtendedUIPlane(7, renderElement_UIExtendedTexture7, samplePoint, sampleTolerance);
  #else
  vec4 modes = renderElement_UIMaskDirections;
  if (modes.x != 0.0 && insideUIQuad(renderElement_UIMaskRect0, renderElement_UIMaskRect0 * samplePoint, sampleTolerance) != (modes.x > 0.0)) discard;
  if (modes.y != 0.0 && insideUIQuad(renderElement_UIMaskRect1, renderElement_UIMaskRect1 * samplePoint, sampleTolerance) != (modes.y > 0.0)) discard;
  if (modes.z != 0.0 && insideUIQuad(renderElement_UIMaskRect2, renderElement_UIMaskRect2 * samplePoint, sampleTolerance) != (modes.z > 0.0)) discard;
  if (modes.w != 0.0) {
    vec4 q = renderElement_UIMaskSprite * samplePoint;
    vec2 unitXY = q.xy;
    #ifndef CAMERA_UI_OVERLAY
      unitXY /= (q.z == 0.0 ? 1.0 : q.z);
    #endif
    bool covered = sampleUIMask(renderElement_UIMaskTexture, unitXY, renderElement_UIMaskUV, renderElement_UIMaskSampling, insideUIQuad(renderElement_UIMaskSprite, q, sampleTolerance));
    if (covered != (modes.w > 0.0)) discard;
  }
  #endif
}
#endif
