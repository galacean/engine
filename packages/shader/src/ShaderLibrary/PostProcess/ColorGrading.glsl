#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

#ifdef ENABLE_EFFECT_COLOR_GRADING

mat4 material_WhiteBalanceMatrix;
vec4 material_ColorGradingContrast; // Exponent, scale, log offset, and black level.
float material_ColorGradingSaturation;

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
	// Nonnegative finite floats have unsigned bits below the IEEE 754 encoding of +infinity.
	rgb = mix(vec3(0.0), rgb, lessThan(floatBitsToUint(rgb), uvec3(0x7f800000u)));
	rgb = min(rgb, vec3(HDR_SAFE_MAX));
	float uncovered = 1.0 - clamp(alpha, 0.0, 1.0);
	vec3 graded = gradeRGB(rgb) - uncovered * material_ColorGradingContrast.w;
	return clamp(graded, 0.0, HDR_SAFE_MAX);
}

#endif

#endif
