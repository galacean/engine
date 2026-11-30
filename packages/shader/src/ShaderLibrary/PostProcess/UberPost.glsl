#ifndef UBER_POST
#define UBER_POST

#include "ShaderLibrary/PostProcess/PostCommon.glsl"
#ifdef ENABLE_EFFECT_BLOOM
	#include "ShaderLibrary/PostProcess/Bloom/BloomComposite.glsl"
#endif
#ifdef ENABLE_EFFECT_COLOR_GRADING
	#include "ShaderLibrary/PostProcess/ColorGrading.glsl"
#endif
#include "ShaderLibrary/PostProcess/Tonemapping/NeutralTonemapping.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/ACESTonemapping.glsl"

highp sampler2D renderer_BlitTexture;

void frag(Varyings v) {
	highp vec4 color = texture2D(renderer_BlitTexture, v.v_uv);
	highp vec3 bloom = vec3(0.0);
	highp vec3 bloomTint = vec3(0.0);
	#ifdef ENABLE_EFFECT_BLOOM
		bloomTint = getBloomTint(v.v_uv);
		bloom = sampleBloom(material_BloomTexture, v.v_uv) * bloomTint;
	#endif

	#ifdef ENABLE_EFFECT_COLOR_GRADING
		color.rgb = applyColorGrading(color, bloom, v.v_uv, bloomTint);
	#else
		color.rgb += bloom;
	#endif

	#ifdef ENABLE_EFFECT_TONEMAPPING
		#if TONEMAPPING_MODE == 0
			color.rgb = neutralTonemap(color.rgb);
		#elif TONEMAPPING_MODE == 1
			color.rgb = ACESTonemap(color.rgb);
		#endif
		color.rgb = clamp(color.rgb, vec3(0), vec3(1));
	#endif

	gl_FragColor = color;
}

#endif
