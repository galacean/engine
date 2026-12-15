#ifndef DEPTH_NORMALS_INCLUDED
#define DEPTH_NORMALS_INCLUDED

#ifdef RENDERER_HAS_NORMAL
  #define DEPTH_PREPASS_NEED_NORMAL
  #if defined(RENDERER_HAS_TANGENT) && defined(MATERIAL_HAS_NORMALTEXTURE)
    #define DEPTH_PREPASS_NEED_VERTEX_TANGENT
  #endif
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

// Keep normal and tangent reads in this entry so DepthOnly omits those vertex inputs.
Varyings depthNormalsVertex(Attributes attributes) {
  DepthVertex vertex;
  #ifdef DEPTH_PREPASS_NEED_NORMAL
    vertex.normal = attributes.NORMAL;
    #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
      vertex.tangent = attributes.TANGENT;
    #endif
  #endif

  Varyings varyings = depthPrepassVertex(attributes, vertex);
  #ifdef DEPTH_PREPASS_NEED_NORMAL
    mat3 normalMat = mat3(renderer_NormalMat);
    #ifdef DEPTH_PREPASS_NEED_VERTEX_TANGENT
      mat3 tbn = getWorldTBN(normalMat, vertex.normal, vertex.tangent);
      varyings.tangentWS = tbn[0];
      varyings.bitangentWS = tbn[1];
      varyings.normalWS = tbn[2];
    #else
      varyings.normalWS = normalize(normalMat * vertex.normal);
    #endif
  #endif

  #ifdef DEPTH_PREPASS_NEED_POSITION_WS
    vec4 positionWS = renderer_ModelMat * vertex.position;
    varyings.positionWS = positionWS.xyz / positionWS.w;
  #endif

  return varyings;
}

void depthNormalsFragment(Varyings varyings) {
  depthOnlyFragment(varyings);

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
      mat3 tbn = getTBNByDerivatives(varyings.uv, geoNormal, varyings.positionWS, frontFacing);
    #endif
    vec3 surfaceNormal = getNormalByNormalTexture(tbn, material_NormalTexture, material_NormalIntensity, varyings.uv, frontFacing);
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
        roughness *= texture2D(material_RoughnessMetallicTexture, varyings.uv).g;
      #endif
      roughness = getEffectiveRoughness(roughness, surfaceNormal);
    }
    gl_FragColor = packDepthNormals(surfaceNormal, roughness);
  #else
    gl_FragColor = packDepthNormals(surfaceNormal, 1.0);
  #endif
}

#endif
