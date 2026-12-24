#ifndef COLOR_GRADING_INCLUDED
#define COLOR_GRADING_INCLUDED

#if defined(ENABLE_EFFECT_COLOR_GRADING) || defined(ENABLE_COLOR_LOOKUP)
vec3 sanitizeGradingInput(vec3 rgb) {
	// Nonnegative finite floats have unsigned bits below the IEEE 754 encoding of +infinity.
	rgb = mix(vec3(0.0), rgb, lessThan(floatBitsToUint(rgb), uvec3(0x7f800000u)));
	return min(rgb, vec3(HDR_SAFE_MAX));
}
#endif

#ifdef ENABLE_EFFECT_COLOR_GRADING
vec3 material_ColorGradingParams; // Saturation, global adjustments enabled, tonal ranges enabled.
mat4 material_WhiteBalanceMatrix;
vec4 material_ColorGradingContrast; // Exponent, scale, log offset, and black level.
vec3 material_ShadowGainDelta;
vec3 material_MidtoneGain;
vec3 material_HighlightGainDelta;

vec3 applyColorGrading(vec3 rgb, float alpha) {
	bool adjustments = material_ColorGradingParams.y > 0.0;
	vec3 graded = rgb;
	if (adjustments) {
		graded = max(mat3(material_WhiteBalanceMatrix) * rgb, vec3(0.0));
		float contrast = material_ColorGradingContrast.x;
		if (contrast != 1.0) {
			float scale = material_ColorGradingContrast.y;
			float offset = material_ColorGradingContrast.z;
			graded = max(scale * pow(graded + offset, vec3(contrast)) - offset, vec3(0.0));
		}
	}

	float luminance = dot(graded, vec3(0.2126729, 0.7151522, 0.072175));
	if (adjustments) {
		graded = mix(vec3(luminance), graded, material_ColorGradingParams.x);
		float uncovered = 1.0 - clamp(alpha, 0.0, 1.0);
		graded -= uncovered * material_ColorGradingContrast.w;
	}
	if (material_ColorGradingParams.z > 0.0) {
		// Anchor the two smooth transitions at scene black, 18% gray and reference white.
		float shadows = 1.0 - smoothstep(0.0, 0.18, luminance);
		float highlights = smoothstep(0.18, 1.0, luminance);
		graded *= material_MidtoneGain + shadows * material_ShadowGainDelta + highlights * material_HighlightGainDelta;
	}
	return clamp(graded, 0.0, HDR_SAFE_MAX);
}

#endif

#ifdef ENABLE_COLOR_LOOKUP
highp sampler2D material_ColorLookup;
highp sampler2D material_ColorLookupBlend;
vec2 material_ColorLookupWeights;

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
	#ifdef ENABLE_EFFECT_TONEMAPPING
		const float scale = 1.0;
	#else
		// Fit all channels into the LUT together so HDR highlights keep the mapped hue.
		float scale = max(1.0, max3(rgb));
	#endif
	vec3 base = rgb / scale;
	vec3 encoded = linearToSRGB(vec4(base, 1.0)).rgb;
	float uncovered = 1.0 - saturate(alpha);
	vec3 a = sampleColorLookup(material_ColorLookup, encoded, uncovered);
	vec3 result = mix(base, a, material_ColorLookupWeights.x);
	if (material_ColorLookupWeights.y > 0.0) {
		vec3 b = sampleColorLookup(material_ColorLookupBlend, encoded, uncovered);
		result += (b - base) * material_ColorLookupWeights.y;
	}
	return clamp(result * scale, 0.0, HDR_SAFE_MAX);
}
#endif

#endif
