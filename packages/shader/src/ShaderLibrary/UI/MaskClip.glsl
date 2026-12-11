#if defined(RENDERER_UI_MASK) || defined(RENDERER_UI_MASK_EXTENDED)
#include "ShaderLibrary/UI/MaskSampling.glsl"
vec4 renderElement_UIFragCoordToNDC;
#ifdef RENDERER_UI_MASK_EXTENDED
mat4 renderElement_UIMaskPlanes[8];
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
mat4 renderElement_UIMaskPlanes[4];
vec4 renderElement_UIMaskUV;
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

// A zero type disables the slot. Its sign selects Inside or Outside and its magnitude distinguishes Rect and Sprite.
void clipUIPlane(int index, sampler2D tex, vec4 uvRect, bool allowSprite, vec4 samplePoint, vec2 tolerance) {
  mat4 plane = renderElement_UIMaskPlanes[index];
  vec4 sampling = plane[3];
  float mode = sampling.w;
  if (mode == 0.0) return;
  vec4 q = plane * samplePoint;
  bool covered = insideUIQuad(plane, q, tolerance);
  if (allowSprite && abs(mode) == 2.0) {
    vec2 unitXY = q.xy;
    #ifndef CAMERA_UI_OVERLAY
      unitXY /= (q.z == 0.0 ? 1.0 : q.z);
    #endif
    covered = sampleUIMask(tex, unitXY, uvRect, sampling, covered);
  }
  if (covered != (mode > 0.0)) discard;
}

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
    clipUIPlane(0, renderElement_UIExtendedTexture0, renderElement_UIExtendedUVs[0], true, samplePoint, sampleTolerance);
    clipUIPlane(1, renderElement_UIExtendedTexture1, renderElement_UIExtendedUVs[1], true, samplePoint, sampleTolerance);
    clipUIPlane(2, renderElement_UIExtendedTexture2, renderElement_UIExtendedUVs[2], true, samplePoint, sampleTolerance);
    clipUIPlane(3, renderElement_UIExtendedTexture3, renderElement_UIExtendedUVs[3], true, samplePoint, sampleTolerance);
    clipUIPlane(4, renderElement_UIExtendedTexture4, renderElement_UIExtendedUVs[4], true, samplePoint, sampleTolerance);
    clipUIPlane(5, renderElement_UIExtendedTexture5, renderElement_UIExtendedUVs[5], true, samplePoint, sampleTolerance);
    clipUIPlane(6, renderElement_UIExtendedTexture6, renderElement_UIExtendedUVs[6], true, samplePoint, sampleTolerance);
    clipUIPlane(7, renderElement_UIExtendedTexture7, renderElement_UIExtendedUVs[7], true, samplePoint, sampleTolerance);
  #else
    clipUIPlane(0, renderElement_UIMaskTexture, renderElement_UIMaskUV, false, samplePoint, sampleTolerance);
    clipUIPlane(1, renderElement_UIMaskTexture, renderElement_UIMaskUV, false, samplePoint, sampleTolerance);
    clipUIPlane(2, renderElement_UIMaskTexture, renderElement_UIMaskUV, false, samplePoint, sampleTolerance);
    clipUIPlane(3, renderElement_UIMaskTexture, renderElement_UIMaskUV, true, samplePoint, sampleTolerance);
  #endif
}
#endif
