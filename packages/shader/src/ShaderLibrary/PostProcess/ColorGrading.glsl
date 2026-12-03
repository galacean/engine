#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

mat4 material_WhiteBalanceMatrix;
vec3 material_ColorGradingParams; // Contrast, saturation, and the contrast curve's black level.

highp vec3 gradeRGB(highp vec3 rgb) {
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

highp vec3 applyColorGrading(highp vec3 rgb, highp float alpha) {
	highp float uncovered = 1.0 - clamp(alpha, 0.0, 1.0);
	return max(gradeRGB(rgb) - uncovered * material_ColorGradingParams.z, vec3(0.0));
}

#endif
