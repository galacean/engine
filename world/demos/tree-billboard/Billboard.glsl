#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "TreeLab/ImpostorData.glsl"
#ifndef BILLBOARD_SHADOW
  #define TERRAIN_PROJECT_FORWARD_PASS
  #undef SCENE_PROBE_VOLUME_PER_VERTEX
  #include "ShaderLibrary/Shadow/Shadow.glsl"
#endif

struct Attributes {
  vec3 POSITION;
  vec2 TEXCOORD_0;
  #ifdef BILLBOARD_FOREST
    vec4 ASSEMBLY_POSITION;
    vec4 ASSEMBLY_ROTATION;
    vec4 ASSEMBLY_SCALE;
    vec4 ASSEMBLY_COLOR;
    vec4 ASSEMBLY_TREE_VARIATION;
  #endif
};
struct Varyings {
  vec2 uv;
  vec2 tile;
  vec3 positionWS;
  vec4 positionCS;
  float sourceY;
  #ifdef BILLBOARD_FOREST
    vec2 yaw;
    vec3 scale;
    vec3 bark;
    vec3 foliage;
  #endif
  #if defined(NEED_CALCULATE_SHADOWS) && SCENE_SHADOW_CASCADED_COUNT == 1
    vec3 shadowCoord;
  #endif
};
sampler2D material_ColorAtlas;
sampler2D material_LeafAtlas;
sampler2D material_NormalDataAtlas;
vec4 material_Atlas; // Columns, rows, tile pixels, capture side length.
vec3 material_Center;
vec3 material_Sun;
float material_CaptureCenterY;
float material_Display;

#ifdef BILLBOARD_SHADOW
  #define TERRAIN_PROJECT_SHADOW_CASTER_PASS
  #include "shared/Shadow.glsl"
#else
  #include "TreeLab/Lighting.glsl"
#endif

vec3 billboardWorldNormal(vec3 normal, Varyings v) {
  #ifdef BILLBOARD_FOREST
    // The tree's rotation and scale are independent of the camera-facing card.
    normal /= v.scale;
    normal = vec3(v.yaw.y * normal.x + v.yaw.x * normal.z, normal.y,
      -v.yaw.x * normal.x + v.yaw.y * normal.z);
  #endif
  return normalize(normal);
}

Varyings vert(Attributes a) {
  Varyings v;
  vec3 center = material_Center;
  vec3 scale = vec3(1.0);
  vec2 yaw = vec2(0.0, 1.0);
  #ifdef BILLBOARD_FOREST
    center = a.ASSEMBLY_POSITION.xyz;
    scale = a.ASSEMBLY_SCALE.xyz;
    yaw = vec2(2.0 * a.ASSEMBLY_ROTATION.y * a.ASSEMBLY_ROTATION.w,
      1.0 - 2.0 * a.ASSEMBLY_ROTATION.y * a.ASSEMBLY_ROTATION.y);
    v.yaw = yaw;
    v.scale = scale;
    v.bark = a.ASSEMBLY_TREE_VARIATION.xyz;
    v.foliage = a.ASSEMBLY_COLOR.rgb;
  #endif
  vec3 offset = a.POSITION * scale;
  float frame;
  #ifdef BILLBOARD_SHADOW
    vec2 facing = material_Sun.xz;
  #else
    vec2 facing = camera_Position.xz - center.xz;
  #endif
  facing = dot(facing, facing) > 0.000001 ? normalize(facing) : vec2(0.0, 1.0);
  offset.xz = vec2(facing.y, -facing.x) * offset.x;
  vec2 localFacing = vec2(yaw.y * facing.x - yaw.x * facing.y, yaw.x * facing.x + yaw.y * facing.y);
  frame = mod(floor(atan(localFacing.x, localFacing.y) * 1.273239545 + 0.5), 8.0);
  v.tile = vec2(mod(frame, 4.0), floor(frame / 4.0));
  v.uv = a.TEXCOORD_0;
  v.sourceY = a.POSITION.y + material_CaptureCenterY;
  v.positionWS = center + offset;
  #ifdef BILLBOARD_SHADOW
    v.positionWS += material_Sun * scene_ShadowBias.x;
  #endif
  v.positionCS = camera_VPMat * vec4(v.positionWS, 1.0);
  gl_Position = v.positionCS;
  #if defined(NEED_CALCULATE_SHADOWS) && SCENE_SHADOW_CASCADED_COUNT == 1
    v.shadowCoord = getShadowCoord(v.positionWS);
  #endif
  return v;
}

void frag(Varyings v) {
  // Keep mip filtering inside this view rather than bleeding adjacent captures.
  float footprint = max(length(dFdx(v.uv)), length(dFdy(v.uv))) * material_Atlas.z;
  float lod = clamp(log2(max(footprint, 1.0)), 0.0, log2(material_Atlas.z) - 3.0);
  float border = exp2(lod) * 0.5 / material_Atlas.z;
  vec2 uv = (v.tile + clamp(v.uv, vec2(border), vec2(1.0 - border))) / material_Atlas.xy;
  vec4 color = textureLod(material_ColorAtlas, uv, lod);
  if (color.a < 0.4) discard;
  #ifndef BILLBOARD_SHADOW
    vec4 data = textureLod(material_NormalDataAtlas, uv, lod);
    vec2 weights = impostorSurfaceWeights(data, textureLod(material_LeafAtlas, uv, lod).r, color.a);
    data /= color.a;
    vec3 normal = billboardWorldNormal(impostorDecodeNormal(data.rg), v);
    float visibility = weights.x;
    float leaf = weights.y;
    vec3 albedo = color.rgb / color.a;
    #ifdef BILLBOARD_FOREST
      albedo *= mix(v.bark, v.foliage, leaf);
    #endif
    vec3 rgb = lightImpostor(v, albedo, normal, visibility, leaf, v.sourceY);
    if (material_Display > 1.5) rgb = vec3(data.a);
    else if (material_Display > 0.5) rgb = normal * 0.5 + 0.5;
    gl_FragColor = vec4(rgb, 1.0);
  #endif
}
