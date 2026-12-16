import { Engine } from "./Engine";
import { ContentRestorer } from "./asset/ContentRestorer";
import { Buffer } from "./graphic/Buffer";
import { VertexElement } from "./graphic/VertexElement";
import { BufferBindFlag } from "./graphic/enums/BufferBindFlag";
import { BufferUsage } from "./graphic/enums/BufferUsage";
import { MeshTopology } from "./graphic/enums/MeshTopology";
import { VertexElementFormat } from "./graphic/enums/VertexElementFormat";
import { BaseMaterial, BlinnPhongMaterial, Material } from "./material";
import { PrefilteredDFG } from "./material/utils/PrefilteredDFG";
import { ModelMesh } from "./mesh";
import { PhysicsMaterial } from "./physics/PhysicsMaterial";
import { Shader } from "./shader/Shader";
import type { BuiltinShaders } from "./shader/BuiltinShaders";
import { RenderQueueType } from "./shader/enums/RenderQueueType";
import { Texture, Texture2D, TextureCube, TextureCubeFace } from "./texture";
import { Texture2DArray } from "./texture/Texture2DArray";
import { TextureFormat } from "./texture/enums/TextureFormat";
import { Color } from "@galacean/engine-math";

/**
 * @internal
 */
export class BasicResources {
  static physicsDefaultMaterial: PhysicsMaterial;

  /**
   * @internal
   */
  static _initializePhysics(): void {
    BasicResources.physicsDefaultMaterial = new PhysicsMaterial();
  }

  /**
   * Use triangle to blit texture, ref: https://michaldrobot.com/2014/04/01/gcn-execution-patterns-in-full-screen-passes/ .
   */
  readonly blitMesh: ModelMesh;
  readonly flipYBlitMesh: ModelMesh;
  readonly blitMaterial: Material;
  readonly blitScreenMaterial: Material;

  readonly whiteTexture2D: Texture2D;
  readonly whiteTextureCube: TextureCube;
  readonly whiteTexture2DArray: Texture2DArray;
  readonly uintWhiteTexture2D: Texture2D;

  readonly spriteDefaultMaterial: Material;
  readonly textDefaultMaterial: Material;
  readonly spriteMaskDefaultMaterial: Material;

  readonly meshMagentaMaterial: Material;
  readonly particleMagentaMaterial: Material;

  private _blinnPhongDefaultMaterial: BlinnPhongMaterial;
  private _prefilteredDFGTexture: Texture2D;

  get prefilteredDFGTexture(): Texture2D {
    return this._prefilteredDFGTexture;
  }

  constructor(
    public engine: Engine,
    shaders: BuiltinShaders
  ) {
    // prettier-ignore
    const vertices = new Float32Array([
      -1, -1, 0, 1, // left-bottom
      3, -1, 2, 1,  // right-bottom
      -1, 3, 0, -1 ]); // left-top

    // prettier-ignore
    const flipYVertices = new Float32Array([
      3, -1, 2, 0,  // right-bottom
      -1, -1, 0, 0, // left-bottom
      -1, 3, 0, 2]); // left-top

    const blitMaterial = new Material(engine, shaders.blit);
    blitMaterial._addReferCount(1);

    const blitScreenMaterial = new Material(engine, shaders.blitScreen);
    blitScreenMaterial._addReferCount(1);

    this.blitMaterial = blitMaterial;
    this.blitScreenMaterial = blitScreenMaterial;

    this.blitMesh = this._createBlitMesh(engine, vertices);
    this.flipYBlitMesh = this._createBlitMesh(engine, flipYVertices);

    // Create white and magenta textures
    const whitePixel = new Uint8Array([255, 255, 255, 255]);

    this.whiteTexture2D = this._create1x1Texture(
      engine,
      TextureType.Texture2D,
      TextureFormat.R8G8B8A8_UNorm,
      whitePixel,
      true
    );
    this.whiteTextureCube = this._create1x1Texture(
      engine,
      TextureType.TextureCube,
      TextureFormat.R8G8B8A8_UNorm,
      whitePixel,
      true
    );

    this.whiteTexture2DArray = this._create1x1Texture(
      engine,
      TextureType.Texture2DArray,
      TextureFormat.R8G8B8A8_UNorm,
      whitePixel,
      true
    );

    const whitePixel32 = new Uint32Array([255, 255, 255, 255]);
    this.uintWhiteTexture2D = this._create1x1Texture(
      engine,
      TextureType.Texture2D,
      TextureFormat.R32G32B32A32_UInt,
      whitePixel32,
      false
    );

    this.spriteDefaultMaterial = this._create2DMaterial(engine, shaders.sprite);
    this.textDefaultMaterial = this._create2DMaterial(engine, shaders.text);
    this.spriteMaskDefaultMaterial = this._create2DMaterial(engine, shaders.spriteMask);

    this.meshMagentaMaterial = this._createMagentaMaterial(engine, shaders.unlit);
    this.particleMagentaMaterial = this._createMagentaMaterial(engine, shaders.particle);
  }

  /**
   * @internal
   */
  _getBlinnPhongDefaultMaterial(): BlinnPhongMaterial {
    if (!this._blinnPhongDefaultMaterial) {
      const material = new BlinnPhongMaterial(this.engine);
      material.isGCIgnored = true;
      this._blinnPhongDefaultMaterial = material;
    }
    return this._blinnPhongDefaultMaterial;
  }

  /**
   * @internal
   */
  _initialize(): Promise<BasicResources> {
    if (!this.engine._hardwareRenderer.supportsRendering) return Promise.resolve(this);
    return PrefilteredDFG.create(this.engine).then((texture) => {
      this._prefilteredDFGTexture = texture;
      return this;
    });
  }

  /** @internal */
  _createBlitMesh(engine: Engine, vertices: Float32Array): ModelMesh {
    const mesh = new ModelMesh(engine);
    mesh._addReferCount(1);
    mesh.setVertexElements([new VertexElement("POSITION_UV", 0, VertexElementFormat.Vector4, 0)]);
    const buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, vertices, BufferUsage.Static, true);
    mesh.setVertexBufferBinding(buffer, 16);
    mesh.addSubMesh(0, vertices.length / 4, MeshTopology.Triangles);
    engine.resourceManager.addContentRestorer(
      new (class extends ContentRestorer<ModelMesh> {
        constructor() {
          super(mesh);
        }
        restoreContent() {
          buffer.setData(buffer.data!);
        }
      })()
    );
    return mesh;
  }

  private _create1x1Texture<T extends Texture>(
    engine: Engine,
    type: TextureType,
    format: TextureFormat,
    pixel: Uint8Array | Uint32Array,
    isSRGBColorSpace: boolean
  ): T {
    let texture: Texture;

    switch (type) {
      case TextureType.Texture2D:
        const texture2D = new Texture2D(engine, 1, 1, format, false, isSRGBColorSpace);
        texture2D.setPixelBuffer(pixel);
        texture = texture2D;
        break;
      case TextureType.Texture2DArray:
        const texture2DArray = new Texture2DArray(engine, 1, 1, 1, format, false, isSRGBColorSpace);
        texture2DArray.setPixelBuffer(0, pixel);
        texture = texture2DArray;
        break;
      case TextureType.TextureCube:
        const textureCube = new TextureCube(engine, 1, format, false, isSRGBColorSpace);
        for (let i = 0; i < 6; i++) {
          textureCube.setPixelBuffer(TextureCubeFace.PositiveX + i, pixel);
        }
        texture = textureCube;
        break;
      default:
        throw "Invalid texture type";
    }

    texture.isGCIgnored = true;
    engine.resourceManager.addContentRestorer(
      new (class extends ContentRestorer<Texture> {
        constructor() {
          super(texture);
        }
        restoreContent() {
          switch (type) {
            case TextureType.Texture2D:
              (<Texture2D>this.resource).setPixelBuffer(pixel);
              break;
            case TextureType.Texture2DArray:
              (<Texture2DArray>this.resource).setPixelBuffer(0, pixel);
              break;
            case TextureType.TextureCube:
              for (let i = 0; i < 6; i++) {
                (<TextureCube>this.resource).setPixelBuffer(TextureCubeFace.PositiveX + i, pixel);
              }
              break;
          }
        }
      })()
    );
    return texture as T;
  }

  private _create2DMaterial(engine: Engine, shader: Shader): Material {
    const material = new Material(engine, shader);
    material.isGCIgnored = true;
    return material;
  }

  private _createMagentaMaterial(engine: Engine, shader: Shader): BaseMaterial {
    const material = new BaseMaterial(engine, shader);
    material.isGCIgnored = true;
    material.shaderData.setColor("material_BaseColor", new Color(1.0, 0.0, 1.01, 1.0));
    return material;
  }
}

enum TextureType {
  Texture2D,
  TextureCube,
  Texture2DArray
}
