Shader "2D/TextSDF" {
  SubShader "Default" {
    Pass "Default" {
      Tags { pipelineStage = "Forward" }

      // Straight alpha blending, same as 2D/Text, so SDF glyphs mix with the existing 2D layer.
      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      DepthState = {
        WriteEnabled = false;
      }
      RasterState = {
        CullMode = CullMode.Off;
      }
      RenderQueueType = Transparent;

      VertexShader = TextSDFVertex;
      FragmentShader = TextSDFFragment;

      struct a2v {
        vec3 POSITION;
        vec2 TEXCOORD_0;
        vec4 COLOR_0;
      };

      struct v2f {
        vec2 v_uv;
        vec4 v_color;
      };

      mat4 renderer_MVPMat;
      sampler2D renderElement_TextTexture;
      /** Outline color of the SDF text, alpha scales the outline. */
      vec4 renderElement_TextOutlineColor;
      /** Outline width in glyph pixels; converted to distance units by 1 / (2 * spread). */
      float renderElement_TextOutlineWidth;
      /** Half width of the distance gradient around the glyph edge, in glyph pixels. */
      float renderElement_TextSpread;

      v2f TextSDFVertex(a2v attr) {
        v2f v;
        gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0);
        v.v_uv = attr.TEXCOORD_0;
        v.v_color = attr.COLOR_0;
        return v;
      }

      void TextSDFFragment(v2f v) {
        // The atlas stores an encoded signed distance: 0.5 is the glyph edge, 1 is well inside,
        // 0 is well outside. It is written into red on WebGL2 (R8) and alpha on WebGL1 (Alpha8).
        #ifdef GRAPHICS_API_WEBGL2
          float distance = texture2D(renderElement_TextTexture, v.v_uv).r;
        #else
          float distance = texture2D(renderElement_TextTexture, v.v_uv).a;
        #endif

        // Screen-space derivative of the distance field gives the per-pixel gradient, which is what
        // keeps the edge one pixel smooth at any scale instead of a hard or blocky cut.
        #ifdef HAS_DERIVATIVES
          float gradient = max(length(vec2(dFdx(distance), dFdy(distance))), 0.0001);
        #else
          float gradient = 0.02;
        #endif

        float edge = 0.5;
        float fill = smoothstep(edge - gradient, edge + gradient, distance);

        // Outline: widen the same field by its width in distance units, no extra texture needed.
        float outlineOffset = renderElement_TextOutlineWidth / max(2.0 * renderElement_TextSpread, 0.0001);
        float outlineEdge = edge - outlineOffset;
        float outline = smoothstep(outlineEdge - gradient, outlineEdge + gradient, distance);

        vec3 color = mix(renderElement_TextOutlineColor.rgb, v.v_color.rgb, fill);
        float alpha = max(v.v_color.a * fill, renderElement_TextOutlineColor.a * outline);
        gl_FragColor = vec4(color, alpha);
      }
    }
  }
}
