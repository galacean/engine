import { IClone } from "@galacean/engine-design";
import { Engine } from "../Engine";
import { ReferResource } from "../asset/ReferResource";
import { Shader } from "../shader/Shader";
import { ShaderData } from "../shader/ShaderData";
import { ShaderDataGroup } from "../shader/enums/ShaderDataGroup";

/**
 * Material.
 */
export class Material extends ReferResource implements IClone {
  /** Name. */
  name: string;

  /**
   * 强制走前向着色，延迟管线不为该材质写 G-buffer。
   * @remarks
   * 等价 URP 的 `UniversalForwardOnly`：材质用了 G-buffer 放不下的数据（自定义光照模型、
   * 依赖屏幕导数、需要逐像素读取自身贴图做高级效果）时打开，不透明几何仍按队列顺序绘制，
   * 但改在延迟光照之后用前向着色，所以它依然能被场景灯光照亮，也能正确遮挡/被遮挡。
   */
  forwardOnly: boolean = false;

  /** @internal */
  _shader: Shader;

  private _shaderData: ShaderData = new ShaderData(ShaderDataGroup.Material);

  /**
   *  Shader data.
   */
  get shaderData(): ShaderData {
    return this._shaderData;
  }

  /**
   * Shader used by the material.
   */
  get shader(): Shader {
    return this._shader;
  }

  set shader(value: Shader) {
    const refCount = this._getReferCount();
    if (refCount > 0) {
      this._shader?._addReferCount(-refCount);
      value._addReferCount(refCount);
    }

    this._shader = value;
  }

  /**
   * Create a material instance.
   * @param engine - Engine to which the material belongs
   * @param shader - Shader used by the material
   * @throws When the shader has been destroyed.
   */
  constructor(engine: Engine, shader: Shader) {
    if (shader.destroyed) {
      throw new Error("Cannot create a material with a destroyed shader.");
    }
    super(engine);
    this.shader = shader;
    this.name = shader.name;
  }

  /**
   * Clone and return the instance.
   */
  clone(): Material {
    const dest = new Material(this._engine, this.shader);
    this._cloneToAndModifyName(dest);
    return dest;
  }

  /**
   * Clone to the target material.
   * @param target - target material
   */
  cloneTo(target: Material): void {
    target.shader = this.shader;
    target.forwardOnly = this.forwardOnly;
    this.shaderData.cloneTo(target.shaderData);
  }

  protected _cloneToAndModifyName(target: Material): void {
    this.cloneTo(target);
    target.name = this.name + "(Clone)";
  }

  /**
   * @internal
   */
  protected override _onAddReferCount(value: number): void {
    this.shaderData._addReferCount(value);
    this._shader._addReferCount(value);
  }

  /**
   * @override
   */
  protected override _onDestroy(): void {
    super._onDestroy();
    this._shader = null!;
    this._shaderData = null!;
  }
}
