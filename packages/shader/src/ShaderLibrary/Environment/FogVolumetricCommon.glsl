#ifndef FOG_VOLUMETRIC_COMMON_INCLUDED
#define FOG_VOLUMETRIC_COMMON_INCLUDED

#include "ShaderLibrary/Common/Common.glsl"

// Cornette-Shanks phase function normalized to 4*PI spherical mean (mean = 1.0 over unit sphere).
// cosTheta = dot(rayDir, dirToLight), g in [-0.85, 0.92].
float cornetteShanksPhase(float cosTheta, float g) {
    float g2 = g * g;
    float num = 1.5 * (1.0 - g2) * (1.0 + cosTheta * cosTheta);
    float base = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
    float den = (2.0 + g2) * base * sqrt(base);
    return num / den;
}

// Local extinction coefficient sigma(y) matching analytic height fog in Fog.glsl.
float evalHeightFogDensity(float y, float density, float baseHeight, float heightFalloff) {
    return density * exp(-clamp(heightFalloff * (y - baseHeight), -40.0, 80.0));
}

// Analytic optical depth along a segment of length `dist` from altitude `y0` to `y1`.
float evalHeightOpticalDepth(float y0, float y1, float dist, float density, float baseHeight, float heightFalloff) {
    if (density <= 0.0 || dist <= 0.0) {
        return 0.0;
    }
    float a = heightFalloff * (y0 - baseHeight);
    float b = heightFalloff * (y1 - baseHeight);
    float minExp = clamp(min(a, b), -40.0, 80.0);
    float delta = abs(b - a);
    float phi = delta > 1e-3 ? (1.0 - exp(-delta)) / delta : (1.0 - delta * (0.5 - delta * 0.16666667));
    return density * dist * exp(-minExp) * phi;
}

// Smooth range cutoff window matching Light.glsl (used with equi-angular sampling where 1/distSq cancels analytically).
float evalVolumetricRangeWindow(float distSq, float cutoffDistance) {
    if (cutoffDistance <= 0.0) {
        return 1.0;
    }
    float invDist = 1.0 / cutoffDistance;
    float factor = min((distSq * invDist) * invDist, 1.0);
    float smoothFactor = 1.0 - factor * factor;
    return smoothFactor * smoothFactor;
}

// Kulla & Fajardo (2012) equi-angular sampling setup for PointLight / SpotLight ray segments.
void setupEquiAngularSpan(
    vec3 rayOrigin,
    vec3 rayDir,
    vec3 lightPos,
    float segStart,
    float segEnd,
    out float tClosest,
    out float perpDist,
    out float theta0,
    out float dTheta,
    float stepCount
) {
    tClosest = dot(lightPos - rayOrigin, rayDir);
    vec3 closestOffset = (rayOrigin + rayDir * tClosest) - lightPos;
    perpDist = sqrt(max(dot(closestOffset, closestOffset), 0.04));
    theta0 = atan(segStart - tClosest, perpDist);
    float theta1 = atan(segEnd - tClosest, perpDist);
    dTheta = (theta1 - theta0) / stepCount;
}

// Cauchy relative-depth bilateral weight (s = 12 => s^2 = 144).
float evalBilateralDepthWeight(float centerDepth, float sampleDepth) {
    float relDiff = abs(sampleDepth - centerDepth) / max(centerDepth, 1e-4);
    return 1.0 / (1.0 + 144.0 * relDiff * relDiff);
}

// Converts a raw hardware depth sample to linear [0, 1] depth in camera space.
float evalLinear01Depth(float rawDepth) {
    return saturate(remapDepthBufferEyeDepth(rawDepth) / max(camera_ProjectionParams.z, 1e-4));
}

// Clamps a ray segment [tStart, tEnd] to a bounding sphere; radius <= 0 leaves span unchanged.
bool intersectRaySphereSpan(
    vec3 rayOrigin,
    vec3 rayDir,
    vec3 center,
    float radius,
    float tStart,
    float tEnd,
    out float segStart,
    out float segEnd
) {
    segStart = tStart;
    segEnd = tEnd;
    if (radius > 0.0) {
        vec3 oc = rayOrigin - center;
        float b = dot(oc, rayDir);
        float c = dot(oc, oc) - radius * radius;
        float disc = b * b - c;
        if (disc <= 0.0) {
            return false;
        }
        float sq = sqrt(disc);
        segStart = max(tStart, -b - sq);
        segEnd = min(tEnd, -b + sq);
    }
    return segEnd > segStart;
}

// Evaluates local density inside a normalized local-space volume (q in [-1, 1]^3).
// Designed as a clean extension point for future 3D density texture sampling.
float evalLocalFogVolumeShapeDensity(
    vec3 q,
    float peakDensity,
    float shape,
    float edgeFalloff,
    float heightFalloff
) {
    float edgeWeight = 1.0;
    if (shape > 0.5) {
        float distNorm = length(q);
        if (distNorm >= 1.0) {
            return 0.0;
        }
        if (edgeFalloff > 1e-4) {
            float inner = max(1.0 - edgeFalloff, 0.0);
            float w = 1.0 - smoothstep(inner, 1.0, distNorm);
            edgeWeight = w * w;
        }
    } else {
        vec3 aq = abs(q);
        if (max(max(aq.x, aq.y), aq.z) >= 1.0) {
            return 0.0;
        }
        if (edgeFalloff > 1e-4) {
            float inner = max(1.0 - edgeFalloff, 0.0);
            vec3 w = vec3(1.0) - smoothstep(vec3(inner), vec3(1.0), aq);
            float edge = w.x * w.y * w.z;
            edgeWeight = edge * edge;
        }
    }
    float heightWeight = heightFalloff > 1e-4 ? exp(-heightFalloff * (q.y * 0.5 + 0.5) * 4.0) : 1.0;
    return peakDensity * edgeWeight * heightWeight;
}

// Reconstruct world-space ray origin, unit direction, scene hit distance, and linear01 depth from screen UV.
void reconstructVolumetricRay(
    vec2 uv,
    float rawDepth,
    mat4 invViewProjMat,
    vec3 cameraPos,
    vec3 cameraForward,
    out vec3 rayOrigin,
    out vec3 rayDir,
    out float sceneDist,
    out float linear01Depth
) {
    vec2 ndc = vec2(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    float farPlane = camera_ProjectionParams.z;
    float eyeDepth = remapDepthBufferEyeDepth(rawDepth);
    linear01Depth = saturate(eyeDepth / max(farPlane, 1e-4));

    #ifdef CAMERA_ORTHOGRAPHIC
        vec4 nearH = invViewProjMat * vec4(ndc, -1.0, 1.0);
        vec4 farH = invViewProjMat * vec4(ndc, 1.0, 1.0);
        vec3 pNear = nearH.xyz / nearH.w;
        vec3 pFar = farH.xyz / farH.w;
        rayDir = safeNormalize(pFar - pNear);
        rayOrigin = pNear - rayDir * camera_ProjectionParams.y;
        sceneDist = rawDepth >= 0.99999 ? farPlane : eyeDepth;
    #else
        rayOrigin = cameraPos;
        if (rawDepth >= 0.99999) {
            vec4 farH = invViewProjMat * vec4(ndc, 1.0, 1.0);
            rayDir = safeNormalize(farH.xyz / farH.w - cameraPos);
            sceneDist = farPlane;
        } else {
            vec4 posH = invViewProjMat * vec4(ndc, rawDepth * 2.0 - 1.0, 1.0);
            vec3 worldPos = posH.xyz / posH.w;
            vec3 rayVec = worldPos - cameraPos;
            sceneDist = length(rayVec);
            rayDir = sceneDist > 1e-5 ? rayVec / sceneDist : cameraForward;
        }
    #endif
}

#endif
