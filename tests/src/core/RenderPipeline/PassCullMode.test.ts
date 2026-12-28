import {
  Camera,
  DepthTextureMode,
  DirectLight,
  Material,
  MeshRenderer,
  ModelMesh,
  PrimitiveMesh,
  RenderFace,
  Shader,
  ShadowType,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { expect, it } from "vitest";

it("culls opposite windings by material face in the depth prepass and directional shadow map", async () => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
  const fallbackShader = Shader.create(`Shader "CullModeFallback" {
  SubShader "Default" {
    UsePass "Pipeline/ShadowCaster/Default/ShadowCaster"
    UsePass "Pipeline/DepthOnly/Default/DepthOnly"
  }
}`);
  // Red records camera depth coverage. Green records shadows half a unit behind the triangles.
  const probeShader = Shader.create(`Shader "CullModeReadback" {
  SubShader "Default" {
    Pass "Probe" {
      VertexShader = vert;
      FragmentShader = frag;
      Tags { pipelineStage = "Forward" }
      struct Attributes { vec3 POSITION; };
      mat4 renderer_MVPMat;
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      sampler2D camera_DepthTexture;
      mediump sampler2DShadow scene_ShadowMap;
      mat4 scene_ShadowMatrices[2];
      void frag() {
        vec2 uv = gl_FragCoord.xy / 64.0;
        float depth = texture2D(camera_DepthTexture, uv).r;
        vec3 coord = (scene_ShadowMatrices[0] * vec4(uv * 2.0 - 1.0, -0.5, 1.0)).xyz;
        float lit = textureLod(scene_ShadowMap, coord, 0.0);
        gl_FragColor = vec4(float(depth < 0.99), 1.0 - lit, 1.0, 1.0);
      }
    }
  }
}`);
  try {
    const scene = engine.sceneManager.activeScene;
    const root = scene.createRootEntity();
    const camera = root.createChild().addComponent(Camera);
    camera.entity.transform.setPosition(0, 0, 3);
    camera.isOrthographic = true;
    camera.orthographicSize = 1;
    camera.farClipPlane = 6;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    const light = root.createChild().addComponent(DirectLight);
    light.shadowType = ShadowType.Hard;

    const renderer = root.createChild().addComponent(MeshRenderer);
    const mesh = new ModelMesh(engine);
    mesh.setPositions([
      new Vector3(-0.9, -0.5, 0),
      new Vector3(-0.1, -0.5, 0),
      new Vector3(-0.5, 0.5, 0),
      new Vector3(0.1, -0.5, 0),
      new Vector3(0.5, 0.5, 0),
      new Vector3(0.9, -0.5, 0)
    ]);
    mesh.addSubMesh(0, 6);
    mesh.uploadData(true);
    renderer.mesh = mesh;
    const unlit = new UnlitMaterial(engine);
    const fallback = new Material(engine, fallbackShader);

    const screen = root.createChild().addComponent(MeshRenderer);
    screen.entity.transform.setPosition(0, 0, 1);
    screen.mesh = PrimitiveMesh.createCuboid(engine, 2, 2, 0.1);
    screen.setMaterial(new Material(engine, probeShader));
    screen.castShadows = false;

    const gl = canvas.getContext("webgl2")!;
    const pixel = new Uint8Array(4);
    function expectCoverage(x: number, expected: number) {
      gl.readPixels(x, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      expect([...pixel], `x=${x} [depth, shadow, marker, alpha]`).toEqual([expected, expected, 255, 255]);
    }
    for (const [face, left, right] of [
      [RenderFace.Front, 255, 0],
      [RenderFace.Double, 255, 255],
      [RenderFace.Back, 0, 255],
      [null, 255, 0]
    ] as const) {
      if (face !== null) unlit.setRenderFace(face);
      renderer.setMaterial(face === null ? fallback : unlit);
      engine.update();
      expectCoverage(16, left);
      expectCoverage(48, right);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  } finally {
    engine.destroy();
    fallbackShader.destroy(true);
    probeShader.destroy(true);
  }
});
