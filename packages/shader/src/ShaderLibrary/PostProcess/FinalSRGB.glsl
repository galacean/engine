#ifndef FINAL_SRGB
#define FINAL_SRGB

#include "ShaderLibrary/Common/Common.glsl"

mediump sampler2D renderer_BlitTexture;

void frag(Varyings v) {
	mediump vec4 color = texture2D(renderer_BlitTexture, v.v_uv);

    // Zero coverage can still carry additive light. Encode that light directly.
    highp float weight = color.a > 0.0 ? color.a : 1.0;
    highp vec4 srgb = linearToSRGB(vec4(color.rgb / weight, color.a));
    gl_FragColor = vec4(srgb.rgb * weight, color.a);
}

#endif
