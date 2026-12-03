#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "TreeLab/ImpostorData.glsl"
#ifndef OCTAHEDRAL_SHADOW
  #define TERRAIN_PROJECT_FORWARD_PASS
  // Probe lighting must use the reconstructed surface, not the card corners.
  #undef SCENE_PROBE_VOLUME_PER_VERTEX
  #include "ShaderLibrary/Shadow/Shadow.glsl"
#endif

struct Attributes {
  vec3 POSITION;
  #ifdef OCTAHEDRAL_FOREST
    vec4 ASSEMBLY_POSITION;
    vec4 ASSEMBLY_ROTATION;
    vec4 ASSEMBLY_SCALE;
    vec4 ASSEMBLY_COLOR;
    vec4 ASSEMBLY_TREE_VARIATION;
  #endif
};
struct Varyings {
  vec3 positionWS;
  vec4 positionCS;
  #if defined(NEED_CALCULATE_SHADOWS) && SCENE_SHADOW_CASCADED_COUNT == 1
    vec3 shadowCoord;
  #endif
  #ifdef OCTAHEDRAL_FOREST
    vec3 center;
    vec3 scale;
    vec2 yaw;
    vec3 facing;
    vec3 view0;
    vec3 view1;
    vec3 view2;
    vec3 bark;
    vec3 foliage;
  #endif
};
struct Capture { vec4 color; vec3 normal; float visibility; float leaf; float rayDistance; };

sampler2D material_ColorAtlas;
sampler2D material_LeafAtlas;
sampler2D material_NormalDepthAtlas;
vec4 material_Atlas; // Logical grid width (half captured), tile pixels, capture size, depth correction.
float material_Display;
float material_CaptureCenterY;
vec3 material_Sun;
#ifndef OCTAHEDRAL_FOREST
  vec3 material_FoliageColor;
  vec3 material_BarkColor;
#endif

#ifdef OCTAHEDRAL_SHADOW
  #define TERRAIN_PROJECT_SHADOW_CASTER_PASS
  #include "shared/Shadow.glsl"
#else
  #include "TreeLab/Lighting.glsl"
#endif

#ifdef OCTAHEDRAL_FOREST
  #define CENTER v.center
  #define FACING v.facing
  #define VIEW0 v.view0
  #define VIEW1 v.view1
  #define VIEW2 v.view2

  vec3 toCapture(vec3 value, Varyings v) {
    return vec3(v.yaw.y * value.x - v.yaw.x * value.z, value.y,
      v.yaw.x * value.x + v.yaw.y * value.z) / v.scale;
  }
  vec3 toWorld(vec3 value, Varyings v) {
    value *= v.scale;
    return vec3(v.yaw.y * value.x + v.yaw.x * value.z, value.y,
      -v.yaw.x * value.x + v.yaw.y * value.z);
  }

  bool isCaptureView(vec2 grid) {
    return all(greaterThanEqual(grid, vec2(0.0))) && all(lessThan(grid, vec2(material_Atlas.x)));
  }

  // Same half-density hemisphere lattice as neighboringViews(). Select
  // per instance, so translated, rotated and scaled trees share one species bake.
  void neighboringViews(vec3 direction, out vec3 a, out vec3 b, out vec3 c) {
    float length = abs(direction.x) + max(direction.y, 0.0) + abs(direction.z);
    vec2 encoded = length > 0.0 ? vec2(direction.x - direction.z, direction.x + direction.z) / length : vec2(0.0);
    vec2 grid = (encoded * 0.5 + 0.5) * (material_Atlas.x - 1.0);
    float limit = floor((material_Atlas.x - 1.0) * 0.5);
    vec2 rotated = vec2((grid.x + grid.y) * 0.5, clamp((grid.y - grid.x) * 0.5, -limit, limit));
    float cellY = clamp(floor(rotated.y), -limit, limit - 1.0);
    float edge = max(cellY, -cellY - 1.0);
    float cellX = clamp(floor(rotated.x), edge, material_Atlas.x - 2.0 - edge);
    vec2 cell = vec2(cellX, cellY);
    vec2 f = rotated - cell;
    vec2 p = vec2(cell.x - cell.y, cell.x + cell.y);
    vec2 q = p + vec2(1.0, 1.0);
    vec2 r = p + vec2(-1.0, 1.0);
    vec2 s = p + vec2(0.0, 2.0);
    bool lower = !isCaptureView(s);
    bool upper = !isCaptureView(p);
    bool left = !isCaptureView(q);
    bool right = !isCaptureView(r);
    if (!lower && !upper && !left && !right) {
      if ((cell.x < (material_Atlas.x - 1.0) * 0.5) == (cell.y < 0.0)) {
        lower = f.x + f.y <= 1.0;
        upper = !lower;
      } else {
        right = f.x >= f.y;
        left = !right;
      }
    }
    if (upper) {
      a = vec3(q, 1.0 - f.y);
      b = vec3(r, 1.0 - f.x);
      c = vec3(s, f.x + f.y - 1.0);
    } else if (lower) {
      a = vec3(p, 1.0 - f.x - f.y);
      b = vec3(q, f.x);
      c = vec3(r, f.y);
    } else if (left) {
      a = vec3(p, 1.0 - f.y);
      b = vec3(r, f.y - f.x);
      c = vec3(s, f.x);
    } else {
      a = vec3(p, 1.0 - f.x);
      b = vec3(q, f.x - f.y);
      c = vec3(s, f.y);
    }
  }
#else
  vec3 material_Center;
  #define CENTER material_Center
  #ifdef OCTAHEDRAL_SHADOW
  vec3 material_ShadowView0;
  vec3 material_ShadowView1;
  vec3 material_ShadowView2;
  #define FACING material_Sun
  #define VIEW0 material_ShadowView0
  #define VIEW1 material_ShadowView1
  #define VIEW2 material_ShadowView2
  #else
  vec3 material_Facing;
  vec3 material_View0;
  vec3 material_View1;
  vec3 material_View2;
  #define FACING material_Facing
  #define VIEW0 material_View0
  #define VIEW1 material_View1
  #define VIEW2 material_View2
  #endif
#endif

vec3 octahedralDirection(vec2 grid) {
  vec2 q = grid * (2.0 / (material_Atlas.x - 1.0)) - 1.0;
  vec2 horizontal = vec2(q.x + q.y, q.y - q.x) * 0.5;
  vec3 n = vec3(horizontal.x, 1.0 - max(abs(q.x), abs(q.y)), horizontal.y);
  return normalize(n);
}

vec3 captureRight(vec3 n) {
  vec3 up = abs(n.y) > 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  return normalize(cross(up, n));
}

Varyings vert(Attributes a) {
  Varyings v;
  #ifdef OCTAHEDRAL_FOREST
    v.center = a.ASSEMBLY_POSITION.xyz;
    v.scale = a.ASSEMBLY_SCALE.xyz;
    v.yaw = vec2(2.0 * a.ASSEMBLY_ROTATION.y * a.ASSEMBLY_ROTATION.w,
      1.0 - 2.0 * a.ASSEMBLY_ROTATION.y * a.ASSEMBLY_ROTATION.y);
    v.bark = a.ASSEMBLY_TREE_VARIATION.xyz;
    v.foliage = a.ASSEMBLY_COLOR.rgb;
    #ifdef OCTAHEDRAL_SHADOW
      v.facing = normalize(toCapture(material_Sun, v));
    #else
      v.facing = normalize(toCapture(camera_Position - v.center, v));
    #endif
    neighboringViews(v.facing, v.view0, v.view1, v.view2);
  #endif
  vec3 right = captureRight(FACING);
  vec3 up = cross(FACING, right);
  vec3 offset = right * a.POSITION.x + up * a.POSITION.y;
  #ifdef OCTAHEDRAL_FOREST
    offset = toWorld(offset, v);
  #endif
  v.positionWS = CENTER + offset;
  v.positionCS = camera_VPMat * vec4(v.positionWS, 1.0);
  gl_Position = v.positionCS;
  #if defined(NEED_CALCULATE_SHADOWS) && SCENE_SHADOW_CASCADED_COUNT == 1
    v.shadowCoord = getShadowCoord(v.positionWS);
  #endif
  return v;
}

vec2 captureUV(vec3 point, vec3 right, vec3 up) {
  // Engine render targets flip the projection vertically.
  return vec2(dot(point, right), -dot(point, up)) / material_Atlas.z + 0.5;
}

vec2 atlasUV(vec2 uv, vec2 tile, float lod) {
  float border = exp2(lod) * 0.5 / material_Atlas.y;
  float index = floor((tile.y * material_Atlas.x + tile.x) * 0.5);
  vec2 packed = vec2(mod(index, material_Atlas.x), floor(index / material_Atlas.x));
  vec2 dimensions = vec2(material_Atlas.x, ceil(material_Atlas.x * 0.5));
  return (packed + clamp(uv, vec2(border), vec2(1.0 - border))) / dimensions;
}

Capture sampleCapture(vec3 frame, vec3 point, vec3 ray, vec3 referencePoint) {
  Capture result;
  result.color = vec4(0.0);
  result.normal = vec3(0.0);
  result.visibility = 0.0;
  result.leaf = 0.0;
  result.rayDistance = 0.0;
  // At zenith an unused horizon view can be parallel to the ray. Do not let
  // its zero contribution carry a divide-by-zero into the blended result.
  if (frame.z <= 0.0) return result;
  vec3 normal = octahedralDirection(frame.xy);
  vec3 right = captureRight(normal);
  vec3 up = cross(normal, right);
  float denominator = dot(ray, normal);
  float planeDistance = -dot(point, normal) / denominator;
  vec2 uv = captureUV(point + planeDistance * ray, right, up);
  float footprint = max(length(dFdx(uv)), length(dFdy(uv))) * material_Atlas.y;
  // Restrict filtering to a capture tile even when the tree becomes very small.
  float lod = clamp(log2(max(footprint, 1.0)), 0.0, log2(material_Atlas.y) - 3.0);
  float distance = planeDistance;
  #ifndef TREE_CAPTURE_NO_DEPTH
  if (material_Atlas.w > 0.5) {
    for (int step = 0; step < 2; step++) {
      vec2 atlas = atlasUV(uv, frame.xy, lod);
      float coverage = textureLod(material_ColorAtlas, atlas, lod).a;
      vec4 data = textureLod(material_NormalDepthAtlas, atlas, lod);
      // Empty texels have no surface depth. Keep the upright reference estimate
      // instead of jumping back to the tilted capture plane through the crown.
      float height = coverage > 0.01 ? (data.a / coverage - 0.5) * material_Atlas.z : dot(referencePoint, normal);
      distance = (height - dot(point, normal)) / denominator;
      uv = captureUV(point + distance * ray, right, up);
    }
  }
  #endif
  vec2 atlas = atlasUV(uv, frame.xy, lod);
  vec4 color = textureLod(material_ColorAtlas, atlas, lod);
  #if defined(TREE_CAPTURE_NO_NORMALS) && defined(TREE_CAPTURE_NO_DEPTH)
    // Baked canopy visibility shares this texture, so bypass it as well.
    vec4 data = vec4(0.5, 0.5, 1.0, 0.5) * color.a;
  #else
    vec4 data = textureLod(material_NormalDepthAtlas, atlas, lod);
  #endif
  // Color/coverage and depth must come from the same final lookup, including
  // when the preceding step crossed an alpha edge on a thin trunk or branch.
  #ifndef TREE_CAPTURE_NO_DEPTH
  if (material_Atlas.w > 0.5 && color.a > 0.01) {
    distance = ((data.a / color.a - 0.5) * material_Atlas.z - dot(point, normal)) / denominator;
  }
  #else
    // Sample the views on their planes, but render the flat card's own depth.
    distance = 0.0;
  #endif
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  float weight = frame.z * inside;
  result.color = color * weight;
  #ifndef TREE_CAPTURE_NO_NORMALS
    vec3 unpacked = data.rgb / max(color.a, 0.00001);
    result.normal = impostorDecodeNormal(unpacked.rg) * color.a * weight;
  #endif
  vec2 weights = impostorSurfaceWeights(data, textureLod(material_LeafAtlas, atlas, lod).r, color.a);
  result.visibility = weights.x * color.a * weight;
  result.leaf = weights.y * color.a * weight;
  result.rayDistance = distance * color.a * weight;
  return result;
}

vec3 octahedralSurfaceNormal(vec3 bakedNormal, Varyings v) {
  #ifdef TREE_CAPTURE_NO_NORMALS
    vec3 normal = normalize(FACING);
  #else
    vec3 normal = normalize(bakedNormal);
  #endif
  #ifdef OCTAHEDRAL_FOREST
    // Inverse-transpose for the tree's yaw and nonuniform scale.
    normal = normalize(toWorld(normal / (v.scale * v.scale), v));
  #endif
  return normal;
}

void frag(Varyings v) {
  vec3 point = v.positionWS - CENTER;
  #ifdef OCTAHEDRAL_FOREST
    point = toCapture(point, v);
  #endif
  #ifdef OCTAHEDRAL_SHADOW
    vec3 ray = -FACING;
  #else
    vec3 ray = normalize(v.positionWS - camera_Position);
    #ifdef OCTAHEDRAL_FOREST
      ray = normalize(toCapture(ray, v));
    #endif
  #endif
  // Give all three searches one fallback plane through the tree's vertical
  // axis. This anchors the root consistently when a lookup misses the trunk.
  // Blend to a horizontal plane near the poles to avoid a parallel ray.
  vec3 referenceNormal = FACING;
  referenceNormal.y *= smoothstep(0.85, 0.99, abs(FACING.y));
  vec3 referencePoint = point - ray * (dot(point, referenceNormal) / dot(ray, referenceNormal));
  Capture a = sampleCapture(VIEW0, point, ray, referencePoint);
  Capture b = sampleCapture(VIEW1, point, ray, referencePoint);
  Capture c = sampleCapture(VIEW2, point, ray, referencePoint);
  vec4 color = a.color + b.color + c.color;
  if (color.a < 0.4) discard;
  float distance = (a.rayDistance + b.rayDistance + c.rayDistance) / color.a;
  vec3 surfaceOffset = ray * distance;
  #ifdef OCTAHEDRAL_FOREST
    surfaceOffset = toWorld(surfaceOffset, v);
  #endif
  vec3 surfacePosition = v.positionWS + surfaceOffset;
  #ifdef OCTAHEDRAL_SHADOW
    surfacePosition += material_Sun * scene_ShadowBias.x;
  #endif
  vec4 clip = camera_VPMat * vec4(surfacePosition, 1.0);
  gl_FragDepthEXT = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
  #ifndef OCTAHEDRAL_SHADOW
    vec3 rgb = color.rgb / color.a;
    float leaf = (a.leaf + b.leaf + c.leaf) / color.a;
    float visibility = (a.visibility + b.visibility + c.visibility) / color.a;
    vec3 normal = octahedralSurfaceNormal(a.normal + b.normal + c.normal, v);
    #ifdef OCTAHEDRAL_FOREST
      rgb *= mix(v.bark, v.foliage, leaf);
    #else
      rgb *= mix(material_BarkColor, material_FoliageColor, leaf);
    #endif
    v.positionWS = surfacePosition;
    v.positionCS = clip;
    #if defined(NEED_CALCULATE_SHADOWS) && SCENE_SHADOW_CASCADED_COUNT == 1
      v.shadowCoord = getShadowCoord(surfacePosition);
    #endif
    rgb = lightImpostor(v, rgb, normal, visibility, leaf, point.y + ray.y * distance + material_CaptureCenterY);
    if (material_Display > 1.5) {
      float depth = dot(point + ray * distance, FACING) / material_Atlas.z + 0.5;
      rgb = vec3(depth);
    } else if (material_Display > 0.5) {
      rgb = normal * 0.5 + 0.5;
    }
    gl_FragColor = vec4(rgb, 1.0);
  #endif
}
