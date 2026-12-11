#ifndef TEXTURE_SHEET_ANIMATION_INCLUDED
#define TEXTURE_SHEET_ANIMATION_INCLUDED

#if defined(RENDERER_TSA_FRAME_CURVE) || defined(RENDERER_TSA_FRAME_RANDOM_CURVES)
    float renderer_TSACycles;
    vec3 renderer_TSATillingParams; // x:subU y:subV z:tileCount
    vec2 renderer_TSAFrameMaxCurve[4]; // x:time y:value

    #ifdef RENDERER_TSA_FRAME_RANDOM_CURVES
        vec2 renderer_TSAFrameMinCurve[4]; // x:time y:value
    #endif
#endif

vec2 computeParticleUV(Attributes attributes, in vec2 uv, in float normalizedAge) {
    #if defined(RENDERER_TSA_FRAME_CURVE) || defined(RENDERER_TSA_FRAME_RANDOM_CURVES)
        float scaledNormalizedAge = normalizedAge * renderer_TSACycles;
        float cycleNormalizedAge = scaledNormalizedAge - floor(scaledNormalizedAge);
        float normalizedFrame = evaluateParticleCurve(renderer_TSAFrameMaxCurve, cycleNormalizedAge);
        #ifdef RENDERER_TSA_FRAME_RANDOM_CURVES
            normalizedFrame = mix(evaluateParticleCurve(renderer_TSAFrameMinCurve, cycleNormalizedAge), normalizedFrame, attributes.a_VelocityRandomTSA.w);
        #endif

        float frame = floor(normalizedFrame * renderer_TSATillingParams.z);

        // 用整数列数做行列拆分。直接用 subU(1/cols) 反乘会让 cols=7 这类
        // 无法精确表示的值算出 6.9999995，floor 后落到上一行，取到黑块。
        float columns = floor(1.0 / renderer_TSATillingParams.x + 0.5);
        float tileRowIndex = floor(frame / columns);
        float tileColumn = frame - tileRowIndex * columns;
        uv.x += tileColumn * renderer_TSATillingParams.x;
        uv.y += tileRowIndex * renderer_TSATillingParams.y;
    #endif

    return uv;
}

#endif
