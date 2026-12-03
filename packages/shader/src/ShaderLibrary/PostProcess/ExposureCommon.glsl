#ifndef EXPOSURE_COMMON
#define EXPOSURE_COMMON

#ifdef ENABLE_EFFECT_EXPOSURE
  #ifdef EXPOSURE_AUTO
    mediump sampler2D material_ExposureTexture;
  #else
    float material_Exposure;
  #endif

  float getExposure() {
    #ifdef EXPOSURE_AUTO
      return texture2D(material_ExposureTexture, vec2(0.5)).r;
    #else
      return material_Exposure;
    #endif
  }
#endif

#endif
