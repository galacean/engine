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

struct Varyings {
  #ifdef DEPTH_PREPASS_NEED_UV
    vec2 uv;
  #endif
  #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
    float vertexAlpha;
  #endif
  #ifdef DEPTH_PREPASS_NEED_POSITION_WS
    vec3 positionWS;
  #endif
  #ifdef DEPTH_PREPASS_NEED_NORMAL
    vec3 normalWS;
    #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
      vec3 tangentWS;
      vec3 bitangentWS;
    #endif
  #endif
};

struct DepthVertex {
  vec4 position;
  #ifdef RENDERER_HAS_NORMAL
    vec3 normal;
    #ifdef RENDERER_HAS_TANGENT
      vec4 tangent;
    #endif
  #endif
};

Varyings depthPrepassVertex(Attributes attributes, inout DepthVertex vertex) {
  Varyings varyings;
  vertex.position = vec4(attributes.POSITION, 1.0);

  #ifdef RENDERER_HAS_BLENDSHAPE
    // The blend shape signature follows the mesh layout even when a pass omits normals or tangents.
    #if defined(RENDERER_HAS_NORMAL) && !defined(DEPTH_PREPASS_NEED_NORMAL)
      vertex.normal = vec3(0.0);
    #endif
    #if defined(RENDERER_HAS_NORMAL) && defined(RENDERER_HAS_TANGENT) && !defined(DEPTH_PREPASS_NEED_VERTEX_TANGENT)
      vertex.tangent = vec4(0.0);
    #endif
    calculateBlendShape(attributes, vertex.position
      #ifdef RENDERER_HAS_NORMAL
        , vertex.normal
        #ifdef RENDERER_HAS_TANGENT
          , vertex.tangent
        #endif
      #endif
    );
  #endif

  #ifdef RENDERER_HAS_SKIN
    mat4 skinMatrix = getSkinMatrix(attributes);
    vertex.position = skinMatrix * vertex.position;
    #ifdef DEPTH_PREPASS_NEED_NORMAL
      #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
        applySkinTBN(skinMatrix, vertex.normal, vertex.tangent);
      #else
        applySkinNormal(skinMatrix, vertex.normal);
      #endif
    #endif
  #endif

  #ifdef DEPTH_PREPASS_NEED_UV
    #ifdef RENDERER_HAS_UV
      vec2 uv = attributes.TEXCOORD_0;
    #else
      vec2 uv = vec2(0.0);
    #endif
    #ifdef MATERIAL_NEED_TILING_OFFSET
      uv = uv * material_TilingOffset.xy + material_TilingOffset.zw;
    #endif
    varyings.uv = uv;
  #endif

  #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
    varyings.vertexAlpha = attributes.COLOR_0.a;
  #endif

  gl_Position = renderer_MVPMat * vertex.position;
  return varyings;
}

Varyings depthOnlyVertex(Attributes attributes) {
  DepthVertex vertex;
  return depthPrepassVertex(attributes, vertex);
}

void depthOnlyFragment(Varyings varyings) {
  #ifdef MATERIAL_IS_ALPHA_CUTOFF
    float alpha = material_BaseColor.a;
    #ifdef MATERIAL_HAS_BASETEXTURE
      alpha *= texture2D(material_BaseTexture, varyings.uv).a;
    #endif
    #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
      alpha *= varyings.vertexAlpha;
    #endif
    if (alpha < material_AlphaCutoff) {
      discard;
    }
  #endif
}

#endif
