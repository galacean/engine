#ifndef DEPTH_NORMALS_INCLUDED
#define DEPTH_NORMALS_INCLUDED

#if defined(RENDERER_HAS_NORMAL) && defined(RENDERER_HAS_TANGENT) && defined(MATERIAL_HAS_NORMALTEXTURE)
  #define NEED_VERTEX_TANGENT
#endif

#if !defined(RENDERER_HAS_NORMAL) || (defined(MATERIAL_HAS_NORMALTEXTURE) && !defined(NEED_VERTEX_TANGENT))
  #define NEED_POSITION_WS
#endif

#if (defined(MATERIAL_IS_ALPHA_CUTOFF) && defined(MATERIAL_HAS_BASETEXTURE)) || defined(MATERIAL_HAS_NORMALTEXTURE) || (defined(DEPTH_NORMALS_PBR) && defined(MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE))
  #define NEED_UV
#endif

#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Normal.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Common/Attributes.glsl"
#include "ShaderLibrary/Skin/Skin.glsl"
#include "ShaderLibrary/Skin/BlendShape.glsl"
#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"

#if defined(NEED_UV) && (defined(DEPTH_NORMALS_PBR) || defined(MATERIAL_NEED_TILING_OFFSET))
  vec4 material_TilingOffset;
#endif

#ifdef MATERIAL_IS_ALPHA_CUTOFF
  vec4 material_BaseColor;
  float material_AlphaCutoff;
  #ifdef MATERIAL_HAS_BASETEXTURE
    sampler2D material_BaseTexture;
  #endif
#endif

#ifdef MATERIAL_HAS_NORMALTEXTURE
  float material_NormalIntensity;
  sampler2D material_NormalTexture;
#endif

#ifdef DEPTH_NORMALS_PBR
  #include "ShaderLibrary/PBR/Roughness.glsl"
  float camera_DepthNormalsRoughness;
  float material_Roughness;
  #ifdef MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE
    sampler2D material_RoughnessMetallicTexture;
  #endif
#endif

struct Varyings {
  #ifdef NEED_UV
    vec2 uv;
  #endif
  #if defined(MATERIAL_IS_ALPHA_CUTOFF) && defined(RENDERER_ENABLE_VERTEXCOLOR) && !defined(DEPTH_OMIT_VERTEX_COLOR)
    float vertexAlpha;
  #endif
  #ifdef NEED_POSITION_WS
    vec3 positionWS;
  #endif
  #ifdef RENDERER_HAS_NORMAL
    vec3 normalWS;
    #ifdef NEED_VERTEX_TANGENT
      vec3 tangentWS;
      vec3 bitangentWS;
    #endif
  #endif
};

Varyings depthNormalsVertex(Attributes attributes) {
  Varyings varyings;
  vec4 position = vec4(attributes.POSITION, 1.0);

  #ifdef RENDERER_HAS_NORMAL
    vec3 normal = attributes.NORMAL;
    #ifdef NEED_VERTEX_TANGENT
      vec4 tangent = attributes.TANGENT;
    #endif
  #endif

  #ifdef RENDERER_HAS_BLENDSHAPE
    #ifdef RENDERER_HAS_NORMAL
      // Dummy tangent satisfies calculateBlendShape signature without reading attributes.TANGENT.
      #if defined(RENDERER_HAS_TANGENT) && !defined(NEED_VERTEX_TANGENT)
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
    #ifdef RENDERER_HAS_NORMAL
      mat3 skinMat3 = mat3(skinMatrix);
      mat3 skinNormalMatrix = inverse(skinMat3);
      normal = normal * skinNormalMatrix;
      #ifdef NEED_VERTEX_TANGENT
        tangent.xyz = skinMat3 * tangent.xyz;
        tangent.w = determinant(skinMat3) < 0.0 ? -tangent.w : tangent.w;
      #endif
    #endif
  #endif

  #ifdef RENDERER_HAS_NORMAL
    mat3 normalMat = mat3(renderer_NormalMat);
    varyings.normalWS = normalize(normalMat * normal);
    #ifdef NEED_VERTEX_TANGENT
      mat3 modelMat = mat3(renderer_ModelMat);
      vec3 tangentWS = modelMat * tangent.xyz;
      tangentWS = normalize(tangentWS - varyings.normalWS * dot(varyings.normalWS, tangentWS));
      float tangentSign = tangent.w * (determinant(modelMat) < 0.0 ? -1.0 : 1.0);
      varyings.tangentWS = tangentWS;
      varyings.bitangentWS = cross(varyings.normalWS, tangentWS) * tangentSign;
    #endif
  #endif

  #ifdef NEED_POSITION_WS
    vec4 positionWS = renderer_ModelMat * position;
    varyings.positionWS = positionWS.xyz / positionWS.w;
  #endif

  #ifdef NEED_UV
    #ifdef RENDERER_HAS_UV
      vec2 uv = attributes.TEXCOORD_0;
    #else
      vec2 uv = vec2(0.0);
    #endif
    #if defined(DEPTH_NORMALS_PBR) || defined(MATERIAL_NEED_TILING_OFFSET)
      uv = uv * material_TilingOffset.xy + material_TilingOffset.zw;
    #endif
    varyings.uv = uv;
  #endif

  #if defined(MATERIAL_IS_ALPHA_CUTOFF) && defined(RENDERER_ENABLE_VERTEXCOLOR) && !defined(DEPTH_OMIT_VERTEX_COLOR)
    varyings.vertexAlpha = attributes.COLOR_0.a;
  #endif

  gl_Position = renderer_MVPMat * position;
  return varyings;
}

void depthNormalsFragment(Varyings varyings) {
  #ifdef NEED_UV
    vec2 uv = varyings.uv;
  #endif

  #ifdef MATERIAL_IS_ALPHA_CUTOFF
    float alpha = material_BaseColor.a;
    #ifdef MATERIAL_HAS_BASETEXTURE
      alpha *= texture2D(material_BaseTexture, uv).a;
    #endif
    #if defined(RENDERER_ENABLE_VERTEXCOLOR) && !defined(DEPTH_OMIT_VERTEX_COLOR)
      alpha *= varyings.vertexAlpha;
    #endif
    if (alpha < material_AlphaCutoff) {
      discard;
    }
  #endif

  bool frontFacing = gl_FrontFacing;
  #ifdef MATERIAL_HAS_NORMALTEXTURE
    #ifdef NEED_VERTEX_TANGENT
      mat3 tbn = mat3(varyings.tangentWS, varyings.bitangentWS, varyings.normalWS);
    #else
      // Pass unflipped geometric normal to match vertex TBN; getNormalByNormalTexture applies frontFacing once.
      #ifdef RENDERER_HAS_NORMAL
        vec3 geoNormal = normalize(varyings.normalWS);
      #else
        vec3 geoNormal = getWorldNormalFromDerivatives(varyings.positionWS) * (float(frontFacing) * 2.0 - 1.0);
      #endif
      mat3 tbn = getTBNByDerivatives(uv, geoNormal, varyings.positionWS, frontFacing);
    #endif
    vec3 surfaceNormal = getNormalByNormalTexture(tbn, material_NormalTexture, material_NormalIntensity, uv, frontFacing);
  #elif defined(RENDERER_HAS_NORMAL)
    vec3 surfaceNormal = getWorldNormalFromVertex(varyings.normalWS, frontFacing);
  #else
    vec3 surfaceNormal = getWorldNormalFromDerivatives(varyings.positionWS);
  #endif

  #ifdef DEPTH_NORMALS_PBR
    float roughness = 1.0;
    if (camera_DepthNormalsRoughness > 0.5) {
      roughness = material_Roughness;
      #ifdef MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE
        roughness *= texture2D(material_RoughnessMetallicTexture, uv).g;
      #endif
      roughness = getEffectiveRoughness(roughness, surfaceNormal);
    }
    gl_FragColor = packDepthNormals(surfaceNormal, roughness);
  #else
    gl_FragColor = packDepthNormals(surfaceNormal, 1.0);
  #endif
}

#endif
