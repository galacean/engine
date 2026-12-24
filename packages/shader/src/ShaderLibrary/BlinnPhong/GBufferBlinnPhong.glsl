#ifndef GBUFFER_PASS_BLINNPHONG_INCLUDED
#define GBUFFER_PASS_BLINNPHONG_INCLUDED

#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Common/Attributes.glsl"
#include "ShaderLibrary/Common/Normal.glsl"
#include "ShaderLibrary/Skin/Skin.glsl"
#include "ShaderLibrary/Skin/BlendShape.glsl"
#include "ShaderLibrary/BlinnPhong/MobileBlinnPhong.glsl"
#include "ShaderLibrary/Pipeline/GBufferCommon.glsl"

#if defined(RENDERER_HAS_NORMAL) && defined(RENDERER_HAS_TANGENT) && defined(MATERIAL_HAS_NORMALTEXTURE)
    #define NEED_VERTEX_TANGENT
#endif

vec4 material_TilingOffset;

struct GBufferBlinnPhongVaryings {
    vec2 v_uv;
    vec3 v_pos;

    #ifdef RENDERER_ENABLE_VERTEXCOLOR
        vec4 v_color;
    #endif

    #ifdef RENDERER_HAS_NORMAL
        vec3 v_normalWS;
        #ifdef NEED_VERTEX_TANGENT
            vec3 v_tangentWS;
            vec3 v_bitangentWS;
        #endif
    #endif
};

GBufferBlinnPhongVaryings BlinnPhongGBufferVertex(Attributes attr) {
    GBufferBlinnPhongVaryings v;

    vec4 position = vec4(attr.POSITION, 1.0);

    #ifdef RENDERER_HAS_NORMAL
        vec3 normal = attr.NORMAL;
        #ifdef RENDERER_HAS_TANGENT
            vec4 tangent = attr.TANGENT;
        #endif
    #endif

    #ifdef RENDERER_HAS_BLENDSHAPE
        calculateBlendShape(attr, position
            #ifdef RENDERER_HAS_NORMAL
                , normal
                #ifdef RENDERER_HAS_TANGENT
                    , tangent
                #endif
            #endif
        );
    #endif

    #ifdef RENDERER_HAS_SKIN
        mat4 skinMatrix = getSkinMatrix(attr);
        position = skinMatrix * position;
        #if defined(RENDERER_HAS_NORMAL) && !defined(MATERIAL_OMIT_NORMAL)
            mat3 skinNormalMatrix = INVERSE_MAT(mat3(skinMatrix));
            normal = normal * skinNormalMatrix;
            #ifdef NEED_VERTEX_TANGENT
                tangent.xyz = tangent.xyz * skinNormalMatrix;
            #endif
        #endif
    #endif

    #ifdef RENDERER_HAS_UV
        v.v_uv = attr.TEXCOORD_0;
    #else
        v.v_uv = vec2(0.0);
    #endif
    #ifdef MATERIAL_NEED_TILING_OFFSET
        v.v_uv = v.v_uv * material_TilingOffset.xy + material_TilingOffset.zw;
    #endif

    #ifdef RENDERER_ENABLE_VERTEXCOLOR
        v.v_color = attr.COLOR_0;
    #endif

    #if defined(RENDERER_HAS_NORMAL) && !defined(MATERIAL_OMIT_NORMAL)
        v.v_normalWS = normalize(mat3(renderer_NormalMat) * normal);
        #ifdef NEED_VERTEX_TANGENT
            vec3 tangentWS = normalize(mat3(renderer_NormalMat) * tangent.xyz);
            v.v_tangentWS = tangentWS;
            v.v_bitangentWS = cross(v.v_normalWS, tangentWS) * tangent.w;
        #endif
    #endif

    vec4 worldPos = renderer_ModelMat * position;
    v.v_pos = worldPos.xyz / worldPos.w;

    gl_Position = renderer_MVPMat * position;

    return v;
}

GBufferOutput BlinnPhongGBufferFragment(GBufferBlinnPhongVaryings v) {
    vec4 ambient, emission, diffuse, specular;
    // The helper also bakes ambient into `ambient`; in the deferred path ambient is added by
    // the full-screen lighting pass, so that out value is deliberately ignored here.
    initBlinnPhongMaterial(v.v_uv, ambient, emission, diffuse, specular);

    #ifdef RENDERER_ENABLE_VERTEXCOLOR
        diffuse *= v.v_color;
    #endif

    #ifdef MATERIAL_IS_ALPHA_CUTOFF
        if (diffuse.a < material_AlphaCutoff) {
            discard;
        }
    #endif

    vec3 N = vec3(0.0, 0.0, 1.0);
    #ifdef RENDERER_HAS_NORMAL
        N = normalize(v.v_normalWS);
        #ifdef MATERIAL_HAS_NORMALTEXTURE
            #ifdef NEED_VERTEX_TANGENT
                mat3 tbn = mat3(v.v_tangentWS, v.v_bitangentWS, v.v_normalWS);
            #else
                mat3 tbn = getTBNByDerivatives(v.v_uv, N, v.v_pos, gl_FrontFacing);
            #endif
            N = getNormalByNormalTexture(tbn, material_NormalTexture, material_NormalIntensity, v.v_uv, gl_FrontFacing);
        #else
            N *= float(gl_FrontFacing) * 2.0 - 1.0;
        #endif
    #endif

    // Blinn-Phong exponent to GGX roughness: alpha = shininess + 2, roughness = sqrt(2 / alpha).
    // Keeps highlights roughly as tight as the forward path instead of making every surface matte.
    float roughness = clamp(sqrt(2.0 / (material_Shininess + 2.0)), 0.05, 1.0);

    GBufferOutput output;
    output.gb0 = vec4(diffuse.rgb, 1.0);
    output.gb1 = vec4(encodeNormalOctahedral(N), roughness, 0.0);
    output.gb2 = vec4(emission.rgb, 1.0);
    output.gb3 = vec4(v.v_pos, 1.0);
    output.gb4 = encodeLayerMask(renderer_Layer.xy);
    return output;
}

#endif
