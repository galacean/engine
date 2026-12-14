#ifndef ATMOSPHERE_COMMON_INCLUDED
#define ATMOSPHERE_COMMON_INCLUDED

#include "ShaderLibrary/Common/Common.glsl"

// Hillaire 2020 planetary atmosphere LUT constants
#define ATMOSPHERE_TRANSMITTANCE_LUT_WIDTH 256.0
#define ATMOSPHERE_TRANSMITTANCE_LUT_HEIGHT 64.0
#define ATMOSPHERE_MULTISCATTER_LUT_SIZE 32.0
#define ATMOSPHERE_AP_TILES_X 4.0
#define ATMOSPHERE_AP_TILES_Y 4.0
#define ATMOSPHERE_AP_SLICE_COUNT 16.0
#define ATMOSPHERE_SOLAR_ILLUMINANCE 12.0

// Scene-level physical atmosphere parameters and precomputed LUTs
// Radii: x=Rb, y=Rt, z=sqrt(Rt^2-Rb^2), w=multiScatteringFactor
vec4 scene_AtmosphereRadiiParams;
vec4 scene_AtmosphereRayleighParams; // rgb=scattering, w=1/scaleHeight
vec4 scene_AtmosphereMieParams;      // rgb=scattering, w=1/scaleHeight
vec4 scene_AtmosphereMieExtParams;   // rgb=extinction, w=anisotropy
vec4 scene_AtmosphereOzoneParams;    // rgb=absorption, w=intensity
vec4 scene_AtmosphereGroundParams;   // rgb=groundAlbedo, w=lightCount (0..2)
vec4 scene_AtmosphereLightDirs[2];   // xyz=dir toward celestial body, w=cos(angularRadius)
vec4 scene_AtmosphereLightColors[2]; // rgb=linear color, w=DirectLight index (-1 unused)

sampler2D scene_AtmosphereTransmittanceLUT;
sampler2D scene_AtmosphereMultiScatterLUT;

// Camera-level LUTs and pose: x=camRadiusKm, y=apMaxDistKm, z=apScale, w=qualityTier (0=Low, 1=Medium, 2=High)
vec4 camera_AtmosphereCameraParams;
sampler2D camera_AtmosphereSkyViewLUT;
sampler2D camera_AtmosphereAerialPerspectiveLUT;

float atmoFromUnitToSubUvsExact(float u, float res) { return (u * (res - 1.0) + 0.5) / res; }
float atmoFromSubUvsToUnitExact(float u, float res) { return (u - 0.5 / res) * (res / (res - 1.0)); }
float atmoGetSkyViewHeight() { return camera_AtmosphereCameraParams.w < 0.5 ? 72.0 : (camera_AtmosphereCameraParams.w < 1.5 ? 108.0 : 144.0); }
float atmoGetAPTileSize() { return camera_AtmosphereCameraParams.w < 0.5 ? 16.0 : 32.0; }

vec2 atmoRaySphereIntersect(vec3 ro, vec3 rd, float rad) {
    float b = dot(ro, rd);
    float d = b * b - (dot(ro, ro) - rad * rad);
    if (d < 0.0) return vec2(-1.0);
    float s = sqrt(d);
    return vec2(-b - s, -b + s);
}

float atmoRaySphereIntersectNearest(vec3 ro, vec3 rd, float rad) {
    vec2 hit = atmoRaySphereIntersect(ro, rd, rad);
    if (hit.y < 0.0) return -1.0;
    return hit.x >= 0.0 ? hit.x : hit.y;
}

float atmoRayleighPhase(float cosTheta) { return (3.0 / (16.0 * PI)) * (1.0 + cosTheta * cosTheta); }

float atmoMiePhaseHG(float cosTheta, float g) {
    float g2 = g * g;
    float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
    return (1.0 - g2) / (4.0 * PI * denom * sqrt(denom));
}

struct AtmoMediumSample {
    vec3 scatteringRayleigh;
    vec3 scatteringMie;
    vec3 scatteringTotal;
    vec3 extinction;
};

AtmoMediumSample sampleAtmosphereMedium(float altitudeKm) {
    float h = max(altitudeKm, 0.0);
    float densityR = exp(-h * scene_AtmosphereRayleighParams.w);
    float densityM = exp(-h * scene_AtmosphereMieParams.w);
    float densityO = max(0.0, 1.0 - abs(h - 25.0) / 15.0);

    AtmoMediumSample m;
    m.scatteringRayleigh = scene_AtmosphereRayleighParams.rgb * densityR;
    m.scatteringMie = scene_AtmosphereMieParams.rgb * densityM;
    m.scatteringTotal = m.scatteringRayleigh + m.scatteringMie;
    m.extinction = m.scatteringRayleigh + scene_AtmosphereMieExtParams.rgb * densityM + scene_AtmosphereOzoneParams.rgb * densityO;
    return m;
}

vec2 atmoTransmittanceParamsToUV(float r, float mu) {
    float rb = scene_AtmosphereRadiiParams.x;
    float rt = scene_AtmosphereRadiiParams.y;
    float H = scene_AtmosphereRadiiParams.z;
    float clampedR = clamp(r, rb, rt);
    float rho = sqrt(max(0.0, clampedR * clampedR - rb * rb));
    float dMin = rt - clampedR;
    float dMax = rho + H;
    float d = max(0.0, -clampedR * mu + sqrt(max(0.0, clampedR * clampedR * (mu * mu - 1.0) + rt * rt)));
    return vec2(
        atmoFromUnitToSubUvsExact(clamp((d - dMin) / max(dMax - dMin, 1e-5), 0.0, 1.0), ATMOSPHERE_TRANSMITTANCE_LUT_WIDTH),
        atmoFromUnitToSubUvsExact(clamp(rho / max(H, 1e-5), 0.0, 1.0), ATMOSPHERE_TRANSMITTANCE_LUT_HEIGHT)
    );
}

void atmoUVToTransmittanceParams(vec2 uv, out float r, out float mu) {
    float rb = scene_AtmosphereRadiiParams.x;
    float rt = scene_AtmosphereRadiiParams.y;
    float H = scene_AtmosphereRadiiParams.z;
    float xMu = clamp(atmoFromSubUvsToUnitExact(uv.x, ATMOSPHERE_TRANSMITTANCE_LUT_WIDTH), 0.0, 1.0);
    float xR = clamp(atmoFromSubUvsToUnitExact(uv.y, ATMOSPHERE_TRANSMITTANCE_LUT_HEIGHT), 0.0, 1.0);
    float rho = H * xR;
    r = sqrt(rho * rho + rb * rb);
    float dMin = rt - r;
    float d = dMin + xMu * (rho + H - dMin);
    mu = (d <= 1e-5) ? 1.0 : clamp((H * H - rho * rho - d * d) / max(2.0 * r * d, 1e-5), -1.0, 1.0);
}

vec3 sampleAtmosphereTransmittance(float r, float mu) {
    return textureLod(scene_AtmosphereTransmittanceLUT, atmoTransmittanceParamsToUV(r, mu), 0.0).rgb;
}

vec3 sampleAtmosphereMultiScattering(float r, float cosSunZenith) {
    float rb = scene_AtmosphereRadiiParams.x;
    float rt = scene_AtmosphereRadiiParams.y;
    vec2 uv = vec2(
        atmoFromUnitToSubUvsExact(clamp(cosSunZenith * 0.5 + 0.5, 0.0, 1.0), ATMOSPHERE_MULTISCATTER_LUT_SIZE),
        atmoFromUnitToSubUvsExact(clamp((r - rb) / max(rt - rb, 1e-5), 0.0, 1.0), ATMOSPHERE_MULTISCATTER_LUT_SIZE)
    );
    return textureLod(scene_AtmosphereMultiScatterLUT, uv, 0.0).rgb;
}

vec2 atmoSkyViewDirToUV(vec3 dir, float camRadiusKm) {
    float rb = scene_AtmosphereRadiiParams.x;
    float r = max(camRadiusKm, rb + 0.001);
    float horizonAngle = acos(clamp(rb / r, 0.0, 1.0));
    float u = atan(dir.z, dir.x) / (2.0 * PI) + 0.5;
    float lat = asin(clamp(dir.y, -1.0, 1.0));
    float v = (lat >= -horizonAngle)
        ? 0.5 + 0.5 * sqrt(clamp((lat + horizonAngle) / max(0.5 * PI + horizonAngle, 1e-4), 0.0, 1.0))
        : 0.5 - 0.5 * sqrt(clamp((-horizonAngle - lat) / max(0.5 * PI - horizonAngle, 1e-4), 0.0, 1.0));
    float halfY = 0.5 / atmoGetSkyViewHeight();
    return vec2(u, clamp(v, halfY, 1.0 - halfY));
}

vec3 atmoSkyViewUVToDir(vec2 uv, float camRadiusKm) {
    float rb = scene_AtmosphereRadiiParams.x;
    float r = max(camRadiusKm, rb + 0.001);
    float horizonAngle = acos(clamp(rb / r, 0.0, 1.0));
    float azimuth = (uv.x - 0.5) * (2.0 * PI);
    float lat;
    if (uv.y >= 0.5) {
        float t = (uv.y - 0.5) * 2.0;
        lat = -horizonAngle + t * t * (0.5 * PI + horizonAngle);
    } else {
        float t = (0.5 - uv.y) * 2.0;
        lat = -horizonAngle - t * t * max(0.5 * PI - horizonAngle, 1e-4);
    }
    float cosLat = cos(lat);
    return vec3(cosLat * cos(azimuth), sin(lat), cosLat * sin(azimuth));
}

vec3 sampleAtmosphereSkyView(sampler2D skyViewLUT, vec3 dir, float camRadiusKm) {
    return textureLod(skyViewLUT, atmoSkyViewDirToUV(normalize(dir), camRadiusKm), 0.0).rgb;
}

void atmoIntegrateScatteringStep(vec3 p, vec3 rd, float dt, int lightCount, float rb, float msFactor, float mieG, inout vec3 lum, inout vec3 throughput) {
    float pr = length(p);
    vec3 up = p / max(pr, 1e-5);
    AtmoMediumSample m = sampleAtmosphereMedium(max(pr - rb, 0.0));
    vec3 sampleTrans = exp(-m.extinction * dt);
    vec3 invExt = 1.0 / max(m.extinction, vec3(1e-6));

    vec3 stepScat = vec3(0.0);
    for (int k = 0; k < 2; k++) {
        if (k >= lightCount) break;
        vec3 lightDir = scene_AtmosphereLightDirs[k].xyz;
        float cosTheta = dot(rd, lightDir);
        float lightMu = dot(up, lightDir);
        float shadow = atmoRaySphereIntersectNearest(p, lightDir, rb) < 0.0 ? 1.0 : 0.0;
        vec3 single = sampleAtmosphereTransmittance(pr, lightMu) * shadow *
            (m.scatteringRayleigh * atmoRayleighPhase(cosTheta) + m.scatteringMie * atmoMiePhaseHG(cosTheta, mieG));
        vec3 multi = sampleAtmosphereMultiScattering(pr, lightMu) * m.scatteringTotal * msFactor;
        stepScat += (scene_AtmosphereLightColors[k].rgb * ATMOSPHERE_SOLAR_ILLUMINANCE) * (single + multi);
    }
    lum += throughput * (stepScat - stepScat * sampleTrans) * invExt;
    throughput *= sampleTrans;
}

vec3 evaluateAtmosphereLightTransmittance(vec3 positionWS, vec3 dirToLight) {
    float rb = scene_AtmosphereRadiiParams.x;
    vec3 planetPos = vec3(positionWS.x * 0.001, rb + max(positionWS.y * 0.001, 0.001), positionWS.z * 0.001);
    float r = length(planetPos);
    float mu = dot(planetPos / max(r, 1e-5), dirToLight);
    float sinH = clamp(rb / max(r, rb), 0.0, 1.0);
    float cosH = -sqrt(max(0.0, 1.0 - sinH * sinH));
    return sampleAtmosphereTransmittance(r, mu) * smoothstep(cosH - 0.015, cosH + 0.015, mu);
}

#ifdef CAMERA_ATMOSPHERE
vec3 applyAtmosphereLightTransmittance(int lightIndex, vec3 positionWS, vec3 lightDirection, vec3 lightColor) {
    float count = scene_AtmosphereGroundParams.w;
    if ((count > 0.5 && scene_AtmosphereLightColors[0].w >= -0.5 && lightIndex == int(scene_AtmosphereLightColors[0].w + 0.5)) ||
        (count > 1.5 && scene_AtmosphereLightColors[1].w >= -0.5 && lightIndex == int(scene_AtmosphereLightColors[1].w + 0.5))) {
        return lightColor * evaluateAtmosphereLightTransmittance(positionWS, -lightDirection);
    }
    return lightColor;
}
#endif

#ifdef CAMERA_AERIAL_PERSPECTIVE
vec4 sampleAerialPerspectiveSlice(vec2 screenUV, int slice) {
    float halfTexel = 0.5 / atmoGetAPTileSize();
    vec2 tileUV = clamp(screenUV, vec2(halfTexel), vec2(1.0 - halfTexel));
    vec2 tile = vec2(mod(float(slice), ATMOSPHERE_AP_TILES_X), floor(float(slice) / ATMOSPHERE_AP_TILES_X));
    return textureLod(camera_AtmosphereAerialPerspectiveLUT, (tile + tileUV) / vec2(ATMOSPHERE_AP_TILES_X, ATMOSPHERE_AP_TILES_Y), 0.0);
}

vec4 sampleAerialPerspective(vec3 positionWS, vec4 positionCS, vec3 cameraPosWS) {
    float maxDistKm = max(camera_AtmosphereCameraParams.y, 0.001);
    float distKm = length(positionWS - cameraPosWS) * 0.001;
    vec2 ndc = positionCS.xy / max(abs(positionCS.w), 1e-5);
    vec2 screenUV = vec2(ndc.x * 0.5 + 0.5, (ndc.y * camera_ProjectionParams.x) * 0.5 + 0.5);

    float dist0Km = maxDistKm / (ATMOSPHERE_AP_SLICE_COUNT * ATMOSPHERE_AP_SLICE_COUNT);
    if (distKm <= dist0Km) {
        return mix(vec4(0.0, 0.0, 0.0, 1.0), sampleAerialPerspectiveSlice(screenUV, 0), clamp(distKm / max(dist0Km, 1e-6), 0.0, 1.0));
    }

    float sliceF = clamp(sqrt(clamp(distKm / maxDistKm, 0.0, 1.0)) * ATMOSPHERE_AP_SLICE_COUNT - 1.0, 0.0, ATMOSPHERE_AP_SLICE_COUNT - 1.0);
    int s0 = int(floor(sliceF));
    int s1 = min(s0 + 1, int(ATMOSPHERE_AP_SLICE_COUNT) - 1);
    return mix(sampleAerialPerspectiveSlice(screenUV, s0), sampleAerialPerspectiveSlice(screenUV, s1), sliceF - float(s0));
}

vec4 applyAerialPerspective(vec4 color, vec3 positionWS, vec4 positionCS, vec3 cameraPosWS) {
    vec4 ap = sampleAerialPerspective(positionWS, positionCS, cameraPosWS);
    color.rgb = color.rgb * ap.a + ap.rgb;
    return color;
}
#endif

#endif
