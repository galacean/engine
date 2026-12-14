Shader "Environment/SkyIBL" {
  SubShader "Default" {
    // Pass 0: Capture B1 SkyView LUT + B2 VolumetricCloud Cache into cubemap face
    Pass "SkyCapture" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragCapture;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/AtmosphereCommon.glsl"
      #include "ShaderLibrary/Environment/CloudShadow.glsl"

      sampler2D material_SkyViewLUT;
      sampler2D material_CloudCache;
      // x = faceIndex (0..5), y = hasSkyView (0|1), z = hasClouds (0|1), w = invCloudCacheSize
      vec4 material_SkyIBLParams;

      vec3 skyIBLFaceDir(vec2 uv, float face) {
        vec2 c = uv * 2.0 - 1.0;
        if (face < 0.5) return normalize(vec3(1.0, -c.y, -c.x));
        if (face < 1.5) return normalize(vec3(-1.0, -c.y, c.x));
        if (face < 2.5) return normalize(vec3(c.x, 1.0, c.y));
        if (face < 3.5) return normalize(vec3(c.x, -1.0, -c.y));
        if (face < 4.5) return normalize(vec3(c.x, -c.y, 1.0));
        return normalize(vec3(-c.x, -c.y, -1.0));
      }

      vec3 skyIBLCompressHDR(vec3 col) {
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        if (luma > 12.0) {
          col *= (12.0 + (luma - 12.0) / (1.0 + (luma - 12.0) * 0.12)) / luma;
        }
        return max(col, vec3(0.0));
      }

      void fragCapture(Varyings v) {
        vec3 dir = skyIBLFaceDir(v.v_uv, material_SkyIBLParams.x);
        vec3 col;

        if (material_SkyIBLParams.y > 0.5) {
          float camR = max(camera_AtmosphereCameraParams.x, scene_AtmosphereRadiiParams.x + 0.001);
          col = sampleAtmosphereSkyView(material_SkyViewLUT, dir, camR);

          // Soft angular celestial glint (energy-bounded to prevent GGX specular fireflies)
          float intensity = scene_AtmosphereOzoneParams.w;
          int lightCount = int(scene_AtmosphereGroundParams.w + 0.5);
          if (lightCount > 0 && intensity > 0.0 && dir.y > -0.02) {
            float horizonVis = smoothstep(-0.02, 0.02, dir.y);
            vec3 trans = sampleAtmosphereTransmittance(camR, dir.y);
            for (int k = 0; k < 2; k++) {
              if (k >= lightCount) break;
              float cosTheta = dot(dir, scene_AtmosphereLightDirs[k].xyz);
              float glint = smoothstep(0.9965, 0.9994, cosTheta) * 2.5;
              col += scene_AtmosphereLightColors[k].rgb * trans * (glint * intensity * horizonVis);
            }
          }
        } else {
          col = dir.y >= 0.0
            ? mix(vec3(0.45, 0.52, 0.62), vec3(0.18, 0.32, 0.58), smoothstep(0.0, 0.7, dir.y))
            : vec3(0.14, 0.14, 0.15);
        }

        // Composite B2 Volumetric Clouds directly into the captured sky hemisphere
        if (material_SkyIBLParams.z > 0.5 && dir.y > 0.002) {
          float halfTexel = material_SkyIBLParams.w * 0.5;
          vec2 cloudUV = clamp(cloudHemiOctEncode(dir), vec2(halfTexel), vec2(1.0 - halfTexel));
          vec4 cloud = textureLod(material_CloudCache, cloudUV, 0.0);
          col = col * (1.0 - cloud.a) + cloud.rgb;
        }

        gl_FragColor = vec4(skyIBLCompressHDR(col), 1.0);
      }
    }

    // Pass 1: Pure GPU L2 Spherical Harmonics projection into 9x1 RGBA16F texture (1 draw, zero readPixels, stores E / PI)
    Pass "DiffuseSH" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragDiffuseSH;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Common/Common.glsl"

      samplerCube material_SourceCube;
      // x = sourceLod (16x16 mip), y = encodeInvRange (0 for float RT, 0.5/RANGE for RGBA8), z = encodeBias, w = unused
      vec4 material_SkyIBLParams;

      vec3 skyIBLFaceDir(vec2 uv, float face) {
        vec2 c = uv * 2.0 - 1.0;
        if (face < 0.5) return normalize(vec3(1.0, -c.y, -c.x));
        if (face < 1.5) return normalize(vec3(-1.0, -c.y, c.x));
        if (face < 2.5) return normalize(vec3(c.x, 1.0, c.y));
        if (face < 3.5) return normalize(vec3(c.x, -1.0, -c.y));
        if (face < 4.5) return normalize(vec3(c.x, -c.y, 1.0));
        return normalize(vec3(-c.x, -c.y, -1.0));
      }

      float evalSHPoly(int idx, vec3 n) {
        if (idx == 0) return 1.0;
        if (idx == 1) return n.y;
        if (idx == 2) return n.z;
        if (idx == 3) return n.x;
        if (idx == 4) return n.y * n.x;
        if (idx == 5) return n.y * n.z;
        if (idx == 6) return 3.0 * n.z * n.z - 1.0;
        if (idx == 7) return n.z * n.x;
        return n.x * n.x - n.y * n.y;
      }

      float shNormWeight(int idx) {
        if (idx == 0) return 1.0;
        if (idx < 4) return 2.0;
        if (idx == 6) return 0.3125;
        if (idx == 8) return 0.9375;
        return 3.75;
      }

      void fragDiffuseSH(Varyings v) {
        int idx = clamp(int(floor(v.v_uv.x * 9.0)), 0, 8);
        float srcLod = material_SkyIBLParams.x;
        vec3 acc = vec3(0.0);
        float wSum = 0.0;

        for (int f = 0; f < 6; f++) {
          float ff = float(f);
          for (int y = 0; y < 16; y++) {
            float vCoord = (float(y) + 0.5) / 16.0;
            float cy = vCoord * 2.0 - 1.0;
            for (int x = 0; x < 16; x++) {
              float uCoord = (float(x) + 0.5) / 16.0;
              float cx = uCoord * 2.0 - 1.0;
              float dA = 1.0 / pow(1.0 + cx * cx + cy * cy, 1.5);
              vec3 dir = skyIBLFaceDir(vec2(uCoord, vCoord), ff);
              vec3 rad = textureLod(material_SourceCube, dir, srcLod).rgb;
              acc += rad * (evalSHPoly(idx, dir) * dA);
              wSum += dA;
            }
          }
        }

        // Align SkyView radiance scale (ATMOSPHERE_SOLAR_ILLUMINANCE=12) to Galacean PBR DirectLight (~5:1 sun-to-sky shadow contrast)
        vec3 coeff = acc * (shNormWeight(idx) * 0.26 / max(wSum, 1e-5));
        if (material_SkyIBLParams.y > 0.0) {
          coeff = clamp(coeff * material_SkyIBLParams.y + vec3(material_SkyIBLParams.z), vec3(0.0), vec3(1.0));
        }
        gl_FragColor = vec4(coeff, 1.0);
      }
    }

    // Pass 2: GGX Specular Prefilter Cubemap (PDF-driven sourceLod for firefly-free reflections)
    Pass "SpecularPrefilter" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragSpecular;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Common/Common.glsl"

      samplerCube material_SourceCube;
      // x = faceIndex (0..5), y = roughness (0..1), z = sourceSize, w = sampleCount
      vec4 material_SkyIBLParams;

      vec3 skyIBLFaceDir(vec2 uv, float face) {
        vec2 c = uv * 2.0 - 1.0;
        if (face < 0.5) return normalize(vec3(1.0, -c.y, -c.x));
        if (face < 1.5) return normalize(vec3(-1.0, -c.y, c.x));
        if (face < 2.5) return normalize(vec3(c.x, 1.0, c.y));
        if (face < 3.5) return normalize(vec3(c.x, -1.0, -c.y));
        if (face < 4.5) return normalize(vec3(c.x, -c.y, 1.0));
        return normalize(vec3(-c.x, -c.y, -1.0));
      }

      float skyIBLVanDerCorput(uint bits) {
        bits = (bits << 16u) | (bits >> 16u);
        bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
        bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
        bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
        bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
        return float(bits) * 2.3283064365386963e-10;
      }

      void fragSpecular(Varyings v) {
        vec3 N = skyIBLFaceDir(v.v_uv, material_SkyIBLParams.x);
        float roughness = clamp(material_SkyIBLParams.y, 0.0, 1.0);
        // Balance specular reflection radiance against Galacean PBR direct light scale (prevents dielectric/water whiteout)
        const float SPEC_SCALE = 0.62;
        if (roughness <= 0.001) {
          gl_FragColor = vec4(max(textureLod(material_SourceCube, N, 0.0).rgb * SPEC_SCALE, vec3(0.0)), 1.0);
          return;
        }

        vec3 up = abs(N.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
        vec3 T = normalize(cross(up, N));
        vec3 B = cross(N, T);

        float a = max(0.002025, roughness * roughness);
        float a2 = a * a;
        float srcSize = max(material_SkyIBLParams.z, 1.0);
        float saTexel = 4.0 * PI / (6.0 * srcSize * srcSize);
        int nSamples = int(material_SkyIBLParams.w + 0.5);

        vec3 sum = vec3(0.0);
        float wSum = 0.0;
        for (int i = 0; i < 48; i++) {
          if (i >= nSamples) break;
          vec2 xi = vec2(float(i) / float(nSamples), skyIBLVanDerCorput(uint(i)) * 0.995);
          float phi = 2.0 * PI * xi.x;
          float cosTheta = sqrt((1.0 - xi.y) / (1.0 + (a2 - 1.0) * xi.y));
          float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
          vec3 H = normalize(T * (cos(phi) * sinTheta) + B * (sin(phi) * sinTheta) + N * cosTheta);
          vec3 L = normalize(2.0 * dot(N, H) * H - N);
          float NoL = max(dot(N, L), 0.0);
          if (NoL > 0.0) {
            float NoH = max(dot(N, H), 0.0);
            float denom = (NoH * NoH) * (a2 - 1.0) + 1.0;
            float pdf = max(a2 / (4.0 * PI * denom * denom), 1e-5);
            float lod = max(0.5 * log2(1.0 / (float(nSamples) * pdf * saTexel)), 0.0);
            sum += textureLod(material_SourceCube, L, lod).rgb * NoL;
            wSum += NoL;
          }
        }
        gl_FragColor = vec4(max((sum / max(wSum, 1e-5)) * SPEC_SCALE, vec3(0.0)), 1.0);
      }
    }
  }
}
