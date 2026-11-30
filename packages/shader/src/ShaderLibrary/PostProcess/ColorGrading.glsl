#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

mat4 material_WhiteBalanceMatrix;
vec4 material_ColorGradingParams; // Linear exposure, contrast and saturation multipliers.
#ifdef GRADING_SURFACE
	vec4 material_GradingBackdrop;
#endif
#if GRADING_SURFACE == 1
	highp sampler2D material_GradingSurface;
	#ifdef ENABLE_EFFECT_BLOOM
		#include "ShaderLibrary/PostProcess/Bloom/BloomComposite.glsl"
		mediump sampler2D material_GradingSurfaceBloom;
	#endif
#endif

highp vec3 balanceAndExpose(highp vec3 rgb) {
	return max(mat3(material_WhiteBalanceMatrix) * (rgb * material_ColorGradingParams.x), vec3(0.0));
}

highp vec3 gradeContrast(highp vec3 rgb) {
	// Log contrast around 18% middle gray.
	highp vec3 encoded = log2(5.5555556 * balanceAndExpose(rgb) + 0.047996);
	encoded = (encoded - 0.06763344) * material_ColorGradingParams.y + 0.06763344;
	return max((exp2(encoded) - 0.047996) * 0.18, vec3(0.0));
}

highp vec3 gradeSurface(highp vec3 surface, highp vec3 bloom, highp float coverage) {
	highp vec3 covered = coverage > 0.0 ? coverage * gradeContrast(surface / coverage + bloom) : balanceAndExpose(surface);
	return covered + (1.0 - coverage) * balanceAndExpose(bloom);
}

highp vec3 gradeTransparentColor(highp vec3 rgb, highp float coverage, highp vec3 bloom, vec2 uv, highp vec3 bloomTint) {
	#if GRADING_SURFACE == 1
		highp vec3 surface = texture2D(material_GradingSurface, uv).rgb;
		highp vec3 surfaceBloom = vec3(0.0);
		#ifdef ENABLE_EFFECT_BLOOM
			surfaceBloom = sampleBloom(material_GradingSurfaceBloom, uv) * bloomTint;
		#endif
		// The difference isolates the visible light and bloom contributed by additive draws.
		highp vec3 backdrop = (1.0 - coverage) * material_GradingBackdrop.rgb;
		highp vec3 light = gradeContrast(rgb + backdrop + bloom) - gradeContrast(surface + backdrop + surfaceBloom);
		return gradeSurface(surface, surfaceBloom, coverage) + light;
	#elif defined(GRADING_SURFACE)
		// Resolve on the camera's clear color, then remove the uncovered part of that graded backdrop.
		highp float uncovered = 1.0 - coverage;
		return gradeContrast(rgb + uncovered * material_GradingBackdrop.rgb + bloom)
			- uncovered * gradeContrast(material_GradingBackdrop.rgb);
	#else
		return gradeSurface(rgb, bloom, coverage);
	#endif
}

highp vec3 applyColorGrading(highp vec4 color, highp vec3 bloom, vec2 uv, highp vec3 bloomTint) {
	highp float coverage = clamp(color.a, 0.0, 1.0);
	highp vec3 graded;
	if (material_ColorGradingParams.y == 1.0) {
		graded = balanceAndExpose(color.rgb + bloom);
	} else if (coverage == 1.0) {
		graded = gradeContrast(color.rgb + bloom);
	} else {
		graded = gradeTransparentColor(color.rgb, coverage, bloom, uv, bloomTint);
	}
	highp float luminance = dot(graded, vec3(0.2126729, 0.7151522, 0.072175));
	return max(mix(vec3(luminance), graded, material_ColorGradingParams.z), vec3(0.0));
}

#endif
