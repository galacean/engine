import type { RuntimeProjectEdit } from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import type { WaterMaterialFile } from "@galacean/engine-water/water/native/WaterMaterial";
import {
  buildOilPaintLakeMaterialFile,
  isUnmodifiedStockLakeMaterialFile,
  OIL_PAINT_DEFAULT_LAKE_MATERIAL_PATH
} from "@galacean/engine-world-planning/spatial/oil-paint/OilPaintWaterTextures";

export const STOCK_LAKE_MATERIAL_PATH = "Water/Materials/lake.mat";

function readLakeMaterial(draft: RuntimeProjectEdit): WaterMaterialFile | undefined {
  const text = draft.lookupTextAsset(STOCK_LAKE_MATERIAL_PATH)?.text;
  if (text === undefined) return;
  try {
    const file = JSON.parse(text) as WaterMaterialFile;
    if (file?.shaderData && Object.keys(file.shaderData).length) return file;
  } catch {
    // Unreadable content gives no evidence that an authored binding is safe to replace.
  }
}

/** The stock path may be overridden by a published project. Only the current draft can prove ownership. */
export function planningLakeMaterial(draft: RuntimeProjectEdit) {
  const file = readLakeMaterial(draft);
  const state = !file ? "unknown" : isUnmodifiedStockLakeMaterialFile(file) ? "stock" : "custom";
  return {
    file,
    canReplace(reference: string | undefined) {
      return reference === undefined || (reference === STOCK_LAKE_MATERIAL_PATH && state === "stock");
    },
    ensureOilPaintDefault() {
      const path = OIL_PAINT_DEFAULT_LAKE_MATERIAL_PATH;
      if (draft.lookupTextAsset(path)) return true;
      if (!file) return false;
      const content = buildOilPaintLakeMaterialFile(file, "oil-paint lake", undefined, 1.35);
      draft.create({ virtualPath: path, path, type: "Material" }, JSON.stringify(content));
      return true;
    }
  };
}
