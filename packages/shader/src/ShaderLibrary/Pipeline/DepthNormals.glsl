#ifndef DEPTH_NORMALS_INCLUDED
#define DEPTH_NORMALS_INCLUDED

#if defined(RENDERER_HAS_NORMAL) && !defined(MATERIAL_OMIT_NORMAL) && defined(RENDERER_HAS_TANGENT) && defined(MATERIAL_HAS_NORMALTEXTURE)
  #define NEED_VERTEX_TANGENT
#endif

#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Normal.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Common/Attributes.glsl"
#include "ShaderLibrary/Skin/Skin.glsl"
#include "ShaderLibrary/Skin/BlendShape.glsl"
#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
#include "ShaderLibrary/PBR/VertexPBR.glsl"

vec4 material_BaseColor;
float material_AlphaCutoff;
#ifdef MATERIAL_HAS_BASETEXTURE
  sampler2D material_BaseTexture;
#endif

float material_NormalIntensity;
#ifdef MATERIAL_HAS_NORMALTEXTURE
  sampler2D material_NormalTexture;
#endif

#ifdef DEPTH_NORMALS_PBR
  float material_Roughness;
  #ifdef MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE
    sampler2D material_RoughnessMetallicTexture;
  #endif
#endif

struct Varyings {
  vec2 uv;
  #ifdef RENDERER_ENABLE_VERTEXCOLOR
    float vertexAlpha;
  #endif
  vec3 positionWS;
  #if defined(RENDERER_HAS_NORMAL) && !defined(MATERIAL_OMIT_NORMAL)
    vec3 normalWS;
    #ifdef NEED_VERTEX_TANGENT
      vec3 tangentWS;
      vec3 bitangentWS;
    #endif
  #endif
};

Varyings depthNormalsVertex(Attributes attributes) {
  Varyings varyings;
  VertexInputs inputs = getVertexInputs(attributes);
  varyings.uv = getUV0(attributes);
  varyings.positionWS = inputs.positionWS;

  #if defined(RENDERER_HAS_NORMAL) && !defined(MATERIAL_OMIT_NORMAL)
    varyings.normalWS = inputs.normalWS;
    #ifdef NEED_VERTEX_TANGENT
      varyings.tangentWS = inputs.tangentWS;
      varyings.bitangentWS = inputs.bitangentWS;
    #endif
  #endif

  #ifdef RENDERER_ENABLE_VERTEXCOLOR
    varyings.vertexAlpha = attributes.COLOR_0.a;
  #endif

  gl_Position = renderer_MVPMat * inputs.positionOS;
  return varyings;
}

void depthNormalsFragment(Varyings varyings) {
  vec2 uv = varyings.uv;

  #ifdef MATERIAL_IS_ALPHA_CUTOFF
    float alpha = material_BaseColor.a;
    #ifdef MATERIAL_HAS_BASETEXTURE
      alpha *= texture2D(material_BaseTexture, uv).a;
    #endif
    #ifdef RENDERER_ENABLE_VERTEXCOLOR
      alpha *= varyings.vertexAlpha;
    #endif
    if (alpha < material_AlphaCutoff) {
      discard;
    }
  #endif

  bool frontFacing = gl_FrontFacing;
  #if defined(RENDERER_HAS_NORMAL) && !defined(MATERIAL_OMIT_NORMAL)
    vec3 surfaceNormal = getWorldNormalFromVertex(varyings.normalWS, frontFacing);
  #else
    vec3 surfaceNormal = getWorldNormalFromDerivatives(varyings.positionWS, frontFacing);
  #endif

  #ifdef MATERIAL_HAS_NORMALTEXTURE
    #ifdef NEED_VERTEX_TANGENT
      mat3 tbn = mat3(varyings.tangentWS, varyings.bitangentWS, varyings.normalWS);
    #else
      mat3 tbn = getTBNByDerivatives(uv, surfaceNormal, varyings.positionWS, frontFacing);
    #endif
    surfaceNormal = getNormalByNormalTexture(tbn, material_NormalTexture, material_NormalIntensity, uv, frontFacing);
  #endif

  #ifdef DEPTH_NORMALS_PBR
    float roughness = material_Roughness;
    #ifdef MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE
      roughness *= texture2D(material_RoughnessMetallicTexture, uv).g;
    #endif
    gl_FragColor = packDepthNormals(surfaceNormal, getEffectiveRoughness(roughness, surfaceNormal));
  #else
    gl_FragColor = packDepthNormals(surfaceNormal, 1.0);
  #endif
}

#endif
