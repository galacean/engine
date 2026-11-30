#ifndef UBER_POST
#define UBER_POST

#include "ShaderLibrary/PostProcess/PostCommon.glsl"
#include "ShaderLibrary/PostProcess/Filtering.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/NeutralTonemapping.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/ACESTonemapping.glsl"

highp sampler2D renderer_BlitTexture;
#ifdef ENABLE_EFFECT_BLOOM
	mediump sampler2D material_BloomTexture;
	mediump sampler2D material_BloomDirtTexture;
	vec4 material_BloomTexelSize;
	vec4 material_BloomTint;
	vec4 material_BloomDirtTilingOffset;
	vec4 material_BloomIntensityParams;

	highp vec3 sampleBloom(sampler2D bloomTexture, vec2 uv) {
		#ifdef BLOOM_HQ
			return sampleTexture2DBicubic(bloomTexture, uv, material_BloomTexelSize).rgb;
		#else
			return texture2D(bloomTexture, uv).rgb;
		#endif
	}
#endif

#ifdef ENABLE_EFFECT_COLOR_ADJUSTMENTS
	mat4 material_WhiteBalanceMatrix;
	vec4 material_ColorAdjustments; // x: exposure multiplier, y: contrast multiplier, z: saturation multiplier
	#ifdef GRADING_SURFACE
		vec4 material_GradingBackdrop;
	#endif
	#if GRADING_SURFACE == 1
		highp sampler2D material_GradingSurface;
		#ifdef ENABLE_EFFECT_BLOOM
			mediump sampler2D material_GradingSurfaceBloom;
		#endif
	#endif

	highp vec3 balanceAndExpose(highp vec3 rgb) {
		return max(mat3(material_WhiteBalanceMatrix) * (rgb * material_ColorAdjustments.x), vec3(0.0));
	}

	highp vec3 gradeContrast(highp vec3 rgb) {
		// Log contrast around 18% middle gray.
		highp vec3 encoded = log2(5.5555556 * balanceAndExpose(rgb) + 0.047996);
		encoded = (encoded - 0.06763344) * material_ColorAdjustments.y + 0.06763344;
		return max((exp2(encoded) - 0.047996) * 0.18, vec3(0.0));
	}

	highp vec3 gradeSurface(highp vec3 surface, highp vec3 bloom, highp float coverage) {
		highp vec3 covered = coverage > 0.0 ? coverage * gradeContrast(surface / coverage + bloom) : balanceAndExpose(surface);
		return covered + (1.0 - coverage) * balanceAndExpose(bloom);
	}
#endif

void frag(Varyings v) {
	highp vec4 color = texture2D(renderer_BlitTexture, v.v_uv);
	highp vec3 bloom = vec3(0.0);
	#ifdef ENABLE_EFFECT_BLOOM
		highp vec3 bloomTint = material_BloomTint.rgb;
		#ifdef BLOOM_DIRT
			mediump vec3 dirt = texture2D(material_BloomDirtTexture, v.v_uv * material_BloomDirtTilingOffset.xy + material_BloomDirtTilingOffset.zw).rgb;
			bloomTint += dirt * material_BloomIntensityParams.y;
		#endif
		bloomTint *= material_BloomIntensityParams.x;
		bloom = sampleBloom(material_BloomTexture, v.v_uv) * bloomTint;
	#endif

	#ifdef ENABLE_EFFECT_COLOR_ADJUSTMENTS
		highp float coverage = clamp(color.a, 0.0, 1.0);
		if (material_ColorAdjustments.y == 1.0) {
			color.rgb = balanceAndExpose(color.rgb + bloom);
		} else if (coverage == 1.0) {
			color.rgb = gradeContrast(color.rgb + bloom);
		} else {
			#if GRADING_SURFACE == 1
				highp vec3 surface = texture2D(material_GradingSurface, v.v_uv).rgb;
				highp vec3 surfaceBloom = vec3(0.0);
				#ifdef ENABLE_EFFECT_BLOOM
					surfaceBloom = sampleBloom(material_GradingSurfaceBloom, v.v_uv) * bloomTint;
				#endif
				// The difference includes visibility, overlapping lights and bloom from the additive draws.
				highp vec3 backdrop = (1.0 - coverage) * material_GradingBackdrop.rgb;
				highp vec3 light = gradeContrast(color.rgb + backdrop + bloom) - gradeContrast(surface + backdrop + surfaceBloom);
				color.rgb = gradeSurface(surface, surfaceBloom, coverage) + light;
			#elif defined(GRADING_SURFACE)
				// Resolve on the camera's clear RGB, then remove the uncovered part of that graded backdrop.
				highp float uncovered = 1.0 - coverage;
				color.rgb = gradeContrast(color.rgb + uncovered * material_GradingBackdrop.rgb + bloom)
					- uncovered * gradeContrast(material_GradingBackdrop.rgb);
			#else
				color.rgb = gradeSurface(color.rgb, bloom, coverage);
			#endif
		}
		highp float colorLuminance = dot(color.rgb, vec3(0.2126729, 0.7151522, 0.072175));
		color.rgb = max(mix(vec3(colorLuminance), color.rgb, material_ColorAdjustments.z), vec3(0.0));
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
