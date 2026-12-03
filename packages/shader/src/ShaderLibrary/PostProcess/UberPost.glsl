#ifndef UBER_POST
#define UBER_POST

#include "ShaderLibrary/PostProcess/PostCommon.glsl"
#include "ShaderLibrary/PostProcess/Filtering.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/NeutralTonemapping.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/ACESTonemapping.glsl"
#include "ShaderLibrary/PostProcess/ColorGrading.glsl"

#ifdef ENABLE_EFFECT_COLOR_GRADING
	highp sampler2D renderer_BlitTexture;
	#define UberRGBA vec4
#else
	mediump sampler2D renderer_BlitTexture;
	#define UberRGBA mediump vec4
#endif

#ifdef ENABLE_EFFECT_BLOOM
	mediump sampler2D material_BloomTexture;
	mediump sampler2D material_BloomDirtTexture;
	vec4 material_BloomTexelSize;
	vec4 material_BloomTint;
	vec4 material_BloomDirtTilingOffset;
	vec4 material_BloomIntensityParams;
#endif

void frag(Varyings v) {
	UberRGBA color = texture2D(renderer_BlitTexture, v.v_uv);

	#ifdef ENABLE_EFFECT_BLOOM
    	#ifdef BLOOM_HQ
    	  mediump vec3 bloom = sampleTexture2DBicubic(material_BloomTexture, v.v_uv, material_BloomTexelSize).rgb;
    	#else
    	  mediump vec3 bloom = texture2D(material_BloomTexture, v.v_uv).rgb;
    	#endif

    	bloom *= material_BloomIntensityParams.x;
    	color.rgb += bloom * material_BloomTint.rgb;

    	#ifdef BLOOM_DIRT
    	  mediump vec3 dirt = texture2D(material_BloomDirtTexture, v.v_uv * material_BloomDirtTilingOffset.xy + material_BloomDirtTilingOffset.zw).rgb;
    	  dirt *= material_BloomIntensityParams.y;
    	  // Additive bloom (artist friendly)
    	  color.rgb += dirt * bloom;
    	#endif
	#endif

	#ifdef ENABLE_EFFECT_COLOR_GRADING
		color.rgb = mix(vec3(0.0), min(color.rgb, vec3(HALF_MAX)), greaterThan(color.rgb, vec3(0.0)));
		color.rgb = applyColorGrading(color.rgb, color.a);
		#ifdef ENABLE_EFFECT_TONEMAPPING
			color.rgb = min(color.rgb, vec3(HALF_MAX));
		#endif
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
