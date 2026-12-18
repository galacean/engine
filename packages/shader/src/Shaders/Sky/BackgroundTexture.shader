Shader "Sky/BackgroundTexture" {
  SubShader "Default" {
    Pass "Forward Pass" {
      Tags { pipelineStage = "Forward" }

      DepthState = {
        CompareFunction = CompareFunction.LessEqual;
      }

      VertexShader = BackgroundTextureVertex;
      FragmentShader = BackgroundTextureFragment;

      #include "ShaderLibrary/Common/Common.glsl"

      struct Attributes {
        vec3 POSITION;
        vec2 TEXCOORD_0;
      };

      struct Varyings {
        vec2 v_uv;
      };

      sampler2D material_BaseTexture;

      Varyings BackgroundTextureVertex(Attributes attributes) {
        Varyings varyings;
        gl_Position = vec4(attributes.POSITION, 1.0);
        gl_Position.y *= camera_ProjectionParams.x;
        varyings.v_uv = attributes.TEXCOORD_0;
        return varyings;
      }

      void BackgroundTextureFragment(Varyings varyings) {
        gl_FragColor = texture2D(material_BaseTexture, varyings.v_uv);
      }
    }

    Pass "SolidColorFog" {
      DepthState = {
        Enabled = true;
        WriteEnabled = false;
        CompareFunction = CompareFunction.LessEqual;
      }
      RasterState = {
        CullMode = CullMode.Off;
      }

      VertexShader = SolidColorFogVertex;
      FragmentShader = SolidColorFogFragment;

      #include "ShaderLibrary/Common/SkyFog.glsl"

      struct Attributes {
        vec4 POSITION_UV;
      };

      struct Varyings {
        vec3 v_worldDir;
        #ifdef CAMERA_ORTHOGRAPHIC
          float v_originY;
        #endif
      };

      mat4 camera_ProjMat;
      mat4 camera_ViewInvMat;
      vec3 camera_Position;
      #ifdef CAMERA_ORTHOGRAPHIC
        vec3 camera_Forward;
      #endif
      vec4 material_BaseColor;

      Varyings SolidColorFogVertex(Attributes attributes) {
        Varyings varyings;
        vec2 ndc = attributes.POSITION_UV.xy;
        gl_Position = vec4(ndc, 1.0, 1.0);

        #ifdef CAMERA_ORTHOGRAPHIC
          vec2 viewXY = vec2(
            (ndc.x - camera_ProjMat[3][0]) / camera_ProjMat[0][0],
            (ndc.y - camera_ProjMat[3][1]) / camera_ProjMat[1][1]
          );
          varyings.v_worldDir = camera_Forward;
          varyings.v_originY = (camera_ViewInvMat * vec4(viewXY, 0.0, 1.0)).y;
        #else
          vec3 viewDir = vec3(
            (ndc.x + camera_ProjMat[2][0]) / camera_ProjMat[0][0],
            (ndc.y + camera_ProjMat[2][1]) / camera_ProjMat[1][1],
            -1.0
          );
          varyings.v_worldDir = mat3(camera_ViewInvMat) * viewDir;
        #endif
        return varyings;
      }

      void SolidColorFogFragment(Varyings varyings) {
        vec4 color = vec4(material_BaseColor.rgb, 1.0);
        #if CAMERA_FOG_MODE != 0
          #ifdef CAMERA_ORTHOGRAPHIC
            float originY = varyings.v_originY;
          #else
            float originY = camera_Position.y;
          #endif
          color = applySkyFog(color, normalize(varyings.v_worldDir), originY);
        #endif
        gl_FragColor = vec4(color.rgb * material_BaseColor.a, material_BaseColor.a);
      }
    }
  }
}
