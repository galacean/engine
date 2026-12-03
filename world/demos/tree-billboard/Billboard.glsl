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
  vec3 capturePlaneWS;
  vec3 captureDepthWS;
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
#ifndef BILLBOARD_FOREST
  vec3 material_FoliageColor;
  vec3 material_BarkColor;
#endif

#ifdef BILLBOARD_SHADOW
  #define TERRAIN_PROJECT_SHADOW_CASTER_PASS
  #include "shared/Shadow.glsl"
#else
  #include "TreeLab/Lighting.glsl"
#endif

vec3 billboardWorldNormal(vec3 normal, Varyings v) {
  #ifdef BILLBOARD_FOREST
    // Captured normals follow the tree rotation and scale.
    normal /= v.scale;
    normal = vec3(v.yaw.y * normal.x + v.yaw.x * normal.z, normal.y,
      -v.yaw.x * normal.x + v.yaw.y * normal.z);
  #endif
  return normalize(normal);
}

vec3 billboardSurfaceNormal(vec4 data, Varyings v) {
  #ifdef TREE_CAPTURE_NO_NORMALS
    return normalize(-camera_Forward);
  #else
    return billboardWorldNormal(impostorDecodeNormal(data.rg), v);
  #endif
}

vec4 billboardSurfaceData(vec2 uv, float lod, float coverage) {
  #if defined(TREE_CAPTURE_NO_NORMALS) && defined(TREE_CAPTURE_NO_DEPTH)
    // Baked canopy visibility shares this texture, so bypass it as well.
    return vec4(0.5, 0.5, 1.0, 0.5) * coverage;
  #else
    return textureLod(material_NormalDataAtlas, uv, lod);
  #endif
}

float billboardView(vec3 direction) {
  float angle = atan(direction.x, direction.z);
  float frame = mod(floor(angle * (4.0 / 3.141592653589793) + 0.5) + 8.0, 8.0);
  float heading = frame * (3.141592653589793 / 4.0);
  float sideScore = dot(direction.xz, vec2(sin(heading), cos(heading)));
  return direction.y > sideScore ? 8.0 : frame;
}

vec3 billboardRotate(vec3 value, vec2 yaw) {
  return vec3(yaw.y * value.x + yaw.x * value.z, value.y,
    -yaw.x * value.x + yaw.y * value.z);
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
  #ifdef BILLBOARD_SHADOW
    vec3 towardViewer = material_Sun;
    vec3 facing = normalize(material_Sun);
  #else
    vec3 towardViewer = camera_Position - center;
    // Follow the viewport plane, including pitch.
    vec3 facing = normalize(-camera_Forward);
  #endif
  vec3 localDirection = billboardRotate(towardViewer, vec2(-yaw.x, yaw.y)) / scale;
  float frame = billboardView(localDirection);
  float heading = frame * (3.141592653589793 / 4.0);
  bool top = frame > 7.5;
  vec3 captureRight = top ? vec3(-1.0, 0.0, 0.0) : vec3(cos(heading), 0.0, -sin(heading));
  vec3 captureUp = top ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 captureOffset = billboardRotate((captureRight * a.POSITION.x + captureUp * a.POSITION.y) * scale, yaw);
  // Flatten this view into the viewport plane. Projecting the original axes keeps
  // the root aligned with the ground and preserves top-view yaw and foreshortening.
  vec3 offset = captureOffset - facing * dot(captureOffset, facing);
  v.tile = vec2(mod(frame, material_Atlas.x), floor(frame / material_Atlas.x));
  v.uv = a.TEXCOORD_0;
  v.sourceY = (top ? 0.0 : a.POSITION.y) + material_CaptureCenterY;
  vec3 captureNormal = cross(captureRight, captureUp);
  v.capturePlaneWS = center + captureOffset;
  v.captureDepthWS = billboardRotate(captureNormal * scale, yaw);
  v.positionWS = center + offset;
  v.positionCS = camera_VPMat * vec4(v.positionWS, 1.0);
  gl_Position = v.positionCS;
  #if defined(NEED_CALCULATE_SHADOWS) && SCENE_SHADOW_CASCADED_COUNT == 1
    v.shadowCoord = getShadowCoord(v.positionWS);
  #endif
  return v;
}

vec3 billboardSurfacePosition(Varyings v, float depth) {
  #ifdef TREE_CAPTURE_NO_DEPTH
    return v.positionWS;
  #else
    return v.capturePlaneWS + v.captureDepthWS * ((depth - 0.5) * material_Atlas.w);
  #endif
}

void frag(Varyings v) {
  // Keep mip filtering inside this view rather than bleeding adjacent captures.
  float footprint = max(length(dFdx(v.uv)), length(dFdy(v.uv))) * material_Atlas.z;
  float lod = clamp(log2(max(footprint, 1.0)), 0.0, log2(material_Atlas.z) - 3.0);
  float border = exp2(lod) * 0.5 / material_Atlas.z;
  vec2 uv = (v.tile + clamp(v.uv, vec2(border), vec2(1.0 - border))) / material_Atlas.xy;
  vec4 color = textureLod(material_ColorAtlas, uv, lod);
  if (color.a < 0.4) discard;
  vec4 packed = billboardSurfaceData(uv, lod, color.a);
  vec4 data = packed / color.a;
  float depth = 0.5;
  #ifndef TREE_CAPTURE_NO_DEPTH
    depth = data.a;
  #endif
  // Use the captured surface for lighting and shadows, not the rotating quad's plane.
  v.positionWS = billboardSurfacePosition(v, depth);
  #ifdef BILLBOARD_SHADOW
    v.positionWS += material_Sun * scene_ShadowBias.x;
  #endif
  v.positionCS = camera_VPMat * vec4(v.positionWS, 1.0);
  gl_FragDepthEXT = clamp(v.positionCS.z / v.positionCS.w * 0.5 + 0.5, 0.0, 1.0);
  #ifndef BILLBOARD_SHADOW
    #if defined(NEED_CALCULATE_SHADOWS) && SCENE_SHADOW_CASCADED_COUNT == 1
      v.shadowCoord = getShadowCoord(v.positionWS);
    #endif
    vec2 weights = impostorSurfaceWeights(packed, textureLod(material_LeafAtlas, uv, lod).r, color.a);
    vec3 normal = billboardSurfaceNormal(data, v);
    float visibility = weights.x;
    float leaf = weights.y;
    vec3 albedo = color.rgb / color.a;
    #ifdef BILLBOARD_FOREST
      albedo *= mix(v.bark, v.foliage, leaf);
    #else
      albedo *= mix(material_BarkColor, material_FoliageColor, leaf);
    #endif
    float sourceY = v.sourceY;
    if (v.tile.y * material_Atlas.x + v.tile.x > 7.5) sourceY += (depth - 0.5) * material_Atlas.w;
    vec3 rgb = lightImpostor(v, albedo, normal, visibility, leaf, sourceY);
    if (material_Display > 1.5) rgb = vec3(depth);
    else if (material_Display > 0.5) rgb = normal * 0.5 + 0.5;
    gl_FragColor = vec4(rgb, 1.0);
  #endif
}
