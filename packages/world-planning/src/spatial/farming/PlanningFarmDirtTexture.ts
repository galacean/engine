import {
  AssetType,
  type Engine,
  KTX2TargetFormat,
  Texture2D,
  TextureFilterMode,
  TextureWrapMode
} from "@galacean/engine";

const dirtTextureUrl = new URL("../../assets/farm-land/dirt-flat-color-512.ktx2", import.meta.url);
const dirtTextureArrayUrl = new URL(dirtTextureUrl);
dirtTextureArrayUrl.searchParams.set("terrainFormat", "rgba8");

/** The two decoder configurations share encoded bytes and keep separate texture cache keys. */
export function registerPlanningFarmDirtTexturePrefetchAlias(assets: Map<string, Uint8Array>): void {
  const bytes = assets.get(dirtTextureUrl.href);
  if (bytes !== undefined && !assets.has(dirtTextureArrayUrl.href)) {
    assets.set(dirtTextureArrayUrl.href, bytes);
  }
}

/** Shared manor/natural-soil source. Arrays of distinct diffuse maps require an RGBA8 copy. */
export async function loadPlanningFarmDirtTexture(engine: Engine, forTextureArray = false): Promise<Texture2D> {
  const texture = await engine.resourceManager.load<Texture2D>({
    type: AssetType.KTX2,
    url: (forTextureArray ? dirtTextureArrayUrl : dirtTextureUrl).href,
    ...(forTextureArray ? { params: { priorityFormats: [KTX2TargetFormat.R8G8B8A8_UNorm] } } : {})
  });
  texture.filterMode = TextureFilterMode.Trilinear;
  texture.wrapModeU = texture.wrapModeV = TextureWrapMode.Repeat;
  texture.anisoLevel = 4;
  return texture;
}
