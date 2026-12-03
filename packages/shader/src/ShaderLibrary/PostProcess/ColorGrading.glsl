#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

#include "ShaderLibrary/PostProcess/PostCommon.glsl"

mat4 material_WhiteBalanceMatrix;
vec2 material_ColorGradingParams; // Contrast and saturation multipliers.
highp vec4 material_GradingClear; // Premultiplied linear clear color.
highp vec2 material_GradingClearAlphaRange;

highp vec3 gradeRGB(highp vec3 rgb) {
	rgb = sanitizeHDR(rgb);
	highp vec3 graded = max(mat3(material_WhiteBalanceMatrix) * rgb, vec3(0.0));
	highp float contrast = material_ColorGradingParams.x;
	if (contrast != 1.0) {
		// Contrast about 18% gray on the LogC3 EI 1000 logarithmic branch.
		const highp float gray = 0.18;
		const highp float offset = 0.047996 * gray;
		graded = max((gray + offset) * pow((graded + offset) / (gray + offset), vec3(contrast)) - offset, vec3(0.0));
	}
	highp float luminance = dot(graded, vec3(0.2126729, 0.7151522, 0.072175));
	return max(mix(vec3(luminance), graded, material_ColorGradingParams.y), vec3(0.0));
}

void prepareGradingClear(out highp vec4 gradedClear, out highp vec3 clearOffset) {
	highp float a = material_GradingClear.a;
	gradedClear = vec4(0.0, 0.0, 0.0, gradeRGB(vec3(0.0)).r);
	clearOffset = vec3(0.0);
	if (a > 0.0) {
		gradedClear.rgb = a * gradeRGB(material_GradingClear.rgb / a);
		clearOffset = gradedClear.rgb - gradeRGB(material_GradingClear.rgb);
	}
}

highp vec3 applyColorGrading(highp vec3 rgb, highp float alpha, highp vec4 gradedClear, highp vec3 clearOffset) {
	if (alpha >= 1.0) return gradeRGB(rgb);
	if (alpha <= 0.0) return max(gradeRGB(rgb) - gradedClear.w, vec3(0.0));

	highp float coverage = alpha;
	highp vec3 background = vec3(0.0);
	if (material_GradingClear.a > 0.0 && alpha >= material_GradingClearAlphaRange.x) {
		// Additive light changes RGB while leaving the clear's stored alpha intact.
		if (alpha <= material_GradingClearAlphaRange.y) return max(gradeRGB(rgb) + clearOffset, vec3(0.0));
		// Source-over gives alpha = coverage + (1 - coverage) * clear.a.
		coverage = (alpha - material_GradingClear.a) / (1.0 - material_GradingClear.a);
		highp float transmission = 1.0 - coverage;
		rgb -= transmission * material_GradingClear.rgb;
		background = transmission * gradedClear.rgb;
	}
	return coverage * gradeRGB(rgb / coverage) + background;
}

#endif
