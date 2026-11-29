#ifndef TERRAIN_PROJECT_SURFACE_COVERAGE_INCLUDED
#define TERRAIN_PROJECT_SURFACE_COVERAGE_INCLUDED

#ifdef MATERIAL_ENABLE_COVERAGE

sampler2D material_CoverageBaseTexture;
sampler2D material_CoverageNormalTexture;
#if !defined(MATERIAL_COVERAGE_CONSTANT_PROPERTIES) && !defined(SCENE_SURFACE_CLIMATE_DRY)
  sampler2D material_CoverageMetallicSmoothnessTexture;
#endif
#if !defined(MATERIAL_COVERAGE_VERTEX_MASK) && !defined(MATERIAL_COVERAGE_SLOPE_MASK)
  sampler2D material_CoverageMaskTexture;
  float material_CoverageOverlayMethod;
  float material_CoverageOffset;
  float material_CoverageBalance;
  float material_CoverageMaskContrast;
  vec2 material_CoverageMaskTiling;
#endif
vec4 material_CoverageColor;
float material_CoverageTiling;
float material_CoverageNormalScale;
#ifndef SCENE_SURFACE_CLIMATE_DRY
  float material_CoverageMetallic;
  float material_CoverageSmoothness;
  float material_CoverageSmoothnessSource;
#endif
float material_CoverageNormalBlending;
#if defined(MATERIAL_COVERAGE_VERTEX_MASK) || defined(MATERIAL_COVERAGE_SLOPE_MASK)
  vec4 material_CoverageMaskRemap;
  vec4 material_CoverageVertexChannel;
#endif

struct TerrainProjectSurfaceCoverageResult {
  vec3 albedoColor;
  float metallic;
  float smoothness;
  vec3 normalWS;
};

vec3 terrainProjectCoverageWeights(vec3 normalWS) {
  vec3 weights = pow(abs(normalWS), vec3(10.0));
  return weights / (weights.x + weights.y + weights.z + 0.00001);
}

vec2 terrainProjectRotateCoverageUv(vec2 value, vec2 cosineSine) {
  return vec2(
    cosineSine.x * value.x + cosineSine.y * value.y,
    cosineSine.x * value.y - cosineSine.y * value.x
  );
}

float terrainProjectCoverageRandomCell(vec2 cell) {
  vec3 value = fract(vec3(cell.xyx) * 0.1031);
  value += dot(value, value.yzx + 33.33);
  return fract((value.x + value.y) * value.z);
}

void terrainProjectPrepareCoverageUvGrad(
  vec2 baseUv,
  vec2 baseDdx,
  vec2 baseDdy,
  vec2 cellOffset,
  out vec2 sampleUv,
  out vec2 sampleDdx,
  out vec2 sampleDdy,
  out vec2 tangentCosineSine
) {
  sampleUv = baseUv;
  sampleDdx = baseDdx;
  sampleDdy = baseDdy;
  tangentCosineSine = vec2(1.0, 0.0);
#ifdef MATERIAL_ENABLE_COVERAGE_DETILING
  vec2 cell = floor(baseUv + vec2(0.5));
  float angle = (terrainProjectCoverageRandomCell(cell + cellOffset) * 2.0 - 1.0) * PI;
  vec2 cosineSine = vec2(cos(angle), sin(angle));
  sampleUv = terrainProjectRotateCoverageUv(baseUv - cell, cosineSine) + cell;
  sampleDdx = terrainProjectRotateCoverageUv(sampleDdx, cosineSine);
  sampleDdy = terrainProjectRotateCoverageUv(sampleDdy, cosineSine);
  tangentCosineSine = vec2(cosineSine.x, -cosineSine.y);
#endif
}

vec4 terrainProjectSampleCoverageColorProjectionGrad(vec2 baseUv, vec2 baseDdx, vec2 baseDdy, vec2 cellOffset) {
  vec2 sampleUv;
  vec2 sampleDdx;
  vec2 sampleDdy;
  vec2 tangentCosineSine;
  terrainProjectPrepareCoverageUvGrad(baseUv, baseDdx, baseDdy, cellOffset, sampleUv, sampleDdx, sampleDdy, tangentCosineSine);
  vec4 color = textureGrad(material_CoverageBaseTexture, sampleUv, sampleDdx, sampleDdy);
  #ifdef ENGINE_NO_SRGB
    color = sRGBToLinear(color);
  #endif
  return color;
}

vec4 terrainProjectSampleCoverageLinearProjectionGrad(
  sampler2D source,
  vec2 baseUv,
  vec2 baseDdx,
  vec2 baseDdy,
  vec2 cellOffset,
  out vec2 tangentCosineSine
) {
  vec2 sampleUv;
  vec2 sampleDdx;
  vec2 sampleDdy;
  terrainProjectPrepareCoverageUvGrad(baseUv, baseDdx, baseDdy, cellOffset, sampleUv, sampleDdx, sampleDdy, tangentCosineSine);
  return textureGrad(source, sampleUv, sampleDdx, sampleDdy);
}

vec4 terrainProjectSampleCoverageColorGrad(vec3 positionWS, vec3 dpx, vec3 dpy, vec3 normalWS, vec3 weights) {
  vec3 normalSign = sign(normalWS);
  vec4 result = vec4(0.0);
  if (weights.x > 0.005) {
    vec2 sx = vec2(normalSign.x, 1.0) * material_CoverageTiling;
    result += terrainProjectSampleCoverageColorProjectionGrad(
      positionWS.zy * sx,
      dpx.zy * sx,
      dpy.zy * sx,
      vec2(17.0, 3.0)
    ) * weights.x;
  }
  if (weights.y > 0.005) {
    vec2 sy = vec2(normalSign.y, 1.0) * material_CoverageTiling;
    result += terrainProjectSampleCoverageColorProjectionGrad(
      positionWS.xz * sy,
      dpx.xz * sy,
      dpy.xz * sy,
      vec2(31.0, 11.0)
    ) * weights.y;
  }
  if (weights.z > 0.005) {
    vec2 sz = vec2(-normalSign.z, 1.0) * material_CoverageTiling;
    result += terrainProjectSampleCoverageColorProjectionGrad(
      positionWS.xy * sz,
      dpx.xy * sz,
      dpy.xy * sz,
      vec2(47.0, 19.0)
    ) * weights.z;
  }
  return result;
}

#if !defined(MATERIAL_COVERAGE_CONSTANT_PROPERTIES) && !defined(SCENE_SURFACE_CLIMATE_DRY)
vec4 terrainProjectSampleCoverageMetallicSmoothnessGrad(vec3 positionWS, vec3 dpx, vec3 dpy, vec3 normalWS, vec3 weights) {
  vec3 normalSign = sign(normalWS);
  vec2 rotation;
  vec4 result = vec4(0.0);
  if (weights.x > 0.005) {
    vec2 sx = vec2(normalSign.x, 1.0) * material_CoverageTiling;
    result += terrainProjectSampleCoverageLinearProjectionGrad(
      material_CoverageMetallicSmoothnessTexture,
      positionWS.zy * sx,
      dpx.zy * sx,
      dpy.zy * sx,
      vec2(17.0, 3.0),
      rotation
    ) * weights.x;
  }
  if (weights.y > 0.005) {
    vec2 sy = vec2(normalSign.y, 1.0) * material_CoverageTiling;
    result += terrainProjectSampleCoverageLinearProjectionGrad(
      material_CoverageMetallicSmoothnessTexture,
      positionWS.xz * sy,
      dpx.xz * sy,
      dpy.xz * sy,
      vec2(31.0, 11.0),
      rotation
    ) * weights.y;
  }
  if (weights.z > 0.005) {
    vec2 sz = vec2(-normalSign.z, 1.0) * material_CoverageTiling;
    result += terrainProjectSampleCoverageLinearProjectionGrad(
      material_CoverageMetallicSmoothnessTexture,
      positionWS.xy * sz,
      dpx.xy * sz,
      dpy.xy * sz,
      vec2(47.0, 19.0),
      rotation
    ) * weights.z;
  }
  return result;
}
#endif

vec3 terrainProjectUnpackCoverageNormal(vec4 packedNormal) {
  vec3 normal = packedNormal.xyz * 2.0 - 1.0;
  normal.xy *= material_CoverageNormalScale;
  normal.z = mix(1.0, normal.z, clamp(material_CoverageNormalScale, 0.0, 1.0));
  return normal;
}

vec3 terrainProjectSampleCoverageNormalGrad(vec3 positionWS, vec3 dpx, vec3 dpy, vec3 normalWS, vec3 weights) {
  if (material_CoverageNormalScale <= 0.001) {
    return normalWS;
  }
  vec3 normalSign = sign(normalWS);
  vec3 blended = vec3(0.0);
  if (weights.x > 0.005) {
    vec2 xRotation;
    vec2 sx = vec2(normalSign.x, 1.0) * material_CoverageTiling;
    vec3 xSample = terrainProjectUnpackCoverageNormal(terrainProjectSampleCoverageLinearProjectionGrad(
      material_CoverageNormalTexture,
      positionWS.zy * sx,
      dpx.zy * sx,
      dpy.zy * sx,
      vec2(17.0, 3.0),
      xRotation
    ));
    #ifdef MATERIAL_ENABLE_COVERAGE_DETILING
      xSample.xy = terrainProjectRotateCoverageUv(xSample.xy, xRotation);
    #endif
    blended += vec3(xSample.xy * vec2(normalSign.x, 1.0) + normalWS.zy, normalWS.x).zyx * weights.x;
  }
  if (weights.y > 0.005) {
    vec2 yRotation;
    vec2 sy = vec2(normalSign.y, 1.0) * material_CoverageTiling;
    vec3 ySample = terrainProjectUnpackCoverageNormal(terrainProjectSampleCoverageLinearProjectionGrad(
      material_CoverageNormalTexture,
      positionWS.xz * sy,
      dpx.xz * sy,
      dpy.xz * sy,
      vec2(31.0, 11.0),
      yRotation
    ));
    #ifdef MATERIAL_ENABLE_COVERAGE_DETILING
      ySample.xy = terrainProjectRotateCoverageUv(ySample.xy, yRotation);
    #endif
    blended += vec3(ySample.xy * vec2(normalSign.y, 1.0) + normalWS.xz, normalWS.y).xzy * weights.y;
  }
  if (weights.z > 0.005) {
    vec2 zRotation;
    vec2 sz = vec2(-normalSign.z, 1.0) * material_CoverageTiling;
    vec3 zSample = terrainProjectUnpackCoverageNormal(terrainProjectSampleCoverageLinearProjectionGrad(
      material_CoverageNormalTexture,
      positionWS.xy * sz,
      dpx.xy * sz,
      dpy.xy * sz,
      vec2(47.0, 19.0),
      zRotation
    ));
    #ifdef MATERIAL_ENABLE_COVERAGE_DETILING
      zSample.xy = terrainProjectRotateCoverageUv(zSample.xy, zRotation);
    #endif
    blended += vec3(zSample.xy * vec2(-normalSign.z, 1.0) + normalWS.xy, normalWS.z) * weights.z;
  }
  return normalize(blended);
}

vec3 terrainProjectBlendCoverageNormals(vec3 baseNormal, vec3 coverageNormal) {
  return normalize(vec3(baseNormal.xy + coverageNormal.xy, baseNormal.z * coverageNormal.z));
}

TerrainProjectSurfaceCoverageResult terrainProjectApplySurfaceCoverage(
  Varyings varyings,
  vec3 geometryNormalWS,
  mat3 tangentToWorld,
  vec3 baseTangentNormal,
  vec3 baseNormalWS,
  vec3 albedoColor,
  float metallic,
  float smoothness
) {
  // Precompute world-position derivatives in uniform control flow for all conditional textureGrad fetches.
  vec3 posDdx = dFdx(varyings.positionWS);
  vec3 posDdy = dFdy(varyings.positionWS);
  vec3 triplanarWeights = terrainProjectCoverageWeights(geometryNormalWS);

  #ifdef MATERIAL_COVERAGE_SLOPE_MASK
    vec3 precomputedCoverageNormalWS = terrainProjectSampleCoverageNormalGrad(
      varyings.positionWS,
      posDdx,
      posDdy,
      geometryNormalWS,
      triplanarWeights
    );
  #endif

  #if defined(MATERIAL_COVERAGE_VERTEX_MASK) || defined(MATERIAL_COVERAGE_SLOPE_MASK)
    #ifdef MATERIAL_COVERAGE_VERTEX_MASK
      float authoredMask = dot(varyings.coverageColor, material_CoverageVertexChannel);
      authoredMask = clamp((pow(abs(authoredMask), material_CoverageMaskRemap.x) - 0.5) * material_CoverageMaskRemap.y + 0.5, 0.0, 1.0);
      authoredMask *= pow(authoredMask, 1.0 - material_CoverageMaskRemap.z);
    #else
      float authoredMask = precomputedCoverageNormalWS.y;
    #endif
    float coverageMask = pow(clamp(authoredMask + material_CoverageMaskRemap.z, 0.0, 1.0),
      max(0.001, material_CoverageMaskRemap.w)) * material_CoverageColor.a;
  #else
    float coverageNormal = baseNormalWS.y;
    #ifdef MATERIAL_COVERAGE_USE_LOCAL_NORMAL
      coverageNormal = normalize(varyings.sourceNormalOS).y;
    #endif
    float overlayNormal = mix(
      coverageNormal,
      varyings.sourcePositionOSY,
      material_CoverageOverlayMethod
    );
    float offsetNormal = overlayNormal + (1.0 - material_CoverageOffset);
    float slopeCoverage = mix(offsetNormal, 1.0 - offsetNormal, material_CoverageBalance);
    float maskSample = texture2D(
      material_CoverageMaskTexture,
      varyings.uv * material_CoverageMaskTiling
    ).g;
    float contrastMask = mix(1.0 - maskSample, maskSample, material_CoverageMaskContrast);
    float coverageMask = clamp(slopeCoverage * clamp(contrastMask, 0.0, 1.0), 0.0, 1.0);
  #endif

  TerrainProjectSurfaceCoverageResult result;
  result.albedoColor = albedoColor;
  result.metallic = metallic;
  result.smoothness = smoothness;
  result.normalWS = baseNormalWS;

  if (coverageMask <= 0.001) {
    return result;
  }

  vec4 coverageColor = terrainProjectSampleCoverageColorGrad(
    varyings.positionWS,
    posDdx,
    posDdy,
    geometryNormalWS,
    triplanarWeights
  );

  #ifndef SCENE_SURFACE_CLIMATE_DRY
    #ifdef MATERIAL_COVERAGE_CONSTANT_PROPERTIES
      vec4 coverageMetallicSmoothness = vec4(1.0);
    #else
      vec4 coverageMetallicSmoothness = terrainProjectSampleCoverageMetallicSmoothnessGrad(
        varyings.positionWS,
        posDdx,
        posDdy,
        geometryNormalWS,
        triplanarWeights
      );
    #endif
    float coverageSmoothness = mix(
      coverageMetallicSmoothness.a,
      coverageColor.a,
      material_CoverageSmoothnessSource
    ) * material_CoverageSmoothness;
    result.metallic = mix(metallic, material_CoverageMetallic * coverageMetallicSmoothness.r, coverageMask);
    result.smoothness = mix(smoothness, coverageSmoothness, coverageMask);
  #endif

  #ifdef MATERIAL_COVERAGE_SLOPE_MASK
    vec3 coverageNormalWS = precomputedCoverageNormalWS;
  #else
    vec3 coverageNormalWS = terrainProjectSampleCoverageNormalGrad(
      varyings.positionWS,
      posDdx,
      posDdy,
      geometryNormalWS,
      triplanarWeights
    );
  #endif

  vec3 coverageTangentNormal = vec3(
    dot(tangentToWorld[0], coverageNormalWS),
    dot(tangentToWorld[1], coverageNormalWS),
    dot(tangentToWorld[2], coverageNormalWS)
  );
  vec3 blendedCoverageNormal = mix(
    terrainProjectBlendCoverageNormals(baseTangentNormal, coverageTangentNormal),
    coverageTangentNormal,
    1.0 - material_CoverageNormalBlending
  );
  vec3 finalTangentNormal = normalize(mix(baseTangentNormal, blendedCoverageNormal, coverageMask));

  vec3 coverageAlbedo = material_CoverageColor.rgb * coverageColor.rgb;
  #ifdef MATERIAL_COVERAGE_SEASON_SPECIES
    coverageAlbedo = terrainProjectApplySeasonColor(coverageAlbedo, MATERIAL_COVERAGE_SEASON_SPECIES);
  #endif
  result.albedoColor = mix(albedoColor, coverageAlbedo, coverageMask);
  result.normalWS = normalize(tangentToWorld * finalTangentNormal);
  return result;
}

#endif

#endif
