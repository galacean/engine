#ifndef BLOOM_COMPOSITE_INCLUDED
#define BLOOM_COMPOSITE_INCLUDED

#include "ShaderLibrary/PostProcess/Filtering.glsl"

mediump sampler2D material_BloomTexture;
mediump sampler2D material_BloomDirtTexture;
vec4 material_BloomTexelSize;
vec4 material_BloomTint;
vec4 material_BloomDirtTilingOffset;
vec4 material_BloomIntensityParams;

highp vec3 getBloomTint(vec2 uv) {
	highp vec3 tint = material_BloomTint.rgb;
	#ifdef BLOOM_DIRT
		vec2 dirtUV = uv * material_BloomDirtTilingOffset.xy + material_BloomDirtTilingOffset.zw;
		mediump vec3 dirt = texture2D(material_BloomDirtTexture, dirtUV).rgb;
		tint += dirt * material_BloomIntensityParams.y;
	#endif
	return tint * material_BloomIntensityParams.x;
}

highp vec3 sampleBloom(sampler2D bloomTexture, vec2 uv) {
	#ifdef BLOOM_HQ
		return sampleTexture2DBicubic(bloomTexture, uv, material_BloomTexelSize).rgb;
	#else
		return texture2D(bloomTexture, uv).rgb;
	#endif
}

#endif
