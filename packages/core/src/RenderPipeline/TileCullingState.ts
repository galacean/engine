import { Vector2, Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { Camera } from "../Camera";
import { ShaderData } from "../shader/ShaderData";
import { ShaderProperty } from "../shader/ShaderProperty";
import { Texture2D } from "../texture";
import { LightTileCulling } from "./LightTileCulling";

/**
 * 逐图块灯光剔除的状态持有者。
 * @remarks
 * 把「更新掩码 + 绑 uniform + 开关相机级/材质级宏」这段逻辑从前向与延迟两条路径里抽出来：
 * 两者只是 `macroTarget` 不同（延迟挂在唯一的光照材质上，前向挂 `camera.shaderData` 由
 * `Camera._globalShaderMacro` 带进每个 Renderer），其余完全一致。
 *
 * 灯数为零或 `enabled` 关闭时直接关掉宏，退回全灯循环，画面与不做剔除时完全相同。
 */
export class TileCullingState {
  /** 图块剔除的编译宏名 */
  static readonly MACRO = "SCENE_LIGHT_TILE_CULLING";

  private static readonly _tileMaskProperty = ShaderProperty.getByName("scene_LightTileMask");
  private static readonly _tileParamsProperty = ShaderProperty.getByName("scene_LightTileParams");
  private static readonly _tileOriginProperty = ShaderProperty.getByName("scene_LightTileOrigin");
  private static readonly _maskParamsProperty = ShaderProperty.getByName("scene_LightTileMaskParams");
  private static readonly _tileIndicesProperty = ShaderProperty.getByName("scene_LightTileIndices");
  private static readonly _tileCountsProperty = ShaderProperty.getByName("scene_LightTileCounts");
  private static readonly _tileListParamsProperty = ShaderProperty.getByName("scene_LightTileListParams");

  /** 是否启用逐图块剔除；关闭后用于 A/B 对比与性能基准 */
  enabled = true;

  private readonly _culling: LightTileCulling;

  constructor(engine: Engine) {
    this._culling = new LightTileCulling(engine);
  }

  /**
   * 逐图块剔除的统计数据：图块总数、参与分块的灯数、每图块平均灯数、最大灯数与溢出图块数。
   */
  get stats(): LightTileCulling["stats"] {
    return this._culling.stats;
  }

  /**
   * 重建逐图块灯位掩码，把三个 `scene_LightTile*` uniform 绑到场景数据，并在 `macroTarget` 上开关宏。
   * @param camera - 参与剔除的相机
   * @param macroTarget - 宏要开在哪份 shaderData 上
   * @param tileSize - 图块边长，单位像素
   * @returns 本帧是否启用图块剔除
   */
  update(
    camera: Camera,
    macroTarget: ShaderData,
    tileSize: number = LightTileCulling.TILE_SIZE,
    width?: number,
    height?: number
  ): boolean {
    const lightManager = camera.scene!._lightManager;
    if (
      !(
        this.enabled &&
        this._culling.update(camera, lightManager._pointLights, lightManager._spotLights, tileSize, width, height)
      )
    ) {
      // 没有点光/聚光：关掉宏回到全灯循环，画面与不剔除时一致。
      macroTarget.disableMacro(TileCullingState.MACRO);
      return false;
    }

    const culling = this._culling;
    // 掩码与索引列表的 uniform 走 scene 组：变量名是 scene_ 前缀，上传时与 SCENE_LIGHT_* 等场景数据同一块。
    const sceneShaderData = camera.scene!.shaderData;
    sceneShaderData.setTexture(TileCullingState._tileMaskProperty, <Texture2D>culling.texture);
    sceneShaderData.setVector4(TileCullingState._tileParamsProperty, culling.tileParams as Vector4);
    sceneShaderData.setVector2(TileCullingState._tileOriginProperty, culling.tileOrigin as Vector2);
    sceneShaderData.setVector4(TileCullingState._maskParamsProperty, culling.maskParams as Vector4);
    // 索引列表：shader 逐槽位读本图块自己的灯，不用把场景所有灯挨个判一遍
    sceneShaderData.setTexture(TileCullingState._tileIndicesProperty, <Texture2D>culling.indicesTexture);
    sceneShaderData.setTexture(TileCullingState._tileCountsProperty, <Texture2D>culling.countTexture);
    sceneShaderData.setVector4(TileCullingState._tileListParamsProperty, culling.listParams as Vector4);
    macroTarget.enableMacro(TileCullingState.MACRO);
    return true;
  }

  destroy(): void {
    this._culling.destroy();
  }
}
