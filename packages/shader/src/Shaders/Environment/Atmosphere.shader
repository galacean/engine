Shader "Environment/Atmosphere" {
  SubShader "Default" {
    // Pass 0: Transmittance LUT (256 x 64)
    Pass "Transmittance" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragTransmittance;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/AtmosphereCommon.glsl"

      void fragTransmittance(Varyings v) {
        float r;
        float mu;
        atmoUVToTransmittanceParams(v.v_uv, r, mu);

        vec3 ro = vec3(0.0, r, 0.0);
        vec3 rd = vec3(sqrt(max(0.0, 1.0 - mu * mu)), mu, 0.0);
        float rb = scene_AtmosphereRadiiParams.x;
        float tMax = atmoRaySphereIntersectNearest(ro, rd, scene_AtmosphereRadiiParams.y);
        if (tMax <= 0.0) {
          gl_FragColor = vec4(1.0);
          return;
        }

        const int STEP_COUNT = 40;
        float dt = tMax / float(STEP_COUNT);
        vec3 opticalDepth = vec3(0.0);
        for (int i = 0; i < STEP_COUNT; i++) {
          vec3 p = ro + rd * ((float(i) + 0.5) * dt);
          opticalDepth += sampleAtmosphereMedium(length(p) - rb).extinction * dt;
        }
        gl_FragColor = vec4(exp(-opticalDepth), 1.0);
      }
    }

    // Pass 1: Multi-Scattering LUT (32 x 32)
    Pass "MultiScattering" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragMultiScattering;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/AtmosphereCommon.glsl"

      void fragMultiScattering(Varyings v) {
        float rb = scene_AtmosphereRadiiParams.x;
        float rt = scene_AtmosphereRadiiParams.y;
        float u = clamp(atmoFromSubUvsToUnitExact(v.v_uv.x, ATMOSPHERE_MULTISCATTER_LUT_SIZE), 0.0, 1.0);
        float vNorm = clamp(atmoFromSubUvsToUnitExact(v.v_uv.y, ATMOSPHERE_MULTISCATTER_LUT_SIZE), 0.0, 1.0);

        float cosSunZenith = u * 2.0 - 1.0;
        vec3 ro = vec3(0.0, rb + clamp(vNorm * (rt - rb), 0.001, rt - rb - 0.001), 0.0);
        vec3 sunDir = vec3(sqrt(max(0.0, 1.0 - cosSunZenith * cosSunZenith)), cosSunZenith, 0.0);

        const int DIR_COUNT = 64;
        const int STEP_COUNT = 20;
        const float ISO_PHASE = 1.0 / (4.0 * PI);
        const float GOLDEN_ANGLE = 2.399963229728653;

        vec3 lumTotal = vec3(0.0);
        vec3 fmsTotal = vec3(0.0);

        for (int d = 0; d < DIR_COUNT; d++) {
          float y = 1.0 - (float(d) + 0.5) * (2.0 / float(DIR_COUNT));
          float sinTheta = sqrt(max(0.0, 1.0 - y * y));
          float phi = float(d) * GOLDEN_ANGLE;
          vec3 rd = vec3(cos(phi) * sinTheta, y, sin(phi) * sinTheta);

          float tAtmo = atmoRaySphereIntersectNearest(ro, rd, rt);
          float tGround = atmoRaySphereIntersectNearest(ro, rd, rb);
          bool hitsGround = tGround >= 0.0 && (tAtmo < 0.0 || tGround < tAtmo);
          float tMax = hitsGround ? tGround : tAtmo;
          if (tMax <= 0.0) continue;

          float dt = tMax / float(STEP_COUNT);
          vec3 throughput = vec3(1.0);
          vec3 lum = vec3(0.0);
          vec3 fms = vec3(0.0);

          for (int i = 0; i < STEP_COUNT; i++) {
            vec3 p = ro + rd * ((float(i) + 0.3) * dt);
            float pr = length(p);
            AtmoMediumSample m = sampleAtmosphereMedium(pr - rb);
            vec3 sampleTrans = exp(-m.extinction * dt);
            vec3 invExt = 1.0 / max(m.extinction, vec3(1e-6));

            fms += throughput * (m.scatteringTotal - m.scatteringTotal * sampleTrans) * invExt;
            if (atmoRaySphereIntersectNearest(p, sunDir, rb) < 0.0) {
              vec3 sLum = sampleAtmosphereTransmittance(pr, dot(p / max(pr, 1e-5), sunDir)) * m.scatteringTotal * ISO_PHASE;
              lum += throughput * (sLum - sLum * sampleTrans) * invExt;
            }
            throughput *= sampleTrans;
          }

          if (hitsGround) {
            vec3 hitPos = ro + rd * tGround;
            float hitR = length(hitPos);
            float nDotL = max(dot(hitPos / max(hitR, 1e-5), sunDir), 0.0);
            if (nDotL > 0.0) {
              lum += throughput * (scene_AtmosphereGroundParams.rgb * RECIPROCAL_PI) * nDotL * sampleAtmosphereTransmittance(hitR, nDotL);
            }
          }
          lumTotal += lum;
          fmsTotal += fms;
        }

        float invDirs = 1.0 / float(DIR_COUNT);
        vec3 psiMs = (lumTotal * invDirs) / (vec3(1.0) - min(fmsTotal * invDirs, vec3(0.95)));
        gl_FragColor = vec4(max(psiMs, vec3(0.0)), 1.0);
      }
    }

    // Pass 2: SkyView LUT (adaptive resolution & step count by quality tier)
    Pass "SkyView" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragSkyView;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/AtmosphereCommon.glsl"

      void fragSkyView(Varyings v) {
        float rb = scene_AtmosphereRadiiParams.x;
        float rt = scene_AtmosphereRadiiParams.y;
        float msFactor = scene_AtmosphereRadiiParams.w;
        float mieG = scene_AtmosphereMieExtParams.w;
        float intensity = scene_AtmosphereOzoneParams.w;
        int lightCount = int(scene_AtmosphereGroundParams.w + 0.5);
        if (lightCount <= 0 || intensity <= 0.0) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        float camR = max(camera_AtmosphereCameraParams.x, rb + 0.001);
        vec3 ro = vec3(0.0, camR, 0.0);
        vec3 rd = atmoSkyViewUVToDir(v.v_uv, camR);
        vec2 atmoHit = atmoRaySphereIntersect(ro, rd, rt);
        if (atmoHit.y <= 0.0) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        float tStart = max(0.0, atmoHit.x);
        float tEnd = atmoHit.y;
        float tGround = atmoRaySphereIntersectNearest(ro, rd, rb);
        bool hitsGround = tGround >= 0.0 && tGround < tEnd;
        if (hitsGround) tEnd = tGround;

        float rayLength = tEnd - tStart;
        if (rayLength <= 1e-5) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        float q = camera_AtmosphereCameraParams.w;
        int stepCount = q < 0.5 ? 16 : (q < 1.5 ? 24 : 32);
        vec3 lum = vec3(0.0);
        vec3 throughput = vec3(1.0);
        float tPrev = tStart;

        for (int i = 0; i < 32; i++) {
          if (i >= stepCount) break;
          float t0 = float(i) / float(stepCount);
          float t1 = float(i + 1) / float(stepCount);
          float dist1 = tStart + rayLength * (t1 * t1);
          float distMid = tStart + rayLength * mix(t0 * t0, t1 * t1, 0.35);
          float dt = dist1 - tPrev;
          tPrev = dist1;
          atmoIntegrateScatteringStep(ro + rd * distMid, rd, dt, lightCount, rb, msFactor, mieG, lum, throughput);
        }

        // Below-horizon planet surface matched to Galacean PBR direct light radiance scale
        if (hitsGround) {
          vec3 hitPos = ro + rd * tGround;
          float hitR = length(hitPos);
          vec3 hitNormal = hitPos / max(hitR, 1e-5);
          vec3 groundLight = vec3(0.0);
          for (int k = 0; k < 2; k++) {
            if (k >= lightCount) break;
            float nDotL = dot(hitNormal, scene_AtmosphereLightDirs[k].xyz);
            vec3 direct = nDotL > 0.0 ? sampleAtmosphereTransmittance(hitR, nDotL) * nDotL : vec3(0.0);
            vec3 indirect = sampleAtmosphereMultiScattering(hitR, nDotL) * (ATMOSPHERE_SOLAR_ILLUMINANCE * RECIPROCAL_PI * msFactor);
            groundLight += scene_AtmosphereLightColors[k].rgb * (direct + indirect);
          }
          lum += throughput * scene_AtmosphereGroundParams.rgb * groundLight;
        }
        gl_FragColor = vec4(max(lum * intensity, vec3(0.0)), 1.0);
      }
    }

    // Pass 3: Aerial Perspective LUT (4x4 tiled 2D frustum volume across 16 depth slices)
    Pass "AerialPerspective" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragAerialPerspective;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/AtmosphereCommon.glsl"

      mat4 camera_AtmosphereInvViewProj;
      vec3 camera_Position;

      void fragAerialPerspective(Varyings v) {
        float rb = scene_AtmosphereRadiiParams.x;
        float rt = scene_AtmosphereRadiiParams.y;
        float msFactor = scene_AtmosphereRadiiParams.w;
        float mieG = scene_AtmosphereMieExtParams.w;
        float intensity = scene_AtmosphereOzoneParams.w;
        int lightCount = int(scene_AtmosphereGroundParams.w + 0.5);
        float maxDistKm = max(camera_AtmosphereCameraParams.y, 0.001);
        float apScale = max(camera_AtmosphereCameraParams.z, 0.0);
        if (lightCount <= 0 || apScale <= 0.0) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        float tileSize = atmoGetAPTileSize();
        vec2 gridCoord = v.v_uv * vec2(ATMOSPHERE_AP_TILES_X, ATMOSPHERE_AP_TILES_Y);
        vec2 tileIndex = floor(gridCoord);
        vec2 tileUV = fract(gridCoord);
        vec2 screenUV = clamp(
          vec2(atmoFromSubUvsToUnitExact(tileUV.x, tileSize), atmoFromSubUvsToUnitExact(tileUV.y, tileSize)),
          vec2(0.0), vec2(1.0)
        );
        float sliceIndex = tileIndex.y * ATMOSPHERE_AP_TILES_X + tileIndex.x;

        vec4 farWorld = camera_AtmosphereInvViewProj * vec4(screenUV * 2.0 - 1.0, 1.0, 1.0);
        vec3 rd = normalize(farWorld.xyz / max(abs(farWorld.w), 1e-5) - camera_Position);

        float sliceT = (sliceIndex + 1.0) / ATMOSPHERE_AP_SLICE_COUNT;
        float marchDistKm = maxDistKm * (sliceT * sliceT) * apScale;
        float camR = max(camera_AtmosphereCameraParams.x, rb + 0.001);
        vec3 ro = vec3(0.0, camR, 0.0);

        vec2 atmoHit = atmoRaySphereIntersect(ro, rd, rt);
        if (atmoHit.y <= 0.0) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        float tStart = max(0.0, atmoHit.x);
        float rayLength = min(marchDistKm, atmoHit.y) - tStart;
        if (rayLength <= 1e-6) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        float q = camera_AtmosphereCameraParams.w;
        int stepCount = q < 0.5 ? 8 : (q < 1.5 ? 12 : 16);
        float dt = rayLength / float(stepCount);
        vec3 lum = vec3(0.0);
        vec3 throughput = vec3(1.0);
        for (int i = 0; i < 16; i++) {
          if (i >= stepCount) break;
          atmoIntegrateScatteringStep(ro + rd * (tStart + (float(i) + 0.5) * dt), rd, dt, lightCount, rb, msFactor, mieG, lum, throughput);
        }

        float avgTrans = clamp((throughput.r + throughput.g + throughput.b) * (1.0 / 3.0), 0.0, 1.0);
        gl_FragColor = vec4(max(lum * intensity, vec3(0.0)), avgTrans);
      }
    }
  }
}
