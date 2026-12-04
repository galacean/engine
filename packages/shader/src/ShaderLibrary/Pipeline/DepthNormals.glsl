#ifndef DEPTH_NORMALS_INCLUDED
#define DEPTH_NORMALS_INCLUDED

#if defined(RENDERER_HAS_NORMAL) && defined(RENDERER_HAS_TANGENT) && defined(MATERIAL_HAS_NORMALTEXTURE)
  #define DEPTH_PREPASS_NEED_VERTEX_TANGENT
#endif

#if !defined(RENDERER_HAS_NORMAL) || (defined(MATERIAL_HAS_NORMALTEXTURE) && !defined(DEPTH_PREPASS_NEED_VERTEX_TANGENT))
  #define DEPTH_PREPASS_NEED_POSITION_WS
#endif

#if defined(MATERIAL_HAS_NORMALTEXTURE) || (defined(MATERIAL_HAS_ROUGHNESS) && defined(MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE))
  #define DEPTH_PREPASS_EXTRA_UV
#endif

#include "ShaderLibrary/Pipeline/DepthPrepass.glsl"
#include "ShaderLibrary/Common/Normal.glsl"
#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"

#ifdef MATERIAL_HAS_NORMALTEXTURE
  float material_NormalIntensity;
  sampler2D material_NormalTexture;
#endif

#ifdef MATERIAL_HAS_ROUGHNESS
  #include "ShaderLibrary/PBR/Roughness.glsl"
  float camera_DepthNormalsRoughness;
  float material_Roughness;
  #ifdef MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE
    sampler2D material_RoughnessMetallicTexture;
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
  #ifdef RENDERER_HAS_NORMAL
    vec3 normalWS;
    #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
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
    #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
      vec4 tangent = attributes.TANGENT;
    #endif
  #endif

  #ifdef RENDERER_HAS_BLENDSHAPE
    #ifdef RENDERER_HAS_NORMAL
      // Dummy tangent satisfies calculateBlendShape signature without reading attributes.TANGENT.
      #if defined(RENDERER_HAS_TANGENT) && !defined(DEPTH_PREPASS_NEED_VERTEX_TANGENT)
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
      #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
        applySkinTBN(skinMatrix, normal, tangent);
      #else
        applySkinNormal(skinMatrix, normal);
      #endif
    #endif
  #endif

  #ifdef RENDERER_HAS_NORMAL
    mat3 normalMat = mat3(renderer_NormalMat);
    #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
      mat3 tbn = getWorldTBN(normalMat, normal, tangent);
      varyings.tangentWS = tbn[0];
      varyings.bitangentWS = tbn[1];
      varyings.normalWS = tbn[2];
    #else
      varyings.normalWS = normalize(normalMat * normal);
    #endif
  #endif

  #ifdef DEPTH_PREPASS_NEED_POSITION_WS
    vec4 positionWS = renderer_ModelMat * position;
    varyings.positionWS = positionWS.xyz / positionWS.w;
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

void depthNormalsFragment(Varyings varyings) {
  #ifdef DEPTH_PREPASS_NEED_UV
    vec2 uv = varyings.uv;
  #endif

  #ifdef MATERIAL_IS_ALPHA_CUTOFF
    #ifndef DEPTH_PREPASS_NEED_UV
      vec2 uv = vec2(0.0);
    #endif
    #ifdef DEPTH_PREPASS_NEED_VERTEX_ALPHA
      float vertexAlpha = varyings.vertexAlpha;
    #else
      float vertexAlpha = 1.0;
    #endif
    applyDepthPrepassAlphaCutoff(uv, vertexAlpha);
  #endif

  bool frontFacing = gl_FrontFacing;
  #ifdef MATERIAL_HAS_NORMALTEXTURE
    #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
      mat3 tbn = mat3(varyings.tangentWS, varyings.bitangentWS, varyings.normalWS);
    #else
      // Pass unflipped geometric normal to match vertex TBN; getNormalByNormalTexture applies frontFacing once.
      #ifdef RENDERER_HAS_NORMAL
        vec3 geoNormal = normalize(varyings.normalWS);
      #else
        vec3 geoNormal = normalize(cross(dFdx(varyings.positionWS), dFdy(varyings.positionWS))) * camera_ProjectionParams.x * (float(frontFacing) * 2.0 - 1.0);
      #endif
      mat3 tbn = getTBNByDerivatives(uv, geoNormal, varyings.positionWS, frontFacing);
    #endif
    vec3 surfaceNormal = getNormalByNormalTexture(tbn, material_NormalTexture, material_NormalIntensity, uv, frontFacing);
  #elif defined(RENDERER_HAS_NORMAL)
    vec3 surfaceNormal = normalize(varyings.normalWS) * (float(frontFacing) * 2.0 - 1.0);
  #else
    vec3 surfaceNormal = normalize(cross(dFdx(varyings.positionWS), dFdy(varyings.positionWS))) * camera_ProjectionParams.x;
  #endif

  #ifdef MATERIAL_HAS_ROUGHNESS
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
