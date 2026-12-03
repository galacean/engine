#ifndef UBER_POST
#define UBER_POST

#include "ShaderLibrary/PostProcess/PostCommon.glsl"
#ifdef ENABLE_EFFECT_COLOR_GRADING
	#include "ShaderLibrary/PostProcess/ColorGrading.glsl"
	highp sampler2D renderer_BlitTexture;
	#define UberRGB highp vec3
	#define UberRGBA highp vec4
#else
	mediump sampler2D renderer_BlitTexture;
	#define UberRGB mediump vec3
	#define UberRGBA mediump vec4
#endif
#include "ShaderLibrary/PostProcess/Tonemapping/NeutralTonemapping.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/ACESTonemapping.glsl"

struct UberVaryings {
	vec2 v_uv;
	#ifdef ENABLE_EFFECT_COLOR_GRADING
		flat vec4 v_gradedClear;
		flat vec3 v_clearGradeOffset;
	#endif
};

UberVaryings uberVert(Attributes attr) {
	UberVaryings v;
	v.v_uv = vert(attr).v_uv;
	#ifdef ENABLE_EFFECT_COLOR_GRADING
		prepareGradingClear(v.v_gradedClear, v.v_clearGradeOffset);
	#endif
	return v;
}

#ifdef ENABLE_EFFECT_BLOOM
	#include "ShaderLibrary/PostProcess/Filtering.glsl"
	mediump sampler2D material_BloomTexture;
	mediump sampler2D material_BloomDirtTexture;
	vec4 material_BloomTexelSize;
	vec4 material_BloomTint;
	vec4 material_BloomDirtTilingOffset;
	vec4 material_BloomIntensityParams;

	UberRGB applyBloom(UberRGB color, vec2 uv) {
		#ifdef BLOOM_HQ
			UberRGB bloom = sampleTexture2DBicubic(material_BloomTexture, uv, material_BloomTexelSize).rgb;
		#else
			UberRGB bloom = texture2D(material_BloomTexture, uv).rgb;
		#endif
		bloom *= material_BloomIntensityParams.x;
		color += bloom * material_BloomTint.rgb;
		#ifdef BLOOM_DIRT
			vec2 dirtUV = uv * material_BloomDirtTilingOffset.xy + material_BloomDirtTilingOffset.zw;
			UberRGB dirt = texture2D(material_BloomDirtTexture, dirtUV).rgb;
			dirt *= material_BloomIntensityParams.y;
			color += dirt * bloom;
		#endif
		return color;
	}
#endif

void frag(UberVaryings v) {
	UberRGBA color = texture2D(renderer_BlitTexture, v.v_uv);
	#ifdef ENABLE_EFFECT_BLOOM
		color.rgb = applyBloom(color.rgb, v.v_uv);
	#endif
	#ifdef ENABLE_EFFECT_COLOR_GRADING
		color.rgb = applyColorGrading(color.rgb, color.a, v.v_gradedClear, v.v_clearGradeOffset);
	#endif
	#ifdef ENABLE_EFFECT_TONEMAPPING
		color.rgb = min(sanitizeHDR(color.rgb), vec3(HALF_MAX));
		#if TONEMAPPING_MODE == 0
			color.rgb = neutralTonemap(color.rgb);
		#elif TONEMAPPING_MODE == 1
			color.rgb = ACESTonemap(color.rgb);
		#endif
		color.rgb = clamp(color.rgb, 0.0, 1.0);
	#endif
	gl_FragColor = color;
}

#endif
