// Keep the portfolio links available in the wordmark on every page.
const menu = document.querySelector<HTMLDetailsElement>(".site-menu")!;
document.addEventListener("click", (event) => {
  if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.open) {
    menu.open = false;
    menu.querySelector("summary")?.focus();
    event.preventDefault();
  }
});
export {};
