#ifndef CLOUD_SHADOW_INCLUDED
#define CLOUD_SHADOW_INCLUDED

// Shared Hemi-Octahedron direction encoding for B2 VolumetricCloud cache, CloudShadow, and B3 SkyIBL
vec2 cloudHemiOctEncode(vec3 dir) {
    vec3 ray = normalize(dir);
    vec2 d = ray.xz / max(abs(ray.x) + max(ray.y, 0.0) + abs(ray.z), 1e-5);
    return vec2(d.x + d.y, d.x - d.y) * 0.5 + 0.5;
}

vec3 cloudHemiOctDecode(vec2 uv) {
    vec2 sq = uv * 2.0 - 1.0;
    vec2 d = vec2((sq.x + sq.y) * 0.5, (sq.x - sq.y) * 0.5);
    return normalize(vec3(d.x, max(0.0, 1.0 - abs(d.x) - abs(d.y)), d.y));
}

#ifdef SCENE_CLOUD_SHADOW
    sampler2D scene_CloudDirectionCache;
    // xyz = world origin of direction cache, w = shadowStrength (0..1)
    vec4 scene_CloudShadowOrigin;
    // xyz = unit direction toward primary celestial light, w = invCacheResolution
    vec4 scene_CloudShadowSunDir;
    // x = planetRadiusMeters, y = cloudAltitudeMeters, z = cloudThicknessMeters, w = ready (0 or 1)
    vec4 scene_CloudLayerParams;

    // Evaluate transmittance through high-altitude volumetric cloud deck toward primary sunlight (1 = sunlit, 0 = full cloud shadow).
    // Reusable by PBR/BlinnPhong ground shading AND Window 1 volumetric crepuscular rays.
    float sampleSceneCloudShadow(vec3 positionWS) {
        if (scene_CloudLayerParams.w < 0.5 || scene_CloudShadowOrigin.w <= 0.001) return 1.0;

        vec3 sunDir = scene_CloudShadowSunDir.xyz;
        if (sunDir.y <= 0.01) return 1.0;

        float planetR = max(scene_CloudLayerParams.x, 100000.0);
        float invR = 1.0 / planetR;
        float innerR = 1.0 + scene_CloudLayerParams.y * invR;
        vec3 center = vec3(scene_CloudShadowOrigin.x, -planetR, scene_CloudShadowOrigin.z);
        vec3 rel = (positionWS - center) * invR;
        float proj = dot(rel, sunDir);
        float disc = proj * proj - dot(rel, rel) + innerR * innerR;
        if (disc <= 0.0) return 1.0;

        float distToBase = (-proj + sqrt(disc)) * planetR;
        if (distToBase <= 0.0) return 1.0;

        vec3 cloudPoint = positionWS + sunDir * distToBase;
        vec3 rayFromOrigin = normalize(cloudPoint - scene_CloudShadowOrigin.xyz);
        if (rayFromOrigin.y <= 0.005) return 1.0;

        float halfTexel = scene_CloudShadowSunDir.w * 0.5;
        vec2 uv = clamp(cloudHemiOctEncode(rayFromOrigin), vec2(halfTexel), vec2(1.0 - halfTexel));
        float cloudAlpha = textureLod(scene_CloudDirectionCache, uv, 0.0).a;
        return clamp(1.0 - cloudAlpha * scene_CloudShadowOrigin.w, 0.0, 1.0);
    }
#else
    float sampleSceneCloudShadow(vec3 positionWS) {
        return 1.0;
    }
#endif

#endif
