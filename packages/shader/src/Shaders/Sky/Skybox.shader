Shader "Sky/Skybox" {
  Editor {
    Properties {
      Header("Base") {
        /** RGB tint multiplied with the cubemap. */
        material_TintColor("TintColor", Color) = (1, 1, 1, 1);
        /** Linear brightness multiplier for the cubemap. */
        material_Exposure("Exposure", Range(0, 8, 0.1)) = 1;
        /** Rotation of the skybox around the Y axis, in degrees. */
        material_Rotation("Rotation", Range(0, 360, 1)) = 0;
        /** Cubemap sampled as the skybox background. */
        material_CubeTexture("CubeTexture", TextureCube);
      }
    }
  }

  SubShader "Default" {
    Pass "Forward Pass" {
      Tags { pipelineStage = "Forward" }

      DepthState = {
        CompareFunction = CompareFunction.LessEqual;
      }
      RasterState = {
        CullMode = CullMode.Off;
      }

      VertexShader = SkyboxVertex;
      FragmentShader = SkyboxFragment;

      #include "ShaderLibrary/Common/SkyFog.glsl"

      struct Attributes {
        vec3 POSITION;
      };

      struct Varyings {
        vec3 v_cubeUV;
        #if CAMERA_FOG_MODE != 0
          vec3 v_worldDir;
        #endif
      };

      mat4 camera_VPMat;
      #if CAMERA_FOG_MODE != 0
        vec3 camera_Position;
      #endif
      float material_Rotation;
      samplerCube material_CubeTexture;
      float material_Exposure;
      vec4 material_TintColor;

      vec4 rotateY(vec4 v, float angle) {
        const float deg2rad = 3.1415926 / 180.0;
        float radian = angle * deg2rad;
        float sina = sin(radian);
        float cosa = cos(radian);
        mat2 m = mat2(cosa, -sina, sina, cosa);
        return vec4(m * v.xz, v.yw).xzyw;
      }

      Varyings SkyboxVertex(Attributes attributes) {
        Varyings varyings;
        varyings.v_cubeUV = attributes.POSITION;
        vec4 rotatedPos = rotateY(vec4(attributes.POSITION, 1.0), material_Rotation);
        gl_Position = camera_VPMat * rotatedPos;
        #if CAMERA_FOG_MODE != 0
          varyings.v_worldDir = rotatedPos.xyz;
        #endif
        return varyings;
      }

      void SkyboxFragment(Varyings varyings) {
        vec4 textureColor = textureCube(material_CubeTexture, varyings.v_cubeUV);
        textureColor.rgb *= material_Exposure * material_TintColor.rgb;
        #if CAMERA_FOG_MODE != 0
          textureColor = applySkyFog(textureColor, normalize(varyings.v_worldDir), camera_Position.y);
        #endif
        gl_FragColor = textureColor;
      }
    }
  }
}
