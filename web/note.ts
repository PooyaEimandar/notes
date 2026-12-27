export {};

// Keep the query, selected view and scroll position when returning to the archive.
const back = document.querySelector<HTMLAnchorElement>(".back")!;
if (document.referrer) {
  const from = new URL(document.referrer);
  if (from.origin === location.origin && from.pathname === document.documentElement.dataset.base) {
    back.href = from.href;
    if (from.searchParams.get("view") === "map" || from.searchParams.has("note")) back.textContent = "← Map";
    back.addEventListener("click", (event) => {
      if (history.length > 1 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        history.back();
      }
    });
  }
}

const sizeToggle = document.querySelector<HTMLButtonElement>("#size-toggle")!;
const sizes = document.querySelector<HTMLElement>("#text-sizes")!;
const slider = sizes.querySelector<HTMLInputElement>("#text-size")!;
const readout = sizes.querySelector("output")!;
const sizeKey = "notes:reading-size";
function applySize(): void {
  document.documentElement.style.setProperty("--reading-size", slider.valueAsNumber / 16 + "rem");
  slider.setAttribute("aria-valuetext", slider.value + " pixels");
  readout.value = slider.value + " px";
}
function showSizes(open: boolean): void {
  sizes.hidden = !open;
  sizeToggle.setAttribute("aria-expanded", String(open));
  if (open) slider.focus({ preventScroll: true });
}
try {
  slider.value = localStorage.getItem(sizeKey) ?? slider.defaultValue;
} catch { /* Storage is optional. */ }
applySize();
sizeToggle.hidden = false;
sizeToggle.addEventListener("click", () => showSizes(sizes.hidden));
slider.addEventListener("input", () => {
  applySize();
  try { localStorage.setItem(sizeKey, slider.value); } catch { /* The size still applies to this note. */ }
});
document.addEventListener("click", (event) => {
  if (!(event.target as Element).closest(".reading-tools")) showSizes(false);
});
document.addEventListener("keydown", (event) => {
  if (!sizes.hidden && event.key === "Escape") {
    showSizes(false);
    sizeToggle.focus();
  }
});
