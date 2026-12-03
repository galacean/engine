export type CaptureFormat = "reference" | "rgba8" | "ktx2" | "ktx2-all";

/** Format comparisons reload the captures, retaining the current view and controls. */
export function captureFormatControl(): CaptureFormat {
  const params = new URLSearchParams(location.search);
  const select = document.querySelector<HTMLSelectElement>("#capture-format")!;
  const requested = params.get("captureTextures");
  const format = requested === "reference" || requested === "rgba8" || requested === "ktx2-all" ? requested : "ktx2";
  select.value = format;
  const controls = Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#controls input, #controls select")
  );
  for (const control of controls) {
    if (control === select) continue;
    const saved = params.get(`preview.${control.id}`);
    if (saved === null) continue;
    if (control instanceof HTMLInputElement && control.type === "checkbox") control.checked = saved === "true";
    else if (control instanceof HTMLInputElement && control.type === "color") {
      if (/^#[0-9a-f]{6}$/i.test(saved)) control.value = saved;
    } else if (control instanceof HTMLSelectElement) {
      if (Array.from(control.options).some((option) => option.value === saved)) control.value = saved;
    } else if (Number.isFinite(Number(saved))) control.value = saved;
  }
  select.onchange = () => {
    const url = new URL(location.href);
    url.searchParams.set("captureTextures", select.value);
    for (const control of controls) {
      if (control === select) continue;
      url.searchParams.set(
        `preview.${control.id}`,
        control instanceof HTMLInputElement && control.type === "checkbox" ? String(control.checked) : control.value
      );
    }
    location.assign(url.href);
  };
  return format;
}
