#ifndef WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#define WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
#include "ShaderLibrary/Common/Fog.glsl"
#endif

vec4 waterOceanApplySceneFog(vec4 color, vec3 positionVS) {
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
  return fog(color, positionVS);
#else
  return color;
#endif
}
#endif
