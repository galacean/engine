import { Color } from "@galacean/engine";
import {
  PLANT_BARK_VARIATIONS,
  PLANT_FOLIAGE_VARIATIONS,
  PLANT_TREE_SPECIES
} from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesCatalog";
import { varyPlantColor, vegetationColorVariation } from "@galacean/engine-vegetation/world/VegetationColorVariation";
import { WORLD_TEMPLATE_ART } from "@galacean/engine-world-planning/spatial/WorldTemplateArtDirection";

type Rgb = readonly [number, number, number];
export interface TreeColors {
  readonly foliage: Rgb;
  readonly bark: Rgb;
}

function toHex(rgb: Rgb) {
  return (
    "#" +
    rgb
      .map((v) =>
        Math.round(Math.min(1, Math.max(0, Color.linearToSRGBSpace(v))) * 255)
          .toString(16)
          .padStart(2, "0")
      )
      .join("")
  );
}

function fromHex(hex: string): Rgb {
  return [1, 3, 5].map((offset) =>
    Color.sRGBToLinearSpace(parseInt(hex.slice(offset, offset + 2), 16) / 255)
  ) as unknown as Rgb;
}

/** The lab uses production variation rules and palette swatches, with linear RGB shared by every representation. */
export function treeColorControls(assetId: string, source: TreeColors, changed: (colors: TreeColors) => void) {
  const preset = document.querySelector<HTMLSelectElement>("#color-preset")!;
  const seed = document.querySelector<HTMLInputElement>("#color-seed")!;
  const foliage = document.querySelector<HTMLInputElement>("#foliage-color")!;
  const bark = document.querySelector<HTMLInputElement>("#bark-color")!;
  const palette = WORLD_TEMPLATE_ART["oil-paint"].treeColorPalette!;
  palette.forEach((_, i) => preset.add(new Option(`Oil paint · swatch ${i + 1}`, `oil-paint-${i}`)));
  const savedPreset = new URLSearchParams(location.search).get("preview.color-preset");
  if (Array.from(preset.options).some((option) => option.value === savedPreset)) preset.value = savedPreset!;
  const speciesGroup = PLANT_TREE_SPECIES.find((entry) => entry.assetId === assetId)!.speciesGroup;
  let colors = source;

  function resolvePreset() {
    seed.disabled = preset.value !== "seeded";
    if (preset.value === "source") colors = source;
    else if (preset.value === "seeded") {
      const value = seed.valueAsNumber;
      if (!Number.isSafeInteger(value)) return;
      const region = { regionId: "single-tree", neighborRegionId: "single-tree", regionBlendWeight: 0 };
      const vary = (role: "foliage" | "bark") => {
        const rule = (role === "foliage" ? PLANT_FOLIAGE_VARIATIONS : PLANT_BARK_VARIATIONS).get(assetId);
        return varyPlantColor(
          source[role],
          rule && vegetationColorVariation(value, speciesGroup, "single-tree", region, rule, role)
        );
      };
      colors = { foliage: vary("foliage"), bark: vary("bark") };
    } else if (preset.value.startsWith("oil-paint-")) {
      colors = { foliage: palette[Number(preset.value.slice("oil-paint-".length))], bark: source.bark };
    } else colors = { foliage: fromHex(foliage.value), bark: fromHex(bark.value) };
    // Preserve exact linear preset values; color pickers are only their sRGB display.
    foliage.value = toHex(colors.foliage);
    bark.value = toHex(colors.bark);
  }
  preset.onchange = seed.oninput = () => {
    resolvePreset();
    changed(colors);
  };
  for (const [role, input] of [
    ["foliage", foliage],
    ["bark", bark]
  ] as const) {
    input.oninput = () => {
      preset.value = "custom";
      seed.disabled = true;
      colors = { ...colors, [role]: fromHex(input.value) };
      changed(colors);
    };
  }
  resolvePreset();
  return {
    get value() {
      return colors;
    }
  };
}
