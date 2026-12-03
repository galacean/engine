#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

#ifdef ENABLE_EFFECT_COLOR_GRADING

mat4 material_WhiteBalanceMatrix;
vec3 material_ColorGradingParams; // Contrast, saturation, and the contrast curve's black level.

vec3 gradeRGB(vec3 rgb) {
	vec3 graded = max(mat3(material_WhiteBalanceMatrix) * rgb, vec3(0.0));
	float contrast = material_ColorGradingParams.x;
	if (contrast != 1.0) {
		// Contrast about 18% gray on the LogC3 EI 1000 logarithmic branch.
		const float gray = 0.18;
		const float offset = 0.047996 * gray;
		graded = max((gray + offset) * pow((graded + offset) / (gray + offset), vec3(contrast)) - offset, vec3(0.0));
	}
	float luminance = dot(graded, vec3(0.2126729, 0.7151522, 0.072175));
	return max(mix(vec3(luminance), graded, material_ColorGradingParams.y), vec3(0.0));
}

vec3 applyColorGrading(vec3 rgb, float alpha) {
	float uncovered = 1.0 - clamp(alpha, 0.0, 1.0);
	vec3 graded = gradeRGB(sanitizeHDR(rgb)) - uncovered * material_ColorGradingParams.z;
	return clamp(graded, 0.0, HDR_SAFE_MAX);
}

#endif

#endif
