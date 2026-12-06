import { UniformGridInfo } from "./TopologyBaker";

export const FULLSCREEN_VS = `#version 300 es
void main() {
  float x = -1.0 + float((gl_VertexID & 1) << 2);
  float y = -1.0 + float((gl_VertexID & 2) << 1);
  gl_Position = vec4(x, y, 0.0, 1.0);
}`;

export const TF_EMPTY_FS = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }`;

export const GLSL_SAFE_UNIT = `
vec3 safeUnit(vec3 v, vec3 fallback) {
  float l2 = dot(v, v);
  return l2 > 1e-24 ? v * inversesqrt(l2) : fallback;
}`;

const GLSL_COMMON = `${GLSL_SAFE_UNIT}

float nonzeroSign(float v) {
  return v < 0.0 ? -1.0 : 1.0;
}

vec3 quatRotate(vec4 q, vec3 v) {
  vec3 t = cross(q.xyz, v) * 2.0;
  return v + t * q.w + cross(q.xyz, t);
}

vec3 quatRotateInv(vec4 q, vec3 v) {
  return quatRotate(vec4(-q.xyz, q.w), v);
}

vec4 quatSlerp(vec4 a, vec4 b, float t) {
  float d = dot(a, b);
  if (d < 0.0) {
    b = -b;
    d = -d;
  }
  if (d > 0.9999) {
    return normalize(mix(a, b, t));
  }
  float angle = acos(clamp(d, -1.0, 1.0));
  float s = sin(angle);
  float w0 = sin((1.0 - t) * angle) / s;
  float w1 = sin(t * angle) / s;
  return normalize(a * w0 + b * w1);
}

vec4 quatConj(vec4 q) {
  return vec4(-q.xyz, q.w);
}

vec4 quatMul(vec4 a, vec4 b) {
  return vec4(
    a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz),
    a.w * b.w - dot(a.xyz, b.xyz)
  );
}

float triWave(float x) {
  float f = x - floor(x);
  return 1.0 - 4.0 * abs(f - 0.5);
}

vec3 triNoise3d(vec3 p, float t) {
  vec3 o1 = vec3(
    triWave(p.y * 0.28 + p.z * 0.19 + t * 0.35),
    triWave(p.z * 0.28 - p.x * 0.23 + t * 0.43),
    triWave(p.x * 0.28 + p.y * 0.17 - t * 0.31)
  );
  vec3 o2 = vec3(
    triWave(p.x * 0.53 - p.y * 0.71 + p.z * 0.41 + t * 0.89),
    triWave(p.y * 0.47 + p.z * 0.71 - p.x * 0.37 - t * 0.73),
    triWave(p.z * 0.61 - p.x * 0.71 - p.y * 0.29 + t * 0.97)
  );
  return o1 * 0.65 + o2 * 0.35;
}

vec3 applyAffine3x4(vec4 r0, vec4 r1, vec4 r2, vec3 p) {
  vec4 v = vec4(p, 1.0);
  return vec3(dot(r0, v), dot(r1, v), dot(r2, v));
}

vec3 applyFriction(vec3 p, vec3 prevP, vec3 surfMotion, vec3 worldNormal, float depth, float friction) {
  if (friction <= 0.0) return p;
  vec3 relative = (p - prevP) - surfMotion;
  vec3 tangent = relative - worldNormal * dot(relative, worldNormal);
  float tLen = length(tangent);
  if (tLen > 0.0) {
    p -= tangent * min(1.0, friction * depth / tLen);
  }
  return p;
}

void collideOne(
  inout vec3 p,
  vec3 prevP,
  float margin,
  float t0,
  float t1,
  highp sampler2D dynTex,
  int row
) {
  vec4 pC0 = texelFetch(dynTex, ivec2(0, row), 0);
  vec4 pQ = texelFetch(dynTex, ivec2(1, row), 0);
  vec4 pMeta = texelFetch(dynTex, ivec2(2, row), 0);
  vec4 cC0 = texelFetch(dynTex, ivec2(3, row), 0);
  vec4 cQ = texelFetch(dynTex, ivec2(4, row), 0);
  vec4 cDims = texelFetch(dynTex, ivec2(5, row), 0);

  vec3 center = mix(pC0.xyz, cC0.xyz, t1);
  vec4 q = quatSlerp(pQ, cQ, t1);
  vec3 dims = mix(vec3(pC0.w, pMeta.xy), vec3(cC0.w, cDims.xy), t1);
  int kind = int(pMeta.z + 0.5);
  float friction = pMeta.w;

  vec3 offset = p - center;
  if (kind != 3) {
    float boundR = margin;
    if (kind == 0) boundR += dims.x;
    else if (kind == 1) boundR += dims.z + max(dims.x, dims.y);
    else boundR += length(dims);
    if (dot(offset, offset) > boundR * boundR) return;
  }

  vec3 lp = quatRotateInv(q, offset);
  float dist = 0.0;
  vec3 nLocal = vec3(0.0, 1.0, 0.0);

  if (kind == 0) {
    float dl = length(lp);
    dist = dl - dims.x;
    nLocal = dl > 0.0 ? lp / dl : vec3(1.0, 0.0, 0.0);
  } else if (kind == 1) {
    float r0 = dims.x;
    float r1 = dims.y;
    float halfLen = dims.z;
    float delta = r1 - r0;
    float axisLen = 2.0 * halfLen;
    if (abs(delta) >= axisLen) {
      vec3 sc = delta >= 0.0 ? vec3(0.0, halfLen, 0.0) : vec3(0.0, -halfLen, 0.0);
      float rr = delta >= 0.0 ? r1 : r0;
      vec3 dv = lp - sc;
      float dl = length(dv);
      dist = dl - rr;
      nLocal = dl > 0.0 ? dv / dl : vec3(1.0, 0.0, 0.0);
    } else {
      float s = axisLen > 0.0 ? delta / axisLen : 0.0;
      float c = sqrt(max(0.0, 1.0 - s * s));
      float rho = length(lp.xz);
      float y = lp.y + halfLen;
      float along = rho * s + y * c;
      if (along <= 0.0) {
        vec3 dv = lp - vec3(0.0, -halfLen, 0.0);
        float dl = length(dv);
        dist = dl - r0;
        nLocal = dl > 0.0 ? dv / dl : vec3(1.0, 0.0, 0.0);
      } else if (along >= axisLen * c) {
        vec3 dv = lp - vec3(0.0, halfLen, 0.0);
        float dl = length(dv);
        dist = dl - r1;
        nLocal = dl > 0.0 ? dv / dl : vec3(1.0, 0.0, 0.0);
      } else {
        dist = rho * c - y * s - r0;
        vec2 rdir = rho > 0.0 ? lp.xz / rho : vec2(1.0, 0.0);
        nLocal = vec3(rdir.x * c, -s, rdir.y * c);
      }
    }
  } else if (kind == 2) {
    vec3 qv = abs(lp) - dims;
    vec3 sgn = vec3(nonzeroSign(lp.x), nonzeroSign(lp.y), nonzeroSign(lp.z));
    vec3 outside = max(qv, vec3(0.0)) * sgn;
    float ol = length(outside);
    if (ol > 0.0) {
      dist = ol;
      nLocal = outside / ol;
    } else if (qv.x >= qv.y && qv.x >= qv.z) {
      dist = qv.x;
      nLocal = vec3(sgn.x, 0.0, 0.0);
    } else if (qv.y >= qv.z) {
      dist = qv.y;
      nLocal = vec3(0.0, sgn.y, 0.0);
    } else {
      dist = qv.z;
      nLocal = vec3(0.0, 0.0, sgn.z);
    }
  } else {
    dist = lp.y;
    nLocal = vec3(0.0, 1.0, 0.0);
  }

  float depth = margin - dist;
  if (depth <= 0.0) return;

  vec3 worldNormal = quatRotate(q, nLocal);
  p += worldNormal * depth;
  if (friction > 0.0) {
    vec3 oldCenter = mix(pC0.xyz, cC0.xyz, t0);
    vec4 oldQ = quatSlerp(pQ, cQ, t0);
    vec3 contact = lp - nLocal * dist;
    vec3 surfMotion = (center - oldCenter) + (quatRotate(q, contact) - quatRotate(oldQ, contact));
    p = applyFriction(p, prevP, surfMotion, worldNormal, depth, friction);
  }
}

void evalSkinTarget(
  ivec2 coord,
  int boneBaseRow,
  float t1,
  highp sampler2D skinTex,
  highp sampler2D dynTex,
  float hasBackstop,
  out vec3 targetPos,
  out vec3 targetNorm
) {
  int baseX = coord.x * 5;
  vec4 joints = texelFetch(skinTex, ivec2(baseX + 0, coord.y), 0);
  vec4 weights = texelFetch(skinTex, ivec2(baseX + 1, coord.y), 0);
  vec4 lPosMax = texelFetch(skinTex, ivec2(baseX + 2, coord.y), 0);
  vec4 lNormRad = texelFetch(skinTex, ivec2(baseX + 3, coord.y), 0);

  vec4 pR0 = vec4(0.0), pR1 = vec4(0.0), pR2 = vec4(0.0);
  vec4 cR0 = vec4(0.0), cR1 = vec4(0.0), cR2 = vec4(0.0);
  for (int b = 0; b < 4; b++) {
    float wb = weights[b];
    if (wb <= 0.0) continue;
    int row = boneBaseRow + int(joints[b] + 0.5);
    pR0 += texelFetch(dynTex, ivec2(0, row), 0) * wb;
    pR1 += texelFetch(dynTex, ivec2(1, row), 0) * wb;
    pR2 += texelFetch(dynTex, ivec2(2, row), 0) * wb;
    cR0 += texelFetch(dynTex, ivec2(3, row), 0) * wb;
    cR1 += texelFetch(dynTex, ivec2(4, row), 0) * wb;
    cR2 += texelFetch(dynTex, ivec2(5, row), 0) * wb;
  }

  vec3 p0 = applyAffine3x4(pR0, pR1, pR2, lPosMax.xyz);
  vec3 p1 = applyAffine3x4(cR0, cR1, cR2, lPosMax.xyz);
  targetPos = mix(p0, p1, t1);
  targetNorm = vec3(0.0, 1.0, 0.0);

  if (hasBackstop > 0.0) {
    vec3 ln = lNormRad.xyz;
    mat3 pM = mat3(
      vec3(pR0.x, pR1.x, pR2.x),
      vec3(pR0.y, pR1.y, pR2.y),
      vec3(pR0.z, pR1.z, pR2.z)
    );
    mat3 cM = mat3(
      vec3(cR0.x, cR1.x, cR2.x),
      vec3(cR0.y, cR1.y, cR2.y),
      vec3(cR0.z, cR1.z, cR2.z)
    );
    vec3 pc0 = cross(pM[1], pM[2]);
    float pDet = dot(pM[0], pc0);
    vec3 pn = pDet != 0.0
      ? (pc0 * ln.x + cross(pM[2], pM[0]) * ln.y + cross(pM[0], pM[1]) * ln.z) * (pDet < 0.0 ? -1.0 : 1.0)
      : (pR0.xyz * ln.x + pR1.xyz * ln.y + pR2.xyz * ln.z);
    float pnLen = length(pn);
    if (pnLen > 0.0) pn /= pnLen;

    vec3 cc0 = cross(cM[1], cM[2]);
    float cDet = dot(cM[0], cc0);
    vec3 cn = cDet != 0.0
      ? (cc0 * ln.x + cross(cM[2], cM[0]) * ln.y + cross(cM[0], cM[1]) * ln.z) * (cDet < 0.0 ? -1.0 : 1.0)
      : (cR0.xyz * ln.x + cR1.xyz * ln.y + cR2.xyz * ln.z);
    float cnLen = length(cn);
    if (cnLen > 0.0) cn /= cnLen;

    targetNorm = safeUnit(mix(pn, cn, t1), vec3(0.0, 1.0, 0.0));
  }
}

vec3 evalPinTarget(ivec2 coord, int pinBaseRow, float pinOffset, float t1, highp sampler2D pinLocalTex, highp sampler2D dynTex) {
  int row = pinBaseRow + int(pinOffset + 0.5);
  vec3 local = texelFetch(pinLocalTex, coord, 0).xyz;
  vec3 p0 = applyAffine3x4(
    texelFetch(dynTex, ivec2(0, row), 0),
    texelFetch(dynTex, ivec2(1, row), 0),
    texelFetch(dynTex, ivec2(2, row), 0),
    local
  );
  vec3 p1 = applyAffine3x4(
    texelFetch(dynTex, ivec2(3, row), 0),
    texelFetch(dynTex, ivec2(4, row), 0),
    texelFetch(dynTex, ivec2(5, row), 0),
    local
  );
  return mix(p0, p1, t1);
}
`;

export function buildIntegrateFS(options: {
  isGrid: boolean;
  hasAero: boolean;
  hasSkinned: boolean;
  mixedSteps: boolean;
}): string {
  const { isGrid, hasAero, hasSkinned, mixedSteps } = options;
  return `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uPos, uPrev, uPinLocal, uPinMeta, uDynTex;
${hasSkinned ? "uniform highp sampler2D uSkinTex;" : ""}
${!isGrid && hasAero ? "uniform highp usampler2D uAeroTriTex;\nuniform highp usampler2D uAeroSliceTex;" : ""}
uniform ivec2 uClothDim;
uniform int uTilesX;
uniform int uSubIndex;

layout(location = 0) out vec4 outPos;
${mixedSteps ? "layout(location = 1) out vec4 outPrev;" : ""}
${GLSL_COMMON}

vec3 zoneFlow(int row, vec3 center, float time) {
  vec4 z0 = texelFetch(uDynTex, ivec2(0, row), 0);
  vec4 z1 = texelFetch(uDynTex, ivec2(1, row), 0);
  vec4 z2 = texelFetch(uDynTex, ivec2(2, row), 0);
  vec4 z3 = texelFetch(uDynTex, ivec2(3, row), 0);
  vec4 z4 = texelFetch(uDynTex, ivec2(4, row), 0);
  int mode = int(z0.w + 0.5);
  vec3 offset = center - z0.xyz;
  float d = 1.0;
  vec3 dir = vec3(0.0);
  if (mode == 0) {
    if (z2.x <= 0.0 || z2.y <= 0.0 || z2.z <= 0.0) return vec3(0.0);
    vec3 local = quatRotate(z1, offset);
    d = max(abs(local.x) / z2.x, max(abs(local.y) / z2.y, abs(local.z) / z2.z));
    dir = z3.xyz;
  } else {
    if (z2.x <= 0.0) return vec3(0.0);
    float l = length(offset);
    d = l / z2.x;
    dir = l > 0.0 ? offset / l : vec3(0.0);
  }
  if (d >= 1.0) return vec3(0.0);
  float falloff = clamp(z4.x, 0.0, 1.0);
  float w = falloff == 0.0 ? 1.0 : min((1.0 - d) / falloff, 1.0);
  vec3 flow = dir * (z2.w * w);
  if (z3.w != 0.0) {
    flow += triNoise3d(center, time) * (z3.w * w);
  }
  return flow;
}

void accumTriAero(
  vec3 p, vec3 o, vec3 q, vec3 oq, vec3 r, vec3 orr,
  vec3 baseWind, float turb, float time, int zoneStart, int zoneCount,
  float h, float drag, float lift, inout vec3 accF
) {
  vec3 areaNorm = cross(q - p, r - p);
  vec3 wind = baseWind;
  vec3 center = (p + q + r) * (1.0 / 3.0);
  if (turb != 0.0) wind += triNoise3d(center, time) * turb;
  for (int zi = 0; zi < zoneCount; zi++) {
    wind += zoneFlow(zoneStart + zi, center, time);
  }
  vec3 rel = wind - ((p - o) + (q - oq) + (r - orr)) / (3.0 * h);
  float rda = dot(rel, areaNorm);
  float spd = length(rel);
  if (rda == 0.0 || spd == 0.0) return;
  float pressure = spd * abs(rda) / 12.0;
  vec3 dir = rel / spd;
  vec3 f = dir * (drag * pressure);
  if (lift != 0.0) {
    float ta = length(areaNorm);
    if (ta > 0.0) {
      vec3 facing = (areaNorm / ta) * sign(rda);
      vec3 la = facing - dir * dot(facing, dir);
      float lal = dot(la, la);
      f += (lal > 1e-24 ? la * inversesqrt(lal) : vec3(0.0)) * (lift * pressure);
    }
  }
  accF += f;
}

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  int tx = coord.x / uClothDim.x;
  int ty = coord.y / uClothDim.y;
  int tileId = ty * uTilesX + tx;
  int tRow = tileId * 4;

  vec4 curRaw = texelFetch(uPos, coord, 0);
  vec4 prevRaw = texelFetch(uPrev, coord, 0);
  vec4 f4 = texelFetch(uDynTex, ivec2(4, tRow), 0);
  vec4 f5 = texelFetch(uDynTex, ivec2(5, tRow), 0);
  int tileSteps = int(f5.x + 0.5);

  if (uSubIndex >= tileSteps) {
    outPos = curRaw;
    ${mixedSteps ? "outPrev = prevRaw;" : ""}
    return;
  }

  vec4 pinLocal = texelFetch(uPinLocal, coord, 0);
  float restArea = pinLocal.w;
  vec4 pinMeta = texelFetch(uPinMeta, coord, 0);
  vec4 f0 = texelFetch(uDynTex, ivec2(0, tRow), 0);
  vec4 f1 = texelFetch(uDynTex, ivec2(1, tRow), 0);
  vec4 f2 = texelFetch(uDynTex, ivec2(2, tRow), 0);
  vec4 f6 = texelFetch(uDynTex, ivec2(6, tRow), 0);
  vec4 f7 = texelFetch(uDynTex, ivec2(7, tRow), 0);

  float h = f4.x;
  float time = f4.z + float(uSubIndex) * h;
  float accum = f4.w;
  float t0 = clamp(float(uSubIndex) * h / accum, 0.0, 1.0);
  float t1 = clamp(float(uSubIndex + 1) * h / accum, 0.0, 1.0);

  int pinBaseRow = int(f6.z + 0.5);
  float pinWeight = pinMeta.y;
  float w = 0.0;
  bool isRigidTarget = false;
  ${
    hasSkinned
      ? `
  bool skinActive = f7.z > 0.0;
  float skinMaxDist = 1e20;
  if (skinActive && pinWeight == 0.0) {
    skinMaxDist = texelFetch(uSkinTex, ivec2(coord.x * 5 + 4, coord.y), 0).x;
    isRigidTarget = skinMaxDist == 0.0;
  }`
      : ""
  }

  if (pinWeight >= 1.0 || isRigidTarget) {
    w = 0.0;
  } else {
    w = 1.0 / max(restArea * f2.z, 1e-9);
  }

  vec3 p = curRaw.xyz;
  vec3 o = prevRaw.xyz;

  // Apply non-inertial transport if inertiaScale < 1.0.
  if (f5.z > 0.0) {
    vec4 tA = texelFetch(uDynTex, ivec2(0, tRow + 1), 0);
    vec4 tB = texelFetch(uDynTex, ivec2(1, tRow + 1), 0);
    vec4 tC = texelFetch(uDynTex, ivec2(2, tRow + 1), 0);
    vec4 tD = texelFetch(uDynTex, ivec2(3, tRow + 1), 0);
    float follow = f5.w;
    vec3 c0 = mix(tA.xyz, tC.xyz, t0);
    vec3 dp = (tC.xyz - tA.xyz) * ((t1 - t0) * follow);
    vec4 q0 = quatSlerp(tB, tD, t0);
    vec4 q1 = quatSlerp(tB, tD, t1);
    vec4 dq = quatSlerp(vec4(0.0, 0.0, 0.0, 1.0), quatMul(q1, quatConj(q0)), follow);
    p = quatRotate(dq, p - c0) + c0 + dp;
    o = quatRotate(dq, o - c0) + c0 + dp;
  }

  if (w == 0.0) {
    vec3 targetPos = p;
    if (pinWeight >= 1.0) {
      targetPos = evalPinTarget(coord, pinBaseRow, pinMeta.x, t1, uPinLocal, uDynTex);
    }${
      hasSkinned
        ? ` else {
      vec3 ignoredN;
      evalSkinTarget(coord, int(f7.y + 0.5), t1, uSkinTex, uDynTex, 0.0, targetPos, ignoredN);
    }`
        : ""
    }
    outPos = vec4(targetPos, 0.0);
    ${mixedSteps ? "outPrev = vec4(p, curRaw.w);" : ""}
    return;
  }

  vec3 accelH2 = f0.xyz;
  ${
    hasAero
      ? `
  if (f5.y > 0.0) {
    float h2 = h * h;
    float drag = f2.x;
    float lift = f2.y;
    vec3 baseWind = f1.xyz;
    float turb = f1.w;
    int zoneStart = int(f6.w + 0.5);
    int zoneCount = int(f7.x + 0.5);
    vec3 accF = vec3(0.0);
    ${
      isGrid
        ? `
    int vx = coord.x - tx * uClothDim.x;
    int vy = coord.y - ty * uClothDim.y;
    int W = uClothDim.x;
    int H = uClothDim.y;
    bool hasL = vx > 0, hasR = vx + 1 < W, hasU = vy > 0, hasD = vy + 1 < H;
    vec3 pL = hasL ? texelFetch(uPos, coord + ivec2(-1, 0), 0).xyz : p;
    vec3 oL = hasL ? texelFetch(uPrev, coord + ivec2(-1, 0), 0).xyz : o;
    vec3 pR = hasR ? texelFetch(uPos, coord + ivec2(1, 0), 0).xyz : p;
    vec3 oR = hasR ? texelFetch(uPrev, coord + ivec2(1, 0), 0).xyz : o;
    vec3 pU = hasU ? texelFetch(uPos, coord + ivec2(0, -1), 0).xyz : p;
    vec3 oU = hasU ? texelFetch(uPrev, coord + ivec2(0, -1), 0).xyz : o;
    vec3 pD = hasD ? texelFetch(uPos, coord + ivec2(0, 1), 0).xyz : p;
    vec3 oD = hasD ? texelFetch(uPrev, coord + ivec2(0, 1), 0).xyz : o;
    vec3 pUR = (hasR && hasU) ? texelFetch(uPos, coord + ivec2(1, -1), 0).xyz : p;
    vec3 oUR = (hasR && hasU) ? texelFetch(uPrev, coord + ivec2(1, -1), 0).xyz : o;
    vec3 pDL = (hasL && hasD) ? texelFetch(uPos, coord + ivec2(-1, 1), 0).xyz : p;
    vec3 oDL = (hasL && hasD) ? texelFetch(uPrev, coord + ivec2(-1, 1), 0).xyz : o;
    if (hasR && hasD) accumTriAero(p, o, pD, oD, pR, oR, baseWind, turb, time, zoneStart, zoneCount, h, drag, lift, accF);
    if (hasL && hasU) accumTriAero(p, o, pU, oU, pL, oL, baseWind, turb, time, zoneStart, zoneCount, h, drag, lift, accF);
    if (hasL && hasD) {
      accumTriAero(p, o, pL, oL, pDL, oDL, baseWind, turb, time, zoneStart, zoneCount, h, drag, lift, accF);
      accumTriAero(p, o, pDL, oDL, pD, oD, baseWind, turb, time, zoneStart, zoneCount, h, drag, lift, accF);
    }
    if (hasR && hasU) {
      accumTriAero(p, o, pUR, oUR, pU, oU, baseWind, turb, time, zoneStart, zoneCount, h, drag, lift, accF);
      accumTriAero(p, o, pR, oR, pUR, oUR, baseWind, turb, time, zoneStart, zoneCount, h, drag, lift, accF);
    }`
        : `
    int vx = coord.x - tx * uClothDim.x;
    int vy = coord.y - ty * uClothDim.y;
    ivec2 tileOrigin = ivec2(tx * uClothDim.x, ty * uClothDim.y);
    uvec4 slice = texelFetch(uAeroSliceTex, ivec2(vx, vy), 0);
    int aStart = int(slice.x);
    int aCount = int(slice.y);
    int W = uClothDim.x;
    for (int k = 0; k < aCount; k++) {
      int tidx = aStart + k;
      uvec4 tri = texelFetch(uAeroTriTex, ivec2(tidx & 1023, tidx >> 10), 0);
      int pqi = int(tri.y);
      int pri = int(tri.z);
      ivec2 qc = tileOrigin + ivec2(pqi % W, pqi / W);
      ivec2 rc = tileOrigin + ivec2(pri % W, pri / W);
      accumTriAero(
        p, o,
        texelFetch(uPos, qc, 0).xyz, texelFetch(uPrev, qc, 0).xyz,
        texelFetch(uPos, rc, 0).xyz, texelFetch(uPrev, rc, 0).xyz,
        baseWind, turb, time, zoneStart, zoneCount, h, drag, lift, accF
      );
    }`
    }
    accelH2 += accF * (w * h2);
  }`
      : ""
  }

  outPos = vec4(p + (p - o) * f0.w + accelH2, w);
  ${mixedSteps ? "outPrev = vec4(p, w);" : ""}
}`;
}

export function buildJacobiFS(options: {
  grid: UniformGridInfo | null;
  skipStrides: readonly number[];
  hasSkinned: boolean;
  fusedMrt: boolean;
  mixedSteps: boolean;
}): string {
  const { grid, skipStrides, hasSkinned, fusedMrt } = options;
  const skipGLSL = grid
    ? skipStrides
        .map(
          (s) => `
      if (vx >= ${s}) accumVBDStretchOnly(p, coord + ivec2(-${s}, 0), ${s}.0 * uDx * 1.01, kSkip, g, H_el);
      if (vx + ${s} < W) accumVBDStretchOnly(p, coord + ivec2(${s}, 0), ${s}.0 * uDx * 1.01, kSkip, g, H_el);
      if (vy >= ${s}) accumVBDStretchOnly(p, coord + ivec2(0, -${s}), ${s}.0 * uDy * 1.01, kSkip, g, H_el);
      if (vy + ${s} < Hdim) accumVBDStretchOnly(p, coord + ivec2(0, ${s}), ${s}.0 * uDy * 1.01, kSkip, g, H_el);`
        )
        .join("")
    : "";

  return `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uPos, uPrevIter, uPred, uPrevSub, uTether, uPinLocal, uPinMeta, uDynTex;
${hasSkinned ? "uniform highp sampler2D uSkinTex;" : ""}
${!grid ? "uniform highp usampler2DArray uNbr;" : ""}
uniform ivec2 uClothDim;
uniform int uTilesX;
uniform int uSubIndex;
uniform int uApplyPost;
uniform float uGamma;
uniform float uBeta;
${grid ? "uniform float uDx, uDy, uDiag, uKnightX, uKnightY;" : ""}
layout(location = 0) out vec4 outPos;
${fusedMrt ? "layout(location = 1) out vec4 outNextPred;" : ""}
${GLSL_COMMON}

void accumVBD(vec3 p, ivec2 nbCoord, float restLen, float k, inout vec3 g, inout mat3 H_el) {
  vec3 nb = texelFetch(uPos, nbCoord, 0).xyz;
  vec3 d = p - nb;
  float len2 = dot(d, d);
  if (len2 > 1e-24) {
    float len = sqrt(len2);
    vec3 dir = d / len;
    float t = max(0.0, 1.0 - restLen / len);
    float s = 1.0 - t;
    g += (k * (len - restLen)) * dir;
    vec3 ksDir = (k * s) * dir;
    float kt = k * t;
    H_el[0] += ksDir * dir.x + vec3(kt, 0.0, 0.0);
    H_el[1] += ksDir * dir.y + vec3(0.0, kt, 0.0);
    H_el[2] += ksDir * dir.z + vec3(0.0, 0.0, kt);
  }
}

void accumVBDStretchOnly(vec3 p, ivec2 nbCoord, float restLen, float k, inout vec3 g, inout mat3 H_el) {
  vec3 nb = texelFetch(uPos, nbCoord, 0).xyz;
  vec3 d = p - nb;
  float len2 = dot(d, d);
  if (len2 > restLen * restLen) {
    float len = sqrt(len2);
    vec3 dir = d / len;
    g += (k * (len - restLen)) * dir;
    float t = max(0.0, 1.0 - restLen / len);
    float s = 1.0 - t;
    vec3 ksDir = (k * s) * dir;
    float kt = k * t;
    H_el[0] += ksDir * dir.x + vec3(kt, 0.0, 0.0);
    H_el[1] += ksDir * dir.y + vec3(0.0, kt, 0.0);
    H_el[2] += ksDir * dir.z + vec3(0.0, 0.0, kt);
  }
}

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  int W = uClothDim.x;
  int Hdim = uClothDim.y;
  int tx = coord.x / W;
  int ty = coord.y / Hdim;
  int tileId = ty * uTilesX + tx;
  int tRow = tileId * 4;

  vec4 cur = texelFetch(uPos, coord, 0);
  vec4 f5 = texelFetch(uDynTex, ivec2(5, tRow), 0);
  int tileSteps = int(f5.x + 0.5);

  if (uSubIndex >= tileSteps) {
    ${
      fusedMrt
        ? `outPos = texelFetch(uPrevSub, coord, 0);
    outNextPred = cur;`
        : `outPos = cur;`
    }
    return;
  }

  vec4 f0 = texelFetch(uDynTex, ivec2(0, tRow), 0);
  vec4 f2 = texelFetch(uDynTex, ivec2(2, tRow), 0);
  vec4 f4 = texelFetch(uDynTex, ivec2(4, tRow), 0);
  vec4 f6 = texelFetch(uDynTex, ivec2(6, tRow), 0);
  vec4 f7 = texelFetch(uDynTex, ivec2(7, tRow), 0);

  float h = f4.x;
  float accum = f4.w;
  float t1Next = clamp(float(uSubIndex + 2) * h / accum, 0.0, 1.0);
  float w = cur.w;

  if (w == 0.0) {
    ${
      fusedMrt
        ? `
    if (uSubIndex == tileSteps - 1) {
      outPos = texelFetch(uPrevSub, coord, 0);
      outNextPred = cur;
      return;
    }
    vec4 pinMeta = texelFetch(uPinMeta, coord, 0);
    vec3 nextPin = cur.xyz;
    if (pinMeta.y >= 1.0) {
      nextPin = evalPinTarget(coord, int(f6.z + 0.5), pinMeta.x, t1Next, uPinLocal, uDynTex);
    }${
      hasSkinned
        ? ` else if (f7.z > 0.0) {
      vec3 ignoredN;
      evalSkinTarget(coord, int(f7.y + 0.5), t1Next, uSkinTex, uDynTex, 0.0, nextPin, ignoredN);
    }`
        : ""
    }
    outPos = cur;
    outNextPred = vec4(nextPin, 0.0);`
        : "outPos = cur;"
    }
    return;
  }

  vec4 f3 = texelFetch(uDynTex, ivec2(3, tRow), 0);
  float ks = f3.x;
  float kb = f3.y;
  float kSkip = f3.z;
  float margin = f3.w;
  float invH2 = f4.y;

  vec3 p = cur.xyz;
  vec3 xPred = texelFetch(uPred, coord, 0).xyz;
  float mOverH2 = invH2 / w;
  vec3 g = mOverH2 * (p - xPred);
  mat3 H_el = mat3(0.0);

  ${
    grid
      ? `
  int vx = coord.x - tx * W;
  int vy = coord.y - ty * Hdim;
  if (vx > 0) accumVBD(p, coord + ivec2(-1, 0), uDx, ks, g, H_el);
  if (vx + 1 < W) accumVBD(p, coord + ivec2(1, 0), uDx, ks, g, H_el);
  if (vy > 0) accumVBD(p, coord + ivec2(0, -1), uDy, ks, g, H_el);
  if (vy + 1 < Hdim) accumVBD(p, coord + ivec2(0, 1), uDy, ks, g, H_el);
  if (vx + 1 < W && vy > 0) accumVBD(p, coord + ivec2(1, -1), uDiag, ks, g, H_el);
  if (vx > 0 && vy + 1 < Hdim) accumVBD(p, coord + ivec2(-1, 1), uDiag, ks, g, H_el);

  if (kb > 0.0) {
    if (vx > 0 && vy > 0) accumVBD(p, coord + ivec2(-1, -1), uDiag, kb, g, H_el);
    if (vx + 1 < W && vy + 1 < Hdim) accumVBD(p, coord + ivec2(1, 1), uDiag, kb, g, H_el);
    if (vx + 2 < W && vy > 0) accumVBD(p, coord + ivec2(2, -1), uKnightX, kb, g, H_el);
    if (vx >= 2 && vy + 1 < Hdim) accumVBD(p, coord + ivec2(-2, 1), uKnightX, kb, g, H_el);
    if (vx > 0 && vy + 2 < Hdim) accumVBD(p, coord + ivec2(-1, 2), uKnightY, kb, g, H_el);
    if (vx + 1 < W && vy >= 2) accumVBD(p, coord + ivec2(1, -2), uKnightY, kb, g, H_el);
  }
  ${skipGLSL}`
      : `
  int vx = coord.x - tx * W;
  int vy = coord.y - ty * Hdim;
  ivec2 tileOrigin = ivec2(tx * W, ty * Hdim);
  int layers = textureSize(uNbr, 0).z;
  for (int k = 0; k < layers; k++) {
    uvec2 edge = texelFetch(uNbr, ivec3(vx, vy, k), 0).xy;
    if (edge.x == 0xffffffffu) break;
    uint kind = edge.x >> 28u;
    ivec2 nb = tileOrigin + ivec2(int(edge.x & 0x3fffu), int((edge.x >> 14u) & 0x3fffu));
    float rlen = uintBitsToFloat(edge.y);
    if (kind == 2u) {
      accumVBDStretchOnly(p, nb, rlen, kSkip, g, H_el);
    } else {
      float stiff = kind == 1u ? kb : ks;
      if (stiff > 0.0) accumVBD(p, nb, rlen, stiff, g, H_el);
    }
  }`
  }

  mat3 H = mat3(mOverH2) + H_el;
  vec3 pStep = p - uGamma * (inverse(H) * g);
  if (uBeta != 0.0) {
    p = pStep + uBeta * (p - texelFetch(uPrevIter, coord, 0).xyz);
  } else {
    p = pStep;
  }

  if (uApplyPost != 0) {
    float t0 = clamp(float(uSubIndex) * h / accum, 0.0, 1.0);
    float t1 = clamp(float(uSubIndex + 1) * h / accum, 0.0, 1.0);

    vec4 pinMeta = texelFetch(uPinMeta, coord, 0);
    float pinWeight = pinMeta.y;
    if (pinWeight > 0.0 && pinWeight < 1.0) {
      vec3 pinTarget = evalPinTarget(coord, int(f6.z + 0.5), pinMeta.x, t1, uPinLocal, uDynTex);
      float alpha = (1.0 - pinWeight) / (pinWeight * 240.0 * 240.0 * (h * h));
      p = mix(p, pinTarget, 1.0 / (1.0 + alpha));
    }

    vec4 th = texelFetch(uTether, coord, 0);
    if (th.x >= 0.0) {
      ivec2 ag = ivec2(tx * W + int(th.x + 0.5), ty * Hdim + int(th.y + 0.5));
      vec3 ap = texelFetch(uPos, ag, 0).xyz;
      vec3 td = p - ap;
      float td2 = dot(td, td);
      float maxLen = th.z * (1.0 + f2.w);
      if (td2 > maxLen * maxLen) {
        p = ap + td * (maxLen * inversesqrt(td2));
      }
    }

    ${
      hasSkinned
        ? `
    if (f7.z > 0.0 && pinWeight == 0.0) {
      vec4 skinCfg = texelFetch(uSkinTex, ivec2(coord.x * 5 + 4, coord.y), 0);
      float maxDist = skinCfg.x;
      float bsDist = skinCfg.y;
      float bsRad = skinCfg.z;
      if (maxDist < 1e19 || bsRad > 0.0) {
        vec3 targetPos;
        vec3 targetNorm;
        evalSkinTarget(coord, int(f7.y + 0.5), t1, uSkinTex, uDynTex, bsRad, targetPos, targetNorm);
        if (maxDist < 1e19) {
          vec3 md = p - targetPos;
          float md2 = dot(md, md);
          if (md2 > maxDist * maxDist) {
            p = targetPos + md * (maxDist * inversesqrt(md2));
          }
        }
        if (bsRad > 0.0) {
          vec3 bsCenter = targetPos - targetNorm * (bsDist + bsRad);
          vec3 bd = p - bsCenter;
          float bd2 = dot(bd, bd);
          if (bd2 < bsRad * bsRad) {
            vec3 bdir = bd2 > 0.0 ? bd * inversesqrt(bd2) : targetNorm;
            p = bsCenter + bdir * bsRad;
          }
        }
      }
    }`
        : ""
    }

    int colStart = int(f6.x + 0.5);
    int colCount = int(f6.y + 0.5);
    if (colCount > 0) {
      vec3 prevPosSub = texelFetch(uPrevSub, coord, 0).xyz;
      for (int ci = 0; ci < colCount; ci++) {
        collideOne(p, prevPosSub, margin, t0, t1, uDynTex, colStart + ci);
      }
    }
  }

  ${
    fusedMrt
      ? `
  if (uSubIndex == tileSteps - 1) {
    outPos = texelFetch(uPrevSub, coord, 0);
    outNextPred = vec4(p, w);
  } else {
    vec3 prevPos = texelFetch(uPrevSub, coord, 0).xyz;
    outPos = vec4(p, w);
    outNextPred = vec4(p + (p - prevPos) * f0.w + f0.xyz, w);
  }`
      : `outPos = vec4(p, w);`
  }
}`;
}

export function buildGridBakeVS(hasTangents: boolean): string {
  return `#version 300 es
precision highp float;
precision highp int;
${hasTangents ? "layout(location = 0) in vec4 a_RestTan;" : ""}
uniform highp sampler2D uPos;
uniform ivec2 uClothDim;
uniform ivec2 uTileOffset;
uniform float uWinding;
${hasTangents ? "uniform vec2 uUvOrigin;\nuniform vec2 uUvStep;" : ""}
out vec3 v_OutPos;
out vec3 v_OutNorm;
${hasTangents ? "out vec4 v_OutTan;" : ""}

vec3 fetchP(int vx, int vy) {
  return texelFetch(uPos, uTileOffset + ivec2(vx, vy), 0).xyz;
}

void addTri(
  vec3 a, vec3 b, vec3 d,
  vec2 ua, vec2 ub, vec2 ud,
  inout vec3 accN, inout vec3 accT, inout vec3 accB
) {
  vec3 e1 = b - a;
  vec3 e2 = d - a;
  accN += cross(e1, e2) * uWinding;
  ${
    hasTangents
      ? `
  vec2 du1 = ub - ua;
  vec2 du2 = ud - ua;
  float det = du1.x * du2.y - du2.x * du1.y;
  if (abs(det) > 1e-12) {
    float inv = 1.0 / det;
    accT += (e1 * du2.y - e2 * du1.y) * inv;
    accB += (e2 * du1.x - e1 * du2.x) * inv;
  }`
      : ""
  }
}

void main() {
  int vid = gl_VertexID;
  int W = uClothDim.x;
  int H = uClothDim.y;
  int vx = vid % W;
  int vy = vid / W;
  vec3 p = fetchP(vx, vy);
  v_OutPos = p;
  vec3 accN = vec3(0.0);
  vec3 accT = vec3(0.0);
  vec3 accB = vec3(0.0);
  ${
    hasTangents
      ? `
  vec2 uv = uUvOrigin + vec2(float(vx) * uUvStep.x, float(vy) * uUvStep.y);
  vec2 dU = vec2(uUvStep.x, 0.0);
  vec2 dV = vec2(0.0, uUvStep.y);`
      : `
  vec2 uv = vec2(0.0);
  vec2 dU = vec2(0.0);
  vec2 dV = vec2(0.0);`
  }

  bool hasL = vx > 0, hasR = vx + 1 < W, hasU = vy > 0, hasD = vy + 1 < H;
  vec3 pL = hasL ? fetchP(vx - 1, vy) : p;
  vec3 pR = hasR ? fetchP(vx + 1, vy) : p;
  vec3 pU = hasU ? fetchP(vx, vy - 1) : p;
  vec3 pD = hasD ? fetchP(vx, vy + 1) : p;
  vec3 pUR = (hasR && hasU) ? fetchP(vx + 1, vy - 1) : p;
  vec3 pDL = (hasL && hasD) ? fetchP(vx - 1, vy + 1) : p;

  if (hasR && hasD) addTri(p, pD, pR, uv, uv + dV, uv + dU, accN, accT, accB);
  if (hasL && hasU) addTri(p, pU, pL, uv, uv - dV, uv - dU, accN, accT, accB);
  if (hasL && hasD) {
    addTri(p, pL, pDL, uv, uv - dU, uv - dU + dV, accN, accT, accB);
    addTri(p, pDL, pD, uv, uv - dU + dV, uv + dV, accN, accT, accB);
  }
  if (hasR && hasU) {
    addTri(p, pUR, pU, uv, uv + dU - dV, uv - dV, accN, accT, accB);
    addTri(p, pR, pUR, uv, uv + dU, uv + dU - dV, accN, accT, accB);
  }

  float nl2 = dot(accN, accN);
  vec3 n = nl2 > 0.0 ? accN * inversesqrt(nl2) : vec3(0.0, 1.0, 0.0);
  v_OutNorm = n;
  ${
    hasTangents
      ? `
  vec3 tOrtho = accT - n * dot(n, accT);
  if (dot(tOrtho, tOrtho) > 1e-20) {
    vec3 t = normalize(tOrtho);
    float handed = dot(cross(n, t), accB) < 0.0 ? -1.0 : 1.0;
    v_OutTan = vec4(t, handed);
  } else {
    vec3 rt = a_RestTan.xyz - n * dot(n, a_RestTan.xyz);
    vec3 fallbackAxis = abs(n.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 fallback = normalize(cross(n, fallbackAxis));
    float rtl2 = dot(rt, rt);
    v_OutTan = vec4(rtl2 > 0.0 ? rt * inversesqrt(rtl2) : fallback, a_RestTan.w * uWinding);
  }`
      : ""
  }
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}`;
}

export function buildMeshBakeVS(hasTangents: boolean): string {
  return `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec4 a_MeshMeta;
${hasTangents ? "layout(location = 1) in vec4 a_RestTan;" : ""}
uniform highp sampler2D uPos;
uniform highp usampler2D uTriAdj;
${hasTangents ? "uniform highp sampler2D uTriGrad;" : ""}
uniform ivec2 uTileOffset;
uniform int uTileW;
uniform float uWinding;
out vec3 v_OutPos;
out vec3 v_OutNorm;
${hasTangents ? "out vec4 v_OutTan;" : ""}

vec3 fetchParticle(uint pid) {
  int i = int(pid);
  int vy = i / uTileW;
  return texelFetch(uPos, uTileOffset + ivec2(i - vy * uTileW, vy), 0).xyz;
}

void main() {
  vec3 p = fetchParticle(a_MeshMeta.x);
  v_OutPos = p;

  int grpStart = int(a_MeshMeta.y);
  int grpCount = int(a_MeshMeta.z & 0xffffu);
  vec3 accN = vec3(0.0);
  for (int i = 0; i < grpCount; i++) {
    int idx = grpStart + i;
    uvec4 tri = texelFetch(uTriAdj, ivec2(idx & 1023, idx >> 10), 0);
    vec3 pa = fetchParticle(tri.x);
    vec3 pb = fetchParticle(tri.y);
    vec3 pc = fetchParticle(tri.z);
    accN += cross(pb - pa, pc - pa) * uWinding;
  }
  float nl2 = dot(accN, accN);
  vec3 n = nl2 > 0.0 ? accN * inversesqrt(nl2) : vec3(0.0, 1.0, 0.0);
  v_OutNorm = n;

  ${
    hasTangents
      ? `
  int tanStart = int(a_MeshMeta.w);
  int tanCount = int(a_MeshMeta.z >> 16u);
  vec3 accT = vec3(0.0);
  vec3 accB = vec3(0.0);
  for (int i = 0; i < tanCount; i++) {
    int idx = tanStart + i;
    uvec4 tri = texelFetch(uTriAdj, ivec2(idx & 1023, idx >> 10), 0);
    vec4 grad = texelFetch(uTriGrad, ivec2(int(tri.w) & 1023, int(tri.w) >> 10), 0);
    if (grad.x != 0.0 || grad.y != 0.0 || grad.z != 0.0 || grad.w != 0.0) {
      vec3 pa = fetchParticle(tri.x);
      vec3 pb = fetchParticle(tri.y);
      vec3 pc = fetchParticle(tri.z);
      vec3 e1 = pb - pa;
      vec3 e2 = pc - pa;
      accT += e1 * grad.x + e2 * grad.y;
      accB += e1 * grad.z + e2 * grad.w;
    }
  }
  vec3 tOrtho = accT - n * dot(n, accT);
  if (dot(tOrtho, tOrtho) > 1e-20) {
    vec3 t = normalize(tOrtho);
    float handed = dot(cross(n, t), accB) < 0.0 ? -1.0 : 1.0;
    v_OutTan = vec4(t, handed);
  } else {
    vec3 rt = a_RestTan.xyz - n * dot(n, a_RestTan.xyz);
    vec3 fallbackAxis = abs(n.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 fallback = normalize(cross(n, fallbackAxis));
    float rtl2 = dot(rt, rt);
    v_OutTan = vec4(rtl2 > 0.0 ? rt * inversesqrt(rtl2) : fallback, a_RestTan.w * uWinding);
  }`
      : ""
  }
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}`;
}
