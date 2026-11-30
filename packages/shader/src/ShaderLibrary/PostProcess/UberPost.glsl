#ifndef UBER_POST
#define UBER_POST

#include "ShaderLibrary/PostProcess/PostCommon.glsl"
#ifdef ENABLE_EFFECT_COLOR_GRADING
	#include "ShaderLibrary/PostProcess/ColorGrading.glsl"
#endif
#include "ShaderLibrary/PostProcess/Tonemapping/NeutralTonemapping.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/ACESTonemapping.glsl"

highp sampler2D renderer_BlitTexture;
#ifdef ENABLE_EFFECT_BLOOM
	#include "ShaderLibrary/PostProcess/Filtering.glsl"
	mediump sampler2D material_BloomTexture;
	mediump sampler2D material_BloomDirtTexture;
	vec4 material_BloomTexelSize;
	vec4 material_BloomTint;
	vec4 material_BloomDirtTilingOffset;
	vec4 material_BloomIntensityParams;

	highp vec3 getBloom(vec2 uv) {
		#ifdef BLOOM_HQ
			highp vec3 bloom = sampleTexture2DBicubic(material_BloomTexture, uv, material_BloomTexelSize).rgb;
		#else
			highp vec3 bloom = texture2D(material_BloomTexture, uv).rgb;
		#endif
		highp vec3 tint = material_BloomTint.rgb;
		#ifdef BLOOM_DIRT
			vec2 dirtUV = uv * material_BloomDirtTilingOffset.xy + material_BloomDirtTilingOffset.zw;
			tint += texture2D(material_BloomDirtTexture, dirtUV).rgb * material_BloomIntensityParams.y;
		#endif
		return bloom * material_BloomIntensityParams.x * tint;
	}
#endif

void frag(Varyings v) {
	highp vec4 color = texture2D(renderer_BlitTexture, v.v_uv);
	#ifdef ENABLE_EFFECT_BLOOM
		color.rgb += getBloom(v.v_uv);
	#endif
	#ifdef ENABLE_EFFECT_COLOR_GRADING
		color.rgb = applyColorGrading(color.rgb, color.a);
	#endif
	#ifdef ENABLE_EFFECT_TONEMAPPING
		#if TONEMAPPING_MODE == 0
			color.rgb = neutralTonemap(color.rgb);
		#elif TONEMAPPING_MODE == 1
			color.rgb = ACESTonemap(clamp(color.rgb, 0.0, HALF_MAX));
		#endif
		color.rgb = clamp(color.rgb, 0.0, 1.0);
	#endif
	gl_FragColor = color;
}

#endif
