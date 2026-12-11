import { Matrix, ShaderData, ShaderDataGroup, Vector4 } from "@galacean/engine";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import type { ResolvedUIMask } from "./ResolvedUIMask";

const rectProperties = ["renderElement_UIMaskRect0", "renderElement_UIMaskRect1", "renderElement_UIMaskRect2"];
const unfoldedIndices = new Uint8Array(rectProperties.length);

/** Per-chain reusable Shader uniform storage for UI mask clipping. */
export interface UIShaderMaskCache {
  readonly shaderData: ShaderData;
  readonly rectInverses: Matrix[];
  spriteInverse?: Matrix;
  readonly directions: Vector4;
  uploadedRectCount: number;
}

function clearShaderClip(cache?: UIShaderMaskCache): null {
  cache?.shaderData.setTexture("renderElement_UIMaskTexture", null);
  return null;
}

/** Prepare the compact uniforms and release the cached texture when the clip exceeds shader capacity. */
// 【Mask】 step 04a · 轴对齐 Inside 矩形直接 AABB 求交折叠成 1 槽；Shader 最多用 3 个矩形 + 1 个 Sprite 槽，超限时清空交 Stencil。
export function prepareUIMaskShaderData(
  planes: readonly ResolvedUIMask[],
  bounds: Vector4,
  vp: Matrix | null,
  cache?: UIShaderMaskCache
): UIShaderMaskCache | null {
  if (!planes.length || bounds.x > bounds.z || bounds.y > bounds.w) {
    return clearShaderClip(cache);
  }

  let sprite: ResolvedUIMask | null = null;
  let hasFolded = false;
  let foldL = -Infinity,
    foldB = -Infinity,
    foldR = Infinity,
    foldT = Infinity;
  let unfoldedCount = 0;

  for (let i = 0; i < planes.length; i++) {
    const plane = planes[i];
    if (plane.shape === UIMaskShape.Sprite) {
      if (sprite) {
        return clearShaderClip(cache);
      }
      sprite = plane;
    } else if (plane.axisAligned && !plane.outside) {
      const b = plane.bounds;
      foldL = Math.max(foldL, b.x);
      foldB = Math.max(foldB, b.y);
      foldR = Math.min(foldR, b.z);
      foldT = Math.min(foldT, b.w);
      hasFolded = true;
    } else {
      if (unfoldedCount === unfoldedIndices.length) {
        return clearShaderClip(cache);
      }
      unfoldedIndices[unfoldedCount++] = i;
    }
  }

  const rectCount = (hasFolded ? 1 : 0) + unfoldedCount;
  if (rectCount > rectProperties.length) {
    return clearShaderClip(cache);
  }
  const spriteInverse = sprite ? sprite.getInverse(vp) : null;
  if (sprite && !spriteInverse) {
    return clearShaderClip(cache);
  }
  for (let i = 0; i < unfoldedCount; i++) {
    if (!planes[unfoldedIndices[i]].getInverse(vp)) {
      return clearShaderClip(cache);
    }
  }

  cache ??= {
    shaderData: new ShaderData(ShaderDataGroup.RenderElement),
    rectInverses: [],
    directions: new Vector4(),
    uploadedRectCount: 0
  };
  const data = cache.shaderData;
  const dirs = cache.directions.set(0, 0, 0, sprite ? (sprite.outside ? -1 : 1) : 0);
  let slot = 0;
  if (hasFolded) {
    const invW = 1 / (foldR - foldL),
      invH = 1 / (foldT - foldB);
    const m = (cache.rectInverses[slot] ??= new Matrix());
    // prettier-ignore
    m.set(invW, 0, 0, 0, 0, invH, 0, 0, -foldL * invW, -foldB * invH, 1, 0, 0, 0, 0, 0);
    data.setMatrix(rectProperties[slot], m);
    dirs.x = 1;
    slot = 1;
  }
  for (let i = 0; i < unfoldedCount; i++) {
    const plane = planes[unfoldedIndices[i]];
    const m = (cache.rectInverses[slot] ??= new Matrix());
    m.copyFrom(plane.getInverse(vp)!);
    data.setMatrix(rectProperties[slot], m);
    const dir = plane.outside ? -1 : 1;
    if (slot === 0) dirs.x = dir;
    else if (slot === 1) dirs.y = dir;
    else dirs.z = dir;
    slot++;
  }
  for (let i = slot; i < cache.uploadedRectCount; i++) {
    data.setMatrix(rectProperties[i], null!);
  }
  cache.uploadedRectCount = slot;
  if (sprite) {
    const spriteData = sprite.sprite!;
    const inv = (cache.spriteInverse ??= new Matrix());
    inv.copyFrom(spriteInverse!);
    data.setMatrix("renderElement_UIMaskSprite", inv);
    data.setVector4("renderElement_UIMaskUV", spriteData.uv);
    data.setVector4("renderElement_UIMaskSampling", spriteData.sampling);
  }
  data.setTexture("renderElement_UIMaskTexture", sprite?.sprite?.texture ?? null);
  data.setVector4("renderElement_UIMaskDirections", dirs);
  return cache;
}
