// The share buttons on a note. They use the device's share sheet where there is
// one, and copy the link otherwise.

export {};

const COPIED_MS = 2000;

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-share]")) {
  const label = button.textContent ?? "Share";
  button.hidden = false;
  button.addEventListener("click", async () => {
    const title = button.dataset.title ?? document.title;
    const url = button.dataset.share || location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      button.textContent = "Link copied";
    } catch (error) {
      // Closing the share sheet is not a failure.
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      button.textContent = "Copy failed";
    }
    window.setTimeout(() => {
      button.textContent = label;
    }, COPIED_MS);
  });
}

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
const sizeKey = "notes:reading-size";
function setSize(size: string): void {
  if (!["16", "18", "20"].includes(size)) return;
  document.documentElement.style.setProperty("--reading-size", Number(size) / 16 + "rem");
  for (const button of sizes.querySelectorAll<HTMLButtonElement>("[data-size]")) {
    button.setAttribute("aria-pressed", String(button.dataset.size === size));
  }
}
function showSizes(open: boolean): void {
  sizes.hidden = !open;
  sizeToggle.setAttribute("aria-expanded", String(open));
}
try { setSize(localStorage.getItem(sizeKey) ?? "18"); } catch { /* Storage is optional. */ }
sizeToggle.hidden = false;
sizeToggle.addEventListener("click", () => showSizes(sizes.hidden));
sizes.addEventListener("click", (event) => {
  const size = (event.target as HTMLElement).dataset.size;
  if (!size) return;
  setSize(size);
  try { localStorage.setItem(sizeKey, size); } catch { /* The size still applies to this note. */ }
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
