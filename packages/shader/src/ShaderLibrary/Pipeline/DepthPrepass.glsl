#ifndef DEPTH_PREPASS_INCLUDED
#define DEPTH_PREPASS_INCLUDED

#if defined(MATERIAL_IS_ALPHA_CUTOFF) && defined(RENDERER_ENABLE_VERTEXCOLOR) && !defined(MATERIAL_OMIT_VERTEX_COLOR)
  #define DEPTH_PREPASS_NEED_VERTEX_ALPHA
#endif

#if (defined(MATERIAL_IS_ALPHA_CUTOFF) && defined(MATERIAL_HAS_BASETEXTURE)) || defined(DEPTH_PREPASS_EXTRA_UV)
  #define DEPTH_PREPASS_NEED_UV
#endif

#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Common/Attributes.glsl"
#include "ShaderLibrary/Skin/Skin.glsl"
#include "ShaderLibrary/Skin/BlendShape.glsl"

#if defined(DEPTH_PREPASS_NEED_UV) && defined(MATERIAL_NEED_TILING_OFFSET)
  vec4 material_TilingOffset;
#endif

#ifdef MATERIAL_IS_ALPHA_CUTOFF
  vec4 material_BaseColor;
  float material_AlphaCutoff;
  #ifdef MATERIAL_HAS_BASETEXTURE
    sampler2D material_BaseTexture;
  #endif
#endif

#ifdef DEPTH_PREPASS_NEED_UV
  vec2 getDepthPrepassUV(Attributes attributes) {
    #ifdef RENDERER_HAS_UV
      vec2 uv = attributes.TEXCOORD_0;
    #else
      vec2 uv = vec2(0.0);
    #endif
    #ifdef MATERIAL_NEED_TILING_OFFSET
      uv = uv * material_TilingOffset.xy + material_TilingOffset.zw;
    #endif
    return uv;
  }
#endif

#ifdef MATERIAL_IS_ALPHA_CUTOFF
  void applyDepthPrepassAlphaCutoff(vec2 uv, float vertexAlpha) {
    float alpha = material_BaseColor.a;
    #ifdef MATERIAL_HAS_BASETEXTURE
      alpha *= texture2D(material_BaseTexture, uv).a;
    #endif
    #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
      alpha *= vertexAlpha;
    #endif
    if (alpha < material_AlphaCutoff) {
      discard;
    }
  }
#endif

struct DepthOnlyVaryings {
  #ifdef DEPTH_PREPASS_NEED_UV
    vec2 uv;
  #endif
  #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
    float vertexAlpha;
  #endif
};

DepthOnlyVaryings depthOnlyVertex(Attributes attributes) {
  DepthOnlyVaryings varyings;
  vec4 position = vec4(attributes.POSITION, 1.0);

  #ifdef RENDERER_HAS_BLENDSHAPE
    #ifdef RENDERER_HAS_NORMAL
      // Dummy normal/tangent satisfies calculateBlendShape signature without reading unused vertex attributes.
      vec3 normal = vec3(0.0);
      #ifdef RENDERER_HAS_TANGENT
        vec4 tangent = vec4(0.0);
      #endif
    #endif
    calculateBlendShape(attributes, position
      #ifdef RENDERER_HAS_NORMAL
        , normal
        #ifdef RENDERER_HAS_TANGENT
          , tangent
        #endif
      #endif
    );
  #endif

  #ifdef RENDERER_HAS_SKIN
    mat4 skinMatrix = getSkinMatrix(attributes);
    position = skinMatrix * position;
  #endif

  #ifdef DEPTH_PREPASS_NEED_UV
    varyings.uv = getDepthPrepassUV(attributes);
  #endif

  #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
    varyings.vertexAlpha = attributes.COLOR_0.a;
  #endif

  gl_Position = renderer_MVPMat * position;
  return varyings;
}

void depthOnlyFragment(DepthOnlyVaryings varyings) {
  #ifdef MATERIAL_IS_ALPHA_CUTOFF
    #ifdef DEPTH_PREPASS_NEED_UV
      vec2 uv = varyings.uv;
    #else
      vec2 uv = vec2(0.0);
    #endif
    #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
      float vertexAlpha = varyings.vertexAlpha;
    #else
      float vertexAlpha = 1.0;
    #endif
    applyDepthPrepassAlphaCutoff(uv, vertexAlpha);
  #endif
}

#endif
