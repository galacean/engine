#ifndef POST_COMMON
#define POST_COMMON

#include "ShaderLibrary/Common/Common.glsl"
#define FLT_MIN  1.175494351e-38 // Minimum normalized positive floating-point number
#define HALF_MIN 6.103515625e-5  // 2^-14, the same value for 10, 11 and 16-bit: https://www.khronos.org/opengl/wiki/Small_Float_Formats
#define HALF_MAX 65504.0 // (2 - 2^-10) * 2^15
#define HDR_SAFE_MAX 64512.0 // The B10 finite maximum, (2 - 2^-5) * 2^15, also fits FP16.

float min3(vec3 val) { return min(min(val.x, val.y), val.z); }
float max3(vec3 val) { return max(max(val.x, val.y), val.z); }

float softKneeScale(float brightness, float threshold, float knee) {
    float excess = brightness - threshold;
    float softness = clamp(excess + knee, 0.0, 2.0 * knee);
    softness *= softness / (4.0 * knee + 1e-4);
    return max(excess, softness) / max(brightness, 1e-4);
}

const float INVERT_LOG10 = 0.43429448190325176;

float log10(float x){
    return log(x) * INVERT_LOG10;
}

#endif
