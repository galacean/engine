#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

#if defined(ENABLE_EFFECT_COLOR_GRADING) || defined(ENABLE_TONAL_RANGES)
#define APPLY_SCENE_GRADING
#endif

#if defined(APPLY_SCENE_GRADING) || defined(ENABLE_COLOR_LOOKUP)
vec3 sanitizeGradingInput(vec3 rgb) {
	// Nonnegative finite floats have unsigned bits below the IEEE 754 encoding of +infinity.
	rgb = mix(vec3(0.0), rgb, lessThan(floatBitsToUint(rgb), uvec3(0x7f800000u)));
	return min(rgb, vec3(HDR_SAFE_MAX));
}
#endif

#ifdef APPLY_SCENE_GRADING

#ifdef ENABLE_TONAL_RANGES
vec3 material_ShadowGainDelta;
vec3 material_MidtoneGain;
vec3 material_HighlightGainDelta;
#endif

#ifdef ENABLE_EFFECT_COLOR_GRADING
mat4 material_WhiteBalanceMatrix;
vec4 material_ColorGradingContrast; // Exponent, scale, log offset, and black level.
float material_ColorGradingSaturation;
#endif

vec3 applyColorGrading(vec3 rgb, float alpha) {
	vec3 graded = rgb;
	#ifdef ENABLE_EFFECT_COLOR_GRADING
		graded = max(mat3(material_WhiteBalanceMatrix) * rgb, vec3(0.0));
		float contrast = material_ColorGradingContrast.x;
		if (contrast != 1.0) {
			float scale = material_ColorGradingContrast.y;
			float offset = material_ColorGradingContrast.z;
			graded = max(scale * pow(graded + offset, vec3(contrast)) - offset, vec3(0.0));
		}
	#endif

	float luminance = dot(graded, vec3(0.2126729, 0.7151522, 0.072175));
	#ifdef ENABLE_EFFECT_COLOR_GRADING
		graded = mix(vec3(luminance), graded, material_ColorGradingSaturation);
		float uncovered = 1.0 - clamp(alpha, 0.0, 1.0);
		graded -= uncovered * material_ColorGradingContrast.w;
	#endif
	#ifdef ENABLE_TONAL_RANGES
		// Anchor the two smooth transitions at scene black, 18% gray and reference white.
		float shadows = 1.0 - smoothstep(0.0, 0.18, luminance);
		float highlights = smoothstep(0.18, 1.0, luminance);
		graded *= material_MidtoneGain + shadows * material_ShadowGainDelta + highlights * material_HighlightGainDelta;
	#endif
	return clamp(graded, 0.0, HDR_SAFE_MAX);
}

#endif

#ifdef ENABLE_COLOR_LOOKUP
highp sampler2D material_ColorLookup;
vec2 material_ColorLookupWeights;
#ifdef COLOR_LOOKUP_BLEND
highp sampler2D material_ColorLookupBlend;
#endif

vec3 gradingTexel(highp sampler2D lut, int size, ivec3 index) {
	return texelFetch(lut, ivec2(index.x + index.z * size, index.y), 0).rgb;
}

vec3 interpolateLut(highp sampler2D lut, int size, ivec3 cell, vec3 f) {
	// Tetrahedral interpolation keeps grays on the cube diagonal and needs only four texels.
	vec3 greater = step(f.yzx, f);
	vec3 smaller = 1.0 - greater.zxy;
	ivec3 first = ivec3(min(greater, smaller));
	ivec3 second = ivec3(max(greater, smaller));
	float hi = max3(f);
	float lo = min3(f);
	float mid = max(min(f.x, f.y), min(max(f.x, f.y), f.z));
	vec3 a = gradingTexel(lut, size, cell);
	vec3 b = gradingTexel(lut, size, cell + first);
	vec3 c = gradingTexel(lut, size, cell + second);
	vec3 d = gradingTexel(lut, size, cell + ivec3(1));
	// Interpolate differences so a constant black lift stays exact at zero coverage.
	return a + (b - a) * hi + (c - b) * mid + (d - c) * lo;
}

vec3 sampleColorLookup(highp sampler2D lut, vec3 encoded, float uncovered) {
	int size = textureSize(lut, 0).y;
	vec3 position = encoded * float(size - 1);
	ivec3 cell = min(ivec3(position), ivec3(size - 2));
	vec3 mapped = interpolateLut(lut, size, cell, position - vec3(cell));
	vec3 result = sRGBToLinear(vec4(mapped, 1.0)).rgb;
	if (uncovered > 0.0) {
		// A lifted black must not color the uncovered part of the canvas.
		result -= uncovered * sRGBToLinear(texelFetch(lut, ivec2(0), 0)).rgb;
	}
	return result;
}

vec3 applyColorLookup(vec3 rgb, float alpha) {
	vec3 base = saturate(rgb);
	vec3 encoded = linearToSRGB(vec4(base, 1.0)).rgb;
	float uncovered = 1.0 - saturate(alpha);
	vec3 a = sampleColorLookup(material_ColorLookup, encoded, uncovered);
	// Apply the display-range delta, retaining HDR headroom when tonemapping is off.
	vec3 result = rgb + (a - base) * material_ColorLookupWeights.x;
	#ifdef COLOR_LOOKUP_BLEND
		vec3 b = sampleColorLookup(material_ColorLookupBlend, encoded, uncovered);
		result += (b - base) * material_ColorLookupWeights.y;
	#endif
	return clamp(result, 0.0, HDR_SAFE_MAX);
}
#endif

#endif
