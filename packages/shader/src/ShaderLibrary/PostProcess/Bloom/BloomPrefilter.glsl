#ifndef BLOOM_PREFILTER
#define BLOOM_PREFILTER

#include "ShaderLibrary/PostProcess/PostCommon.glsl"

mediump sampler2D renderer_BlitTexture;
vec4 material_BloomParams;
vec4 renderer_texelSize;

void frag(Varyings v) {
    mediump vec3 color;
    float downscale = material_BloomParams.w;
    if (downscale == 0.0) {
      color = texture2D(renderer_BlitTexture, v.v_uv).rgb;
    } else if (downscale == 1.0) {
      color = sampleKarisDownsample(renderer_BlitTexture, v.v_uv, renderer_texelSize.xy);
    } else {
      #ifdef BLOOM_HQ
        vec2 t = renderer_texelSize.xy * downscale;
        vec2 h = t * 0.5;

        // Pre-weight samples to avoid mediump (fp16) overflow
        color = texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, -t.y)).rgb * 0.03125;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( 0.0, -t.y)).rgb * 0.0625;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( t.x, -t.y)).rgb * 0.03125;

        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-h.x, -h.y)).rgb * 0.125;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( h.x, -h.y)).rgb * 0.125;

        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x,  0.0)).rgb * 0.0625;
        color += texture2D(renderer_BlitTexture, v.v_uv                   ).rgb * 0.125;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( t.x,  0.0)).rgb * 0.0625;

        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-h.x,  h.y)).rgb * 0.125;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( h.x,  h.y)).rgb * 0.125;

        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x,  t.y)).rgb * 0.03125;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( 0.0,  t.y)).rgb * 0.0625;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( t.x,  t.y)).rgb * 0.03125;
      #else
        // 4-tap box covers all 16 source pixels of a Quarter (4x) cell without blind spots
        vec2 t = renderer_texelSize.xy;
        color = texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( t.x, -t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2(-t.x,  t.y)).rgb * 0.25;
        color += texture2D(renderer_BlitTexture, v.v_uv + vec2( t.x,  t.y)).rgb * 0.25;
      #endif
    }

    // Reject NaN/Inf and negatives before thresholding (min(NaN, HALF_MAX) returns HALF_MAX on Metal/Vulkan)
    color = max(mix(vec3(0.0), color, lessThanEqual(abs(color), vec3(HALF_MAX))), vec3(0.0));

    // Thresholding
    color *= softKneeScale(max3(color), material_BloomParams.x, material_BloomParams.y);

    // Bloom is addtive blend mode, we should set alpha 0 to avoid browser background color dark when canvas alpha and premultiplyAlpha is true
    gl_FragColor = vec4(color, 0.0);
}

#endif
