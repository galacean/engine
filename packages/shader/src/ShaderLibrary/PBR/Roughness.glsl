#ifndef ROUGHNESS_INCLUDED
#define ROUGHNESS_INCLUDED

#define MIN_PERCEPTUAL_ROUGHNESS 0.045
#define MIN_ROUGHNESS            0.002025

float getAARoughnessFactor(vec3 normal) {
    // Kaplanyan 2016, "Stable specular highlights"
    // Tokuyoshi 2017, "Error Reduction and Simplification for Shading Anti-Aliasing"
    // Tokuyoshi and Kaplanyan 2019, "Improved Geometric Specular Antialiasing"
    vec3 dxy = max( abs(dFdx(normal)), abs(dFdy(normal)) );
    return max( max(dxy.x, dxy.y), dxy.z );
}

float getEffectiveRoughness(float roughness, vec3 normal) {
    // Treat NaN derivatives as fully rough before clamp can turn them into a glossy edge.
    float value = roughness + getAARoughnessFactor(normal);
    return value < 1.0 ? max(value, MIN_PERCEPTUAL_ROUGHNESS) : 1.0;
}

#endif
