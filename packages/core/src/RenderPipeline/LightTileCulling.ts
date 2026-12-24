import { Matrix, Vector2, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { DisorderedArray } from "../utils/DisorderedArray";
import { PointLight } from "../lighting/PointLight";
import { SpotLight } from "../lighting/SpotLight";
import { Texture2D } from "../texture/Texture2D";
import { TextureFilterMode } from "../texture/enums/TextureFilterMode";
import { TextureFormat } from "../texture/enums/TextureFormat";
import { TextureUsage } from "../texture/enums/TextureUsage";
import { TextureWrapMode } from "../texture/enums/TextureWrapMode";

/**
 * 屏幕分块灯光剔除，Forward+ 的第一版（WebGL2 没有 compute 与 SSBO，只在 CPU 侧分块）。
 * @remarks
 * 每帧把点光与聚光的包围球投影成屏幕矩形，标记它覆盖到的 16×16 图块，生成一张逐图块的
 * 灯位掩码纹理。延迟光照 pass 先查掩码再决定是否对某盏灯求值，被排除的像素省掉整个
 * `shadeLight` 调用。
 *
 * 掩码布局：一个图块占 {@link LightTileCulling.MASK_TEXELS} 个连续纹素（同一行内），
 * 每个纹素的 r/g/b/a 四个通道各承载 8 盏灯，因此一个图块能表达
 * `MASK_TEXELS × 32 = 128` 盏灯。第 t 个纹素的第 c 通道第 b 位对应序号
 * `t * 32 + c * 8 + b` 的灯，序号先点光后聚光。灯数超过
 * {@link LightTileCulling.MAX_LIGHTS} 时只对灯序列前 128 盏做剔除，其余灯由
 * shader 按「覆盖所有图块」处理，画面不退步。
 */
export class LightTileCulling {
  /** 图块边长（像素）。 */
  static readonly TILE_SIZE = 16;
  /** 每个图块在掩码纹理里占几个纹素，每个纹素 32 盏灯。 */
  static readonly MASK_TEXELS = 4;
  /** 掩码能表达的灯数上限：纹素数 × 4 个通道 × 8 位。 */
  static readonly MAX_LIGHTS = LightTileCulling.MASK_TEXELS * 32;
  /**
   * 灯索引列表里每个图块预留的槽位。
   * @remarks
   * 索引列表是 Forward+ 的下一步形态：shader 只要遍历这个图块自己的灯，不用把场景里
   * 所有灯挨个判一遍。槽位填满时该图块回退到位掩码，所以不影响正确性。
   */
  static readonly LIST_SLOTS = 64;
  /**
   * 灯数据纹理能装下的灯数上限。
   * @remarks
   * 每盏灯占 {@link LightTileCulling.LIGHT_DATA_TEXELS} 个纹素，一行 {@link LightTileCulling.LIGHT_DATA_LIGHTS_PER_ROW} 盏，
   * 超出的灯不进纹理，由统计里的 truncatedLights 记录，后续 shader 侧按数量截断。
   */
  static readonly MAX_LIGHT_DATA = 256;
  /** 每盏灯在灯数据纹理里占的纹素数：位置/距离、颜色、方向/角余弦、半影余弦。 */
  static readonly LIGHT_DATA_TEXELS = 4;
  /** 灯数据纹理一行放多少盏灯。 */
  static readonly LIGHT_DATA_LIGHTS_PER_ROW = 64;

  private static readonly _viewProjection = new Matrix();

  /**
   * 三路径共用的灯数据纹理状态。按相机缓存，尺寸不变就复用。
   */
  private static readonly _lightDataStates = new WeakMap<
    Camera,
    { texture: Texture2D | null; width: number; height: number; data: Float32Array; params: Vector4 }
  >();

  /**
   * 把场景里的点光、聚光写进灯数据纹理并绑到场景数据。
   * @remarks
   * 前向、前向+、延迟三条路径都从这张纹理取灯，与图块剔除解耦：即使不开图块剔除，
   * 灯数据也照样上传，所以纯前向路径也能跑满 {@link LightTileCulling.MAX_LIGHT_DATA} 盏灯。
   * @returns 实际进纹理的灯数与被截断的灯数
   */
  static updateLightData(camera: Camera): { packed: number; truncated: number } {
    const lightManager = (<any>camera.scene!._lightManager) as {
      _pointLights: DisorderedArray<PointLight>;
      _spotLights: DisorderedArray<SpotLight>;
    };
    const pointLights = lightManager._pointLights;
    const spotLights = lightManager._spotLights;
    return LightTileCulling._uploadLightData(camera, pointLights, spotLights);
  }

  private static _uploadLightData(
    camera: Camera,
    pointLights: DisorderedArray<PointLight>,
    spotLights: DisorderedArray<SpotLight>
  ): { packed: number; truncated: number } {
    const perLight = LightTileCulling.LIGHT_DATA_TEXELS;
    const perRow = LightTileCulling.LIGHT_DATA_LIGHTS_PER_ROW;
    const pointCount = pointLights.length;
    const spotCount = spotLights.length;
    const total = Math.min(pointCount + spotCount, LightTileCulling.MAX_LIGHT_DATA);
    const packedPoint = Math.min(pointCount, total);
    const packedSpot = total - packedPoint;
    const rows = Math.max(1, Math.ceil(total / perRow));
    const width = perRow * perLight;

    let state = LightTileCulling._lightDataStates.get(camera);
    if (!state) {
      state = { texture: null, width: 0, height: 0, data: new Float32Array(0), params: new Vector4() };
      LightTileCulling._lightDataStates.set(camera, state);
    }
    if (!state.texture || state.width !== width || state.height !== rows) {
      state.texture?.destroy();
      const texture = new Texture2D(
        camera.engine,
        width,
        rows,
        TextureFormat.R32G32B32A32_SFloat,
        false,
        false,
        TextureUsage.Dynamic
      );
      texture.filterMode = TextureFilterMode.Point;
      texture.wrapModeU = TextureWrapMode.Clamp;
      texture.wrapModeV = TextureWrapMode.Clamp;
      texture.name = "LightData";
      state.texture = texture;
      state.data = new Float32Array(width * rows * 4);
      state.width = width;
      state.height = rows;
    }

    const data = state.data;
    data.fill(0);

    for (let i = 0; i < total; i++) {
      const light = i < packedPoint ? pointLights.get(i) : spotLights.get(i - packedPoint);
      const row = Math.floor(i / perRow);
      const col = i - row * perRow;
      const base = (row * width + col * perLight) * 4;

      const position = light.entity.transform.worldPosition;
      data[base] = position.x;
      data[base + 1] = position.y;
      data[base + 2] = position.z;
      data[base + 3] = light.distance;

      const color = light.color;
      data[base + 4] = color.r;
      data[base + 5] = color.g;
      data[base + 6] = color.b;
      data[base + 7] = 0;

      if (i >= packedPoint) {
        const spot = <SpotLight>light;
        const direction = spot.direction;
        data[base + 8] = direction.x;
        data[base + 9] = direction.y;
        data[base + 10] = direction.z;
        data[base + 11] = Math.cos(spot.angle);
        data[base + 12] = Math.cos(spot.angle + spot.penumbra);
      }

      // 图层掩码拆成两个 16 位放进纹素 3 的 y / z，与 shader 里 ivec2 形式的 cullingMask 对齐。
      const cullingMask = light.cullingMask;
      data[base + 13] = cullingMask & 65535;
      data[base + 14] = (cullingMask >>> 16) & 65535;
    }

    state.texture!.setPixelBuffer(data);
    state.params.set(perRow, rows, packedPoint, packedSpot);

    const sceneShaderData = camera.scene!.shaderData;
    sceneShaderData.setTexture("scene_LightDataTexture", state.texture);
    sceneShaderData.setVector4("scene_LightDataParams", state.params);

    return { packed: total, truncated: pointCount + spotCount - total };
  }

  /**
   * 最近一次 {@link update} 的统计，用于验证与埋点。
   */
  readonly stats = {
    /** 图块总数 */
    tiles: 0,
    /** 场景里的点光与聚光总数 */
    lights: 0,
    /** 真正进入掩码、可按图块剔除的灯数（灯数超上限时等于上限） */
    culledLights: 0,
    /** 灯数超过掩码上限，只对前 culledLights 盏做了剔除 */
    partial: false,
    /** 被置位的（图块, 灯）组合数量 */
    bits: 0,
    /** 每图块平均灯数 */
    averageLightsPerTile: 0,
    /** 索引列表里单图块灯数最多的那一个 */
    maxLightsPerTile: 0,
    /** 灯数超过 {@link LightTileCulling.LIST_SLOTS} 而回退到位掩码的图块数 */
    overflowTiles: 0,
    /** 写进灯数据纹理的灯数 */
    packedLights: 0,
    /** 灯数超过 {@link LightTileCulling.MAX_LIGHT_DATA} 而未进灯数据纹理的灯数 */
    truncatedLights: 0
  };

  private readonly _engine: Engine;
  private _texture: Texture2D | null = null;
  private _width = 0;
  private _height = 0;
  private _data = new Uint8Array(0);
  private _tileBits = new Uint32Array(0);
  private _indicesTexture: Texture2D | null = null;
  private _countTexture: Texture2D | null = null;
  private _indicesWidth = 0;
  private _indicesHeight = 0;
  private _indicesData = new Uint8Array(0);
  private _countData = new Uint8Array(0);
  private readonly _tileParams = new Vector4();
  private readonly _maskParams = new Vector4();
  private readonly _tileOrigin = new Vector2();
  private readonly _listParams = new Vector4();

  constructor(engine: Engine) {
    this._engine = engine;
  }

  /** 逐图块灯位掩码纹理；未生成过时为 `null`。 */
  get texture(): Texture2D | null {
    return this._texture;
  }

  /**
   * 逐图块灯索引列表纹理；未生成过时为 `null`。
   * @remarks 一个图块占 {@link LightTileCulling.LIST_SLOTS} 个连续纹素，纹素值 = 灯序号 + 1，
   * 0 表示空槽。
   */
  get indicesTexture(): Texture2D | null {
    return this._indicesTexture;
  }

  /** 逐图块灯数纹理，一个图块一个纹素，字节值即灯数（shader 侧读出来要乘 255）。 */
  get countTexture(): Texture2D | null {
    return this._countTexture;
  }

  /** `(tilesX, tilesY, tileSize, culledLights)`，对应 shader 的 `scene_LightTileParams`。 */
  get tileParams(): Vector4 {
    return this._tileParams;
  }

  /** `(每图块纹素数, tilesX, tilesY, 0)`，对应 shader 的 `scene_LightTileMaskParams`。 */
  get maskParams(): Vector4 {
    return this._maskParams;
  }

  /** `(列表纹理宽, 列表纹理高, 每图块槽位, 可入列表的灯数)`，对应 shader 的 `scene_LightTileListParams`。 */
  get listParams(): Vector4 {
    return this._listParams;
  }

  /** 视口原点（像素），对应 shader 的 `scene_LightTileOrigin`。 */
  get tileOrigin(): Vector2 {
    return this._tileOrigin;
  }

  /**
   * 重建本帧的掩码纹理。
   * @param tileSize - 图块边长（像素），由调用方按步骤参数传入，缺省用 {@link LightTileCulling.TILE_SIZE}
   * @param width - 渲染目标宽度，缺省取相机视口宽；`renderScale` 不为 1 时必须传渲染目标宽
   * @param height - 渲染目标高度，缺省取相机视口高
   * @returns 掩码可用返回 true；没有点光/聚光返回 false，调用方应关闭图块剔除
   */
  update(
    camera: Camera,
    pointLights: DisorderedArray<PointLight>,
    spotLights: DisorderedArray<SpotLight>,
    tileSize: number = LightTileCulling.TILE_SIZE,
    width?: number,
    height?: number
  ): boolean {
    const viewport = camera.pixelViewport;
    const screenWidth = Math.max(1, Math.round(width ?? viewport.width));
    const screenHeight = Math.max(1, Math.round(height ?? viewport.height));
    const tilesX = Math.ceil(screenWidth / tileSize);
    const tilesY = Math.ceil(screenHeight / tileSize);
    const tiles = tilesX * tilesY;

    const pointCount = pointLights.length;
    const spotCount = spotLights.length;
    const lightCount = pointCount + spotCount;
    // 掩码 32 位能表达的只有灯序列的前 MAX_LIGHTS 盏。灯更多时不整体关掉剔除，
    // 而是只对前 MAX_LIGHTS 盏做剔除，其余的灯在 shader 里始终参与（灯序号
    // 超过 tileParams.w 的灯跳过图块判定），画面与不剔除时完全一致。
    const culledCount = Math.min(lightCount, LightTileCulling.MAX_LIGHTS);

    this.stats.tiles = tiles;
    this.stats.lights = lightCount;
    this.stats.culledLights = culledCount;
    this.stats.partial = lightCount > culledCount;
    this.stats.bits = 0;
    this.stats.averageLightsPerTile = 0;
    this.stats.maxLightsPerTile = 0;
    this.stats.overflowTiles = 0;

    if (lightCount === 0) {
      return false;
    }

    const tileBits = this._resize(tilesX, tilesY);
    Matrix.multiply(camera.projectionMatrix, camera.viewMatrix, LightTileCulling._viewProjection);
    const m = LightTileCulling._viewProjection.elements;
    const lights: Array<PointLight | SpotLight> = [];
    for (let i = 0; i < lightCount; i++) {
      lights.push(i < pointCount ? pointLights.get(i) : spotLights.get(i - pointCount));
    }

    for (let lightIndex = 0; lightIndex < culledCount; lightIndex++) {
      const light = lights[lightIndex];
      const range = light.distance;
      if (range <= 0) {
        continue;
      }
      const position = light.entity.transform.worldPosition;
      const wx = position.x;
      const wy = position.y;
      const wz = position.z;

      // 手算 clip 空间：Matrix 是列主序，w 分量决定球心是否在相机后方。
      const cx = m[0] * wx + m[4] * wy + m[8] * wz + m[12];
      const cy = m[1] * wx + m[5] * wy + m[9] * wz + m[13];
      const cw = m[3] * wx + m[7] * wy + m[11] * wz + m[15];

      if (cw + range <= 0.001) {
        // 整个包围球都在相机后方
        continue;
      }

      // 包围球在 clip 空间的半宽：对矩阵行向量取模长再乘半径，得到最坏情况的保守扩张
      const dw = range * Math.sqrt(m[3] * m[3] + m[7] * m[7] + m[11] * m[11]);
      const dx = range * Math.sqrt(m[0] * m[0] + m[4] * m[4] + m[8] * m[8]);
      const dy = range * Math.sqrt(m[1] * m[1] + m[5] * m[5] + m[9] * m[9]);
      const wMin = cw - dw;

      const bit = 1 << (lightIndex & 31);
      const wordOffset = lightIndex >> 5;
      let tileMinX = 0;
      let tileMaxX = tilesX - 1;
      let tileMinY = 0;
      let tileMaxY = tilesY - 1;

      if (wMin > 0.001) {
        const wMax = Math.max(cw + dw, 0.001);
        // 保守做法：对 (x, w) 的四个角各算一次再取极值，避免任何符号判断漏洞
        const xLo = cx - dx;
        const xHi = cx + dx;
        const yLo = cy - dy;
        const yHi = cy + dy;
        const ndcMinX = Math.min(xLo / wMin, xLo / wMax);
        const ndcMaxX = Math.max(xHi / wMin, xHi / wMax);
        const ndcMinY = Math.min(yLo / wMin, yLo / wMax);
        const ndcMaxY = Math.max(yHi / wMin, yHi / wMax);

        if (ndcMaxX < -1 || ndcMinX > 1 || ndcMaxY < -1 || ndcMinY > 1) {
          // 完全在视口外
          continue;
        }

        if (ndcMaxX <= 1 && ndcMinX >= -1 && ndcMaxY <= 1 && ndcMinY >= -1) {
          const minX = (ndcMinX * 0.5 + 0.5) * screenWidth;
          const maxX = (ndcMaxX * 0.5 + 0.5) * screenWidth;
          const minY = (ndcMinY * 0.5 + 0.5) * screenHeight;
          const maxY = (ndcMaxY * 0.5 + 0.5) * screenHeight;

          tileMinX = Math.max(0, Math.floor(minX / tileSize));
          tileMaxX = Math.min(tilesX - 1, Math.floor(maxX / tileSize));
          tileMinY = Math.max(0, Math.floor(minY / tileSize));
          tileMaxY = Math.min(tilesY - 1, Math.floor(maxY / tileSize));

          if (tileMaxX < tileMinX || tileMaxY < tileMinY) {
            continue;
          }
        }
      }

      for (let ty = tileMinY; ty <= tileMaxY; ty++) {
        const rowBase = ty * tilesX;
        for (let tx = tileMinX; tx <= tileMaxX; tx++) {
          tileBits[(rowBase + tx) * LightTileCulling.MASK_TEXELS + wordOffset] |= bit;
        }
      }
    }

    this._pack(tileBits, tilesX, tilesY);
    this._packIndices(tileBits, tilesX, tilesY);
    // 灯数据纹理的上传统一走静态入口，纯前向路径也会调用它，保证三路径共用同一份数据。
    const upload = LightTileCulling._uploadLightData(camera, pointLights, spotLights);
    this.stats.packedLights = upload.packed;
    this.stats.truncatedLights = upload.truncated;

    // w 存「可被图块剔除的灯数」：shader 里灯序号 ≥ 它的灯跳过图块判定，始终参与。
    this._tileParams.set(tilesX, tilesY, tileSize, culledCount);
    this._tileOrigin.set(viewport.x, viewport.y);
    this._maskParams.set(LightTileCulling.MASK_TEXELS, tilesX, tilesY, 0);
    // 索引列表的尺寸在图块重建时才确定，这里拷一份给 shader
    this._listParams.set(
      this._indicesWidth,
      this._indicesHeight,
      LightTileCulling.LIST_SLOTS,
      culledCount
    );

    let bits = 0;
    const words = tiles * LightTileCulling.MASK_TEXELS;
    for (let t = 0; t < words; t++) {
      let word = tileBits[t];
      while (word) {
        word &= word - 1;
        bits++;
      }
    }
    this.stats.bits = bits;
    this.stats.averageLightsPerTile = tiles ? bits / tiles : 0;

    this._texture!.setPixelBuffer(this._data);
    return true;
  }

  /** 释放掩码纹理。 */
  destroy(): void {
    this._texture?.destroy();
    this._texture = null;
    this._indicesTexture?.destroy();
    this._indicesTexture = null;
    this._countTexture?.destroy();
    this._countTexture = null;
  }


  /**
   * 在图块数量变化时重建位域与纹理。
   * @returns 位域数组，长度 = 图块数 × {@link LightTileCulling.MASK_TEXELS}
   */
  private _resize(tilesX: number, tilesY: number): Uint32Array {
    const words = tilesX * tilesY * LightTileCulling.MASK_TEXELS;
    if (this._tileBits.length !== words) {
      this._tileBits = new Uint32Array(words);
    } else {
      this._tileBits.fill(0);
    }

    const width = tilesX * LightTileCulling.MASK_TEXELS;
    const height = tilesY;
    if (!this._texture || this._width !== width || this._height !== height) {
      this._texture?.destroy();
      const texture = new Texture2D(
        this._engine,
        width,
        height,
        TextureFormat.R8G8B8A8_UNorm,
        false,
        false,
        TextureUsage.Dynamic
      );
      texture.filterMode = TextureFilterMode.Point;
      texture.wrapModeU = TextureWrapMode.Clamp;
      texture.wrapModeV = TextureWrapMode.Clamp;
      texture.name = "LightTileMask";
      this._texture = texture;
      this._data = new Uint8Array(width * height * 4);
    }

    this._width = width;
    this._height = height;
    return this._tileBits;
  }

  /**
   * 把位域摊进纹理：一个图块占 {@link LightTileCulling.MASK_TEXELS} 个纹素，
   * 每个纹素 4 个通道承载 32 盏灯，通道 c 的第 b 位对应序号 `texel * 32 + c * 8 + b` 的灯。
   */
  private _pack(tileBits: Uint32Array, tilesX: number, tilesY: number): void {
    const data = this._data;
    const width = this._width;
    const maskTexels = LightTileCulling.MASK_TEXELS;
    data.fill(0);
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const wordBase = (ty * tilesX + tx) * maskTexels;
        for (let k = 0; k < maskTexels; k++) {
          const word = tileBits[wordBase + k];
          const offset = (ty * width + tx * maskTexels + k) * 4;
          data[offset] = word & 0xff;
          data[offset + 1] = (word >>> 8) & 0xff;
          data[offset + 2] = (word >>> 16) & 0xff;
          data[offset + 3] = (word >>> 24) & 0xff;
        }
      }
    }
  }

  /**
   * 把位掩码摊成灯索引列表：一个图块占 {@link LightTileCulling.LIST_SLOTS} 个连续纹素，
   * 按灯序号升序填，空槽写 0。单图块灯数超过槽位数时记为溢出并回退到位掩码。
   */
  private _packIndices(tileBits: Uint32Array, tilesX: number, tilesY: number): void {
    const slots = LightTileCulling.LIST_SLOTS;
    const maskTexels = LightTileCulling.MASK_TEXELS;
    this._resizeIndices(tilesX, tilesY);

    const indices = this._indicesData;
    const counts = this._countData;
    indices.fill(0);
    let maxLightsPerTile = 0;
    let overflowTiles = 0;

    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const wordBase = (ty * tilesX + tx) * maskTexels;
        const tileIndex = ty * tilesX + tx;
        let count = 0;
        let saturated = false;
        for (let k = 0; k < maskTexels && !saturated; k++) {
          let bits = tileBits[wordBase + k];
          while (bits) {
            // 取最低位，得到灯序号
            const lowest = bits & -bits;
            const lightIndex = 31 - Math.clz32(lowest) + k * 32;
            if (count < slots) {
              // 纹素值 = 灯序号 + 1，0 留给空槽
              indices[ty * this._indicesWidth + tx * slots + count] = lightIndex + 1;
              count++;
            } else {
              overflowTiles++;
              // 溢出时计数写满槽位，shader 侧据此判定该图块要走全灯循环
              count = slots;
              saturated = true;
              break;
            }
            bits ^= lowest;
          }
        }
        counts[tileIndex] = count;
        if (count > maxLightsPerTile) {
          maxLightsPerTile = count;
        }
      }
    }

    this.stats.maxLightsPerTile = maxLightsPerTile;
    this.stats.overflowTiles = overflowTiles;

    this._indicesTexture!.setPixelBuffer(indices);
    this._countTexture!.setPixelBuffer(counts);
  }

  /** 索引列表与计数纹理按图块规模重建，尺寸不变时复用。 */
  private _resizeIndices(tilesX: number, tilesY: number): void {
    const width = tilesX * LightTileCulling.LIST_SLOTS;
    const height = tilesY;
    if (this._indicesTexture && this._indicesWidth === width && this._indicesHeight === height) {
      return;
    }

    this._indicesTexture?.destroy();
    this._countTexture?.destroy();

    const indices = new Texture2D(this._engine, width, height, TextureFormat.R8_UNorm, false, false, TextureUsage.Dynamic);
    indices.filterMode = TextureFilterMode.Point;
    indices.wrapModeU = TextureWrapMode.Clamp;
    indices.wrapModeV = TextureWrapMode.Clamp;
    indices.name = "LightTileIndices";
    this._indicesTexture = indices;
    this._indicesData = new Uint8Array(width * height);

    const counts = new Texture2D(this._engine, tilesX, height, TextureFormat.R8_UNorm, false, false, TextureUsage.Dynamic);
    counts.filterMode = TextureFilterMode.Point;
    counts.wrapModeU = TextureWrapMode.Clamp;
    counts.wrapModeV = TextureWrapMode.Clamp;
    counts.name = "LightTileCounts";
    this._countTexture = counts;
    this._countData = new Uint8Array(tilesX * height);

    this._indicesWidth = width;
    this._indicesHeight = height;
  }
}
