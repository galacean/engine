#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

#ifdef ENABLE_EFFECT_COLOR_GRADING

mat4 material_WhiteBalanceMatrix;
vec4 material_ColorGradingContrast; // Exponent, scale, log offset, and black level.
float material_ColorGradingSaturation;

const float COLOR_GRADING_MAX = 64512.0; // Largest finite B10 value, (2 - 2^-5) * 2^15.

vec3 gradeRGB(vec3 rgb) {
	vec3 graded = max(mat3(material_WhiteBalanceMatrix) * rgb, vec3(0.0));
	float contrast = material_ColorGradingContrast.x;
	if (contrast != 1.0) {
		float scale = material_ColorGradingContrast.y;
		float offset = material_ColorGradingContrast.z;
		graded = max(scale * pow(graded + offset, vec3(contrast)) - offset, vec3(0.0));
	}
	float luminance = dot(graded, vec3(0.2126729, 0.7151522, 0.072175));
	return max(mix(vec3(luminance), graded, material_ColorGradingSaturation), vec3(0.0));
}

vec3 applyColorGrading(vec3 rgb, float alpha) {
	// Clean the composite before white balance can spread an invalid channel into the others.
	rgb = mix(rgb, vec3(0.0), isinf(rgb));
	rgb = mix(vec3(0.0), min(rgb, vec3(COLOR_GRADING_MAX)), greaterThan(rgb, vec3(0.0)));
	float uncovered = 1.0 - clamp(alpha, 0.0, 1.0);
	vec3 graded = gradeRGB(rgb) - uncovered * material_ColorGradingContrast.w;
	return clamp(graded, 0.0, COLOR_GRADING_MAX);
}

#endif

#endif
