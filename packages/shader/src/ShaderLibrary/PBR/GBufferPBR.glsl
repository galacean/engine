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

// G-buffer layout (all members must be vec4 with an explicit, unique location):
//   gb0: albedo.rgb + ambient occlusion (a)
//   gb1: octahedral-encoded world normal (rg) + roughness (b) + metallic (a)
//   gb2: emissive.rgb + coverage (a)
//   gb3: world-space position (rgb)
//   gb4: renderer layer mask packed into 4 bytes (low 16 bits, high 16 bits)
struct GBufferOutput {
  layout(location = 0) vec4 gb0;
  layout(location = 1) vec4 gb1;
  layout(location = 2) vec4 gb2;
  layout(location = 3) vec4 gb3;
  layout(location = 4) vec4 gb4;
};

// Declared locally instead of including Light.glsl: the G-buffer pass only needs the layer mask.
ivec4 renderer_Layer;

// Packs the two 16-bit halves of the layer mask into RGBA8 without losing a bit, so the
// full-screen lighting pass can evaluate Light.cullingMask per pixel instead of per draw call.
vec4 encodeLayerMask(ivec2 layer) {
  int low = layer.x;
  int high = layer.y;
  return vec4(
    float(low & 255),
    float((low >> 8) & 255),
    float(high & 255),
    float((high >> 8) & 255)
  ) / 255.0;
}

// Octahedral normal encoding: a unit vector becomes a 2-component value in [0, 1].
// Cheaper and far more precise than spherical coordinates at 8 bit per channel.
vec2 encodeNormalOctahedral(vec3 normal) {
  normal /= (abs(normal.x) + abs(normal.y) + abs(normal.z));
  vec2 encoded = normal.z >= 0.0 ? normal.xy : (1.0 - abs(normal.yx)) * sign(normal.xy);
  return encoded * 0.5 + 0.5;
}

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
