#ifndef GBUFFER_PASS_PBR_INCLUDED
#define GBUFFER_PASS_PBR_INCLUDED

// Same tangent requirements as the forward pass: only pull tangents through the vertex
// stage when the surface really samples a tangent-space normal map, otherwise the fragment
// stage derives a tangent basis from dFdx / dFdy.
#if defined(RENDERER_HAS_NORMAL) && defined(RENDERER_HAS_TANGENT) && (defined(MATERIAL_HAS_NORMALTEXTURE) || defined(MATERIAL_HAS_CLEAR_COAT_NORMAL_TEXTURE))
    #define NEED_VERTEX_TANGENT
#endif

#if defined(MATERIAL_HAS_NORMALTEXTURE) || defined(MATERIAL_HAS_CLEAR_COAT_NORMAL_TEXTURE) || defined(MATERIAL_ENABLE_ANISOTROPY)
    #define NEED_TANGENT_SPACE
#endif

#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Common/Attributes.glsl"
#include "ShaderLibrary/Skin/Skin.glsl"
#include "ShaderLibrary/Skin/BlendShape.glsl"
#include "ShaderLibrary/PBR/BSDF.glsl"
#include "ShaderLibrary/PBR/VaryingsPBR.glsl"
#include "ShaderLibrary/PBR/VertexPBR.glsl"
#include "ShaderLibrary/PBR/FragmentPBR.glsl"
// G-buffer layout, layer-mask packing and normal encoding live in one shared file so every
// material (PBR / Unlit / BlinnPhong) writes the exact same attachments.
#include "ShaderLibrary/Pipeline/GBufferCommon.glsl"

Varyings GBufferPBRVertex(Attributes attributes) {
  Varyings varyings;

  varyings.uv = getUV0(attributes);
  #ifdef RENDERER_HAS_UV1
      varyings.uv1 = attributes.TEXCOORD_1;
  #endif

  #ifdef RENDERER_ENABLE_VERTEXCOLOR
    varyings.vertexColor = attributes.COLOR_0;
  #endif

  VertexInputs vertexInputs = getVertexInputs(attributes);

  varyings.positionWS = vertexInputs.positionWS;

  #ifdef RENDERER_HAS_NORMAL
    varyings.normalWS = vertexInputs.normalWS;
    #ifdef NEED_VERTEX_TANGENT
      varyings.tangentWS = vertexInputs.tangentWS;
      varyings.bitangentWS = vertexInputs.bitangentWS;
    #endif
  #endif

  gl_Position = renderer_MVPMat * vertexInputs.positionOS;
  varyings.positionCS = gl_Position;

  return varyings;
}

GBufferOutput GBufferPBRFragment(Varyings varyings) {
  // Get aoUV
  vec2 aoUV = varyings.uv;
  #if defined(MATERIAL_HAS_OCCLUSION_TEXTURE) && defined(RENDERER_HAS_UV1)
    if (material_OcclusionTextureCoord == 1.0) {
        aoUV = varyings.uv1;
    }
  #endif

  // Shares the surface evaluation with the forward pass, so albedo / normal / roughness /
  // metallic / emission can never drift between the two paths.
  SurfaceData surfaceData = getSurfaceData(varyings, aoUV, gl_FrontFacing);

  GBufferOutput output;
  output.gb0 = vec4(surfaceData.albedoColor, surfaceData.ambientOcclusion);
  output.gb1 = vec4(encodeNormalOctahedral(surfaceData.normal), surfaceData.roughness, surfaceData.metallic);
  output.gb2 = vec4(surfaceData.emissiveColor, 1.0);
  output.gb3 = vec4(surfaceData.position, 1.0);
  output.gb4 = encodeLayerMask(renderer_Layer.xy);

  return output;
}

#endif
