import { Color, SphericalHarmonics3, Vector4 } from "@galacean/engine-math";
import { ReferResource } from "../asset/ReferResource";
import { Engine } from "../Engine";
import { Scene } from "../Scene";
import { ShaderData } from "../shader";
import { ShaderMacro } from "../shader/ShaderMacro";
import { ShaderProperty } from "../shader/ShaderProperty";
import { Texture2D, TextureCube } from "../texture";
import { EnvironmentQuality } from "../environment/enums/EnvironmentQuality";
import { AmbientLightSource } from "./enums/AmbientLightSource";
import { DiffuseMode } from "./enums/DiffuseMode";

/**
 * Ambient light.
 */
export class AmbientLight extends ReferResource {
  private static _shMacro: ShaderMacro = ShaderMacro.getByName("SCENE_USE_SH");
  private static _shTexMacro: ShaderMacro = ShaderMacro.getByName("SCENE_USE_SH_TEXTURE");
  private static _specularMacro: ShaderMacro = ShaderMacro.getByName("SCENE_USE_SPECULAR_ENV");

  private static _diffuseColorProperty: ShaderProperty = ShaderProperty.getByName("scene_EnvMapLight.diffuse");
  private static _diffuseSHProperty: ShaderProperty = ShaderProperty.getByName("scene_EnvSH");
  private static _shTexProperty: ShaderProperty = ShaderProperty.getByName("scene_EnvSHSampler");
  private static _shDecodeProperty: ShaderProperty = ShaderProperty.getByName("scene_EnvSHDecode");
  private static _diffuseIntensityProperty: ShaderProperty = ShaderProperty.getByName(
    "scene_EnvMapLight.diffuseIntensity"
  );
  private static _specularTextureProperty: ShaderProperty = ShaderProperty.getByName("scene_EnvSpecularSampler");
  private static _specularIntensityProperty: ShaderProperty = ShaderProperty.getByName(
    "scene_EnvMapLight.specularIntensity"
  );
  private static _mipLevelProperty: ShaderProperty = ShaderProperty.getByName("scene_EnvMapLight.mipMapLevel");

  private _diffuseSphericalHarmonics: SphericalHarmonics3;
  private _diffuseSolidColor: Color = new Color(0.03696758874771872, 0.0421494543549785, 0.05455383078270364);
  private _diffuseIntensity: number = 1.0;
  private _specularTexture: TextureCube;
  private _specularIntensity: number = 1.0;
  private _diffuseMode: DiffuseMode = DiffuseMode.SolidColor;
  private _source: AmbientLightSource = AmbientLightSource.Custom;
  private _skyQuality: EnvironmentQuality = EnvironmentQuality.Medium;
  private _shArray: Float32Array = new Float32Array(27);
  private _scenes: Scene[] = [];

  /**
   * Source mode controlling whether ambient lighting comes from static properties (`Custom`) or realtime sky & clouds (`Sky`).
   * @defaultValue `AmbientLightSource.Custom`
   */
  get source(): AmbientLightSource {
    return this._source;
  }

  set source(value: AmbientLightSource) {
    if (this._source !== value) {
      this._source = value;
      if (value === AmbientLightSource.Custom) {
        const scenes = this._scenes;
        for (let i = 0, n = scenes.length; i < n; i++) {
          scenes[i].environment._releaseSkyIBL();
        }
      }
    }
  }

  /**
   * Quality budget preset for realtime sky ambient capture when `source === AmbientLightSource.Sky`.
   * @defaultValue `EnvironmentQuality.Medium`
   */
  get skyQuality(): EnvironmentQuality {
    return this._skyQuality;
  }

  set skyQuality(value: EnvironmentQuality) {
    this._skyQuality = value;
  }

  /**
   * Diffuse mode of ambient light.
   */
  get diffuseMode(): DiffuseMode {
    return this._diffuseMode;
  }

  set diffuseMode(value: DiffuseMode) {
    this._diffuseMode = value;
    if (this._source === AmbientLightSource.Sky) return;

    const scenes = this._scenes;
    for (let i = 0, n = scenes.length; i < n; i++) {
      this._setDiffuseMode(scenes[i].shaderData);
    }
  }

  /**
   * Diffuse reflection solid color.
   * @remarks Effective when diffuse reflection mode is `DiffuseMode.SolidColor`.
   */
  get diffuseSolidColor(): Color {
    return this._diffuseSolidColor;
  }

  set diffuseSolidColor(value: Color) {
    if (value !== this._diffuseSolidColor) {
      this._diffuseSolidColor.copyFrom(value);
    }
  }

  /**
   * Diffuse reflection spherical harmonics 3.
   * @remarks Effective when diffuse reflection mode is `DiffuseMode.SphericalHarmonics`.
   */
  get diffuseSphericalHarmonics(): SphericalHarmonics3 {
    return this._diffuseSphericalHarmonics;
  }

  set diffuseSphericalHarmonics(value: SphericalHarmonics3) {
    this._diffuseSphericalHarmonics = value;
    if (value) {
      this._preComputeSH(value, this._shArray);
      const scenes = this._scenes;
      for (let i = 0, n = scenes.length; i < n; i++) {
        scenes[i].shaderData.setFloatArray(AmbientLight._diffuseSHProperty, this._shArray);
      }
    }
  }

  /**
   * Diffuse reflection intensity.
   */
  get diffuseIntensity(): number {
    return this._diffuseIntensity;
  }

  set diffuseIntensity(value: number) {
    this._diffuseIntensity = value;

    const scenes = this._scenes;
    for (let i = 0, n = scenes.length; i < n; i++) {
      scenes[i].shaderData.setFloat(AmbientLight._diffuseIntensityProperty, value);
    }
  }

  /**
   * Specular reflection texture.
   */
  get specularTexture(): TextureCube {
    return this._specularTexture;
  }

  set specularTexture(value: TextureCube | null) {
    const lastTexture = this._specularTexture;
    if (lastTexture !== value) {
      const refCount = this._getReferCount();
      if (refCount > 0) {
        lastTexture?._addReferCount(-refCount);
        value?._addReferCount(refCount);
      }
      this._specularTexture = value!;
      if (this._source === AmbientLightSource.Sky) return;

      const scenes = this._scenes;
      for (let i = 0, n = scenes.length; i < n; i++) {
        this._setSpecularTexture(scenes[i].shaderData);
      }
    }
  }

  /**
   * Specular reflection intensity.
   */
  get specularIntensity(): number {
    return this._specularIntensity;
  }

  set specularIntensity(value: number) {
    this._specularIntensity = value;

    for (let i = 0, n = this._scenes.length; i < n; i++) {
      this._scenes[i].shaderData.setFloat(AmbientLight._specularIntensityProperty, value);
    }
  }

  /**
   * @internal
   */
  _addToScene(scene: Scene): void {
    this._addReferCount(1);
    this._scenes.push(scene);
    const shaderData = scene.shaderData;
    shaderData.setColor(AmbientLight._diffuseColorProperty, this._diffuseSolidColor);
    shaderData.setFloat(AmbientLight._diffuseIntensityProperty, this._diffuseIntensity);
    shaderData.setFloat(AmbientLight._specularIntensityProperty, this._specularIntensity);
    shaderData.setFloatArray(AmbientLight._diffuseSHProperty, this._shArray);

    this._setDiffuseMode(shaderData);
    this._setSpecularTexture(shaderData);
  }

  /**
   * @internal
   */
  _removeFromScene(scene: Scene): void {
    if (this._destroyed) return;
    this._addReferCount(-1);
    const scenes = this._scenes;
    const index = scenes.indexOf(scene);
    if (index !== -1) {
      scenes.splice(index, 1);
    }
    scene.environment._releaseSkyIBL();
    this._clearSkyIBLBindings(scene);
    this._clearSpecularTexture(scene.shaderData);
  }

  /**
   * Bind realtime sky diffuse SH texture & specular cubemap without mutating user `Custom` properties.
   * @internal
   */
  _bindSkyIBL(scene: Scene, diffuseSH: Texture2D, shDecode: Vector4, specularCube: TextureCube): void {
    const sd = scene.shaderData;
    sd.disableMacro(AmbientLight._shMacro);
    sd.setTexture(AmbientLight._shTexProperty, diffuseSH);
    sd.setVector4(AmbientLight._shDecodeProperty, shDecode);
    sd.enableMacro(AmbientLight._shTexMacro);
    sd.setTexture(AmbientLight._specularTextureProperty, specularCube);
    sd.setFloat(AmbientLight._mipLevelProperty, specularCube.mipmapCount - 1);
    sd.enableMacro(AmbientLight._specularMacro);
  }

  /**
   * Unbind realtime sky buffers and restore user `Custom` ambient bindings.
   * @internal
   */
  _unbindSkyIBL(scene: Scene): void {
    this._clearSkyIBLBindings(scene);
    const sd = scene.shaderData;
    this._setDiffuseMode(sd);
    this._setSpecularTexture(sd);
  }

  /** @internal */
  _clearSkyIBLBindings(scene: Scene): void {
    const sd = scene.shaderData;
    sd.disableMacro(AmbientLight._shTexMacro);
    sd.setTexture(AmbientLight._shTexProperty, null);
  }

  constructor(engine: Engine) {
    super(engine);
  }

  /**
   * @internal
   */
  protected override _onAddReferCount(value: number): void {
    this._specularTexture?._addReferCount(value);
  }

  /**
   * @internal
   */
  protected override _onDestroy(): void {
    super._onDestroy();
    const scenes = this._scenes;
    for (let i = 0, n = scenes.length; i < n; i++) {
      scenes[i].environment._releaseSkyIBL();
      this._clearSkyIBLBindings(scenes[i]);
      this._clearSpecularTexture(scenes[i].shaderData);
    }
    scenes.length = 0;
    this._specularTexture = null!;
  }

  private _setDiffuseMode(sceneShaderData: ShaderData): void {
    if (this._diffuseMode === DiffuseMode.SphericalHarmonics) {
      sceneShaderData.enableMacro(AmbientLight._shMacro);
    } else {
      sceneShaderData.disableMacro(AmbientLight._shMacro);
    }
  }

  private _setSpecularTexture(sceneShaderData: ShaderData): void {
    if (this._specularTexture) {
      sceneShaderData.setTexture(AmbientLight._specularTextureProperty, this._specularTexture);
      sceneShaderData.setFloat(AmbientLight._mipLevelProperty, this._specularTexture.mipmapCount - 1);
      sceneShaderData.enableMacro(AmbientLight._specularMacro);
    } else {
      this._clearSpecularTexture(sceneShaderData);
    }
  }

  private _clearSpecularTexture(sceneShaderData: ShaderData): void {
    sceneShaderData.setTexture(AmbientLight._specularTextureProperty, null);
    sceneShaderData.disableMacro(AmbientLight._specularMacro);
  }

  private _preComputeSH(sh: SphericalHarmonics3, out: Float32Array): void {
    /**
     * Basis constants
     *
     * 0: 1/2 * Math.sqrt(1 / Math.PI)
     *
     * 1: -1/2 * Math.sqrt(3 / Math.PI)
     * 2: 1/2 * Math.sqrt(3 / Math.PI)
     * 3: -1/2 * Math.sqrt(3 / Math.PI)
     *
     * 4: 1/2 * Math.sqrt(15 / Math.PI)
     * 5: -1/2 * Math.sqrt(15 / Math.PI)
     * 6: 1/4 * Math.sqrt(5 / Math.PI)
     * 7: -1/2 * Math.sqrt(15 / Math.PI)
     * 8: 1/4 * Math.sqrt(15 / Math.PI)
     */

    /**
     * Convolution kernel
     *
     * 0: Math.PI
     * 1: (2 * Math.PI) / 3
     * 2: Math.PI / 4
     */

    const src = sh.coefficients;

    // l0
    out[0] = src[0] * 0.886227; // kernel0 * basis0 = 0.886227
    out[1] = src[1] * 0.886227;
    out[2] = src[2] * 0.886227;

    // l1
    out[3] = src[3] * -1.023327; // kernel1 * basis1 = -1.023327;
    out[4] = src[4] * -1.023327;
    out[5] = src[5] * -1.023327;
    out[6] = src[6] * 1.023327; // kernel1 * basis2 = 1.023327
    out[7] = src[7] * 1.023327;
    out[8] = src[8] * 1.023327;
    out[9] = src[9] * -1.023327; // kernel1 * basis3 = -1.023327
    out[10] = src[10] * -1.023327;
    out[11] = src[11] * -1.023327;

    // l2
    out[12] = src[12] * 0.858086; // kernel2 * basis4 = 0.858086
    out[13] = src[13] * 0.858086;
    out[14] = src[14] * 0.858086;
    out[15] = src[15] * -0.858086; // kernel2 * basis5 = -0.858086
    out[16] = src[16] * -0.858086;
    out[17] = src[17] * -0.858086;
    out[18] = src[18] * 0.247708; // kernel2 * basis6 = 0.247708
    out[19] = src[19] * 0.247708;
    out[20] = src[20] * 0.247708;
    out[21] = src[21] * -0.858086; // kernel2 * basis7 = -0.858086
    out[22] = src[22] * -0.858086;
    out[23] = src[23] * -0.858086;
    out[24] = src[24] * 0.429042; // kernel2 * basis8 = 0.429042
    out[25] = src[25] * 0.429042;
    out[26] = src[26] * 0.429042;
  }
}
