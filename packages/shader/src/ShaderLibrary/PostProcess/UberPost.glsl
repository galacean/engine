#ifndef UBER_POST
#define UBER_POST

#include "ShaderLibrary/PostProcess/PostCommon.glsl"
#include "ShaderLibrary/PostProcess/Filtering.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/NeutralTonemapping.glsl"
#include "ShaderLibrary/PostProcess/Tonemapping/ACESTonemapping.glsl"
#include "ShaderLibrary/PostProcess/ColorGrading.glsl"

#if defined(ENABLE_EFFECT_COLOR_GRADING) || defined(ENABLE_COLOR_LOOKUP)
	highp sampler2D renderer_BlitTexture;
#else
	mediump sampler2D renderer_BlitTexture;
#endif

#ifdef ENABLE_EFFECT_BLOOM
	mediump sampler2D material_BloomTexture;
	mediump sampler2D material_BloomDirtTexture;
	vec4 material_BloomTexelSize;
	vec4 material_BloomTint;
	vec4 material_BloomDirtTilingOffset;
	vec4 material_BloomIntensityParams;
#endif
#ifdef ENABLE_EFFECT_LENS_FLARE
	mediump sampler2D material_LensFlareTexture;
	float material_LensFlareIntensity;
#endif

void frag(Varyings v) {
	#if defined(ENABLE_EFFECT_COLOR_GRADING) || defined(ENABLE_COLOR_LOOKUP)
		// Keep finite intensity products above FP16 range until grading sanitizes the composite.
		vec4 color = texture2D(renderer_BlitTexture, v.v_uv);
		vec3 bloom, dirt, flare;
	#else
		mediump vec4 color = texture2D(renderer_BlitTexture, v.v_uv);
		mediump vec3 bloom, dirt, flare;
	#endif

	#ifdef ENABLE_EFFECT_LENS_FLARE
		flare = texture2D(material_LensFlareTexture, v.v_uv).rgb * material_LensFlareIntensity;
	#endif

	#ifdef ENABLE_EFFECT_BLOOM
    	#ifdef BLOOM_HQ
		  bloom = sampleTexture2DBicubic(material_BloomTexture, v.v_uv, material_BloomTexelSize).rgb;
    	#else
		  bloom = texture2D(material_BloomTexture, v.v_uv).rgb;
    	#endif

    	bloom *= material_BloomIntensityParams.x;
    	color.rgb += bloom * material_BloomTint.rgb;

    	#ifdef BLOOM_DIRT
		  dirt = texture2D(material_BloomDirtTexture, v.v_uv * material_BloomDirtTilingOffset.xy + material_BloomDirtTilingOffset.zw).rgb;
    	  dirt *= material_BloomIntensityParams.y;
    	  // Additive bloom (artist friendly)
		  #ifdef ENABLE_EFFECT_LENS_FLARE
		    color.rgb += dirt * min(bloom + flare, vec3(HDR_SAFE_MAX));
		  #else
		    color.rgb += dirt * bloom;
		  #endif
    	#endif
	#endif

	#if defined(ENABLE_EFFECT_COLOR_GRADING) || defined(ENABLE_COLOR_LOOKUP)
		#ifdef ENABLE_EFFECT_LENS_FLARE
			color.rgb += flare;
		#endif
		color.rgb = sanitizeGradingInput(color.rgb);
		#ifdef ENABLE_EFFECT_COLOR_GRADING
			color.rgb = applyColorGrading(color.rgb, color.a);
		#endif
	#elif defined(ENABLE_EFFECT_LENS_FLARE)
		color.rgb = min(color.rgb + flare, vec3(HDR_SAFE_MAX));
	#endif

	#ifdef ENABLE_EFFECT_TONEMAPPING
		#if TONEMAPPING_MODE == 0
      		color.rgb = neutralTonemap(color.rgb);
    	#elif TONEMAPPING_MODE == 1
      		color.rgb = ACESTonemap(color.rgb);
    	#endif

    	color.rgb = clamp(color.rgb, vec3(0), vec3(1));
	#endif

	#ifdef ENABLE_COLOR_LOOKUP
		color.rgb = applyColorLookup(color.rgb, color.a);
	#endif

    gl_FragColor = color;
}

#endif
