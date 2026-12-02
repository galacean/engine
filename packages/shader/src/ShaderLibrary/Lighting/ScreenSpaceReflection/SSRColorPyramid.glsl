#ifndef SSR_COLOR_PYRAMID_INCLUDED
#define SSR_COLOR_PYRAMID_INCLUDED

highp sampler2D renderer_BlitTexture;
vec4 renderer_texelSize;
vec4 renderer_SourceScaleOffset;
#ifndef SSR_COLOR_PYRAMID_FULL_RES
  vec4 material_SSRDestTexelSize;
#endif

// Clamp below R11G11B10_UFloat 10-bit blue max finite (64512) to prevent Inf re-overflow during mip generation.
vec3 sanitizeHDR(vec3 c) {
  vec3 nonNeg = vec3(
    c.r >= 0.0 ? c.r : 0.0,
    c.g >= 0.0 ? c.g : 0.0,
    c.b >= 0.0 ? c.b : 0.0
  );
  return min(nonNeg, vec3(64512.0));
}

#ifndef SSR_COLOR_PYRAMID_FULL_RES
  float karisWeight(vec3 c) {
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    return 1.0 / (1.0 + lum);
  }
#endif

void captureColorFragment(Varyings v) {
  vec2 scale = renderer_SourceScaleOffset.xy;
  vec2 offset = renderer_SourceScaleOffset.zw;
  vec2 baseUV = v.v_uv * scale + offset;
  #ifdef SSR_COLOR_PYRAMID_FULL_RES
    vec2 hs = renderer_texelSize.xy * 0.5;
  #else
    vec2 hs = max(renderer_texelSize.xy * 0.5, material_SSRDestTexelSize.xy * scale * 0.25);
  #endif
  vec2 inset = min(hs, scale * 0.5);
  vec2 uvMin = offset + inset;
  vec2 uvMax = offset + scale - inset;
  #ifdef SSR_COLOR_PYRAMID_FULL_RES
    vec3 avg = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV, uvMin, uvMax), 0.0).rgb);
    gl_FragColor = vec4(avg, 1.0);
  #else
    vec3 c0 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2(-hs.x, -hs.y), uvMin, uvMax), 0.0).rgb);
    vec3 c1 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2( hs.x, -hs.y), uvMin, uvMax), 0.0).rgb);
    vec3 c2 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2(-hs.x,  hs.y), uvMin, uvMax), 0.0).rgb);
    vec3 c3 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2( hs.x,  hs.y), uvMin, uvMax), 0.0).rgb);

    float w0 = karisWeight(c0);
    float w1 = karisWeight(c1);
    float w2 = karisWeight(c2);
    float w3 = karisWeight(c3);
    vec3 avg = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / (w0 + w1 + w2 + w3);
    gl_FragColor = vec4(avg, 1.0);
  #endif
}

#endif
