const menu = document.querySelector(".rwn-page-menu");
const header = menu?.closest("header");
const compact = window.matchMedia("(max-width: 68rem)");
const hidden = () => !compact.matches && getComputedStyle(menu).display === "none";
const ownsFocus = () => menu.contains(document.activeElement);
const isControl = node => menu.contains(node) && node.closest("summary, a[href]")
  && !node.closest("dialog, [role=dialog], input, select, textarea, [contenteditable]");

function repairFocus() {
  if (!ownsFocus() && document.activeElement !== document.body) return;
  const target = [menu.querySelector("summary"), ...header.querySelectorAll("a")].find(node => {
    const { width, height, top, bottom } = node.getBoundingClientRect();
    return width && height && top >= 0 && bottom <= window.innerHeight && getComputedStyle(node).visibility !== "hidden";
  });
  target?.focus({ preventScroll: true });
}
function closeMenu() {
  const restore = ownsFocus();
  menu.removeAttribute("open");
  if (restore) repairFocus();
}
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !menu?.open || !isControl(event.target)) return;
  event.preventDefault();
  closeMenu();
});
document.addEventListener("click", ({ target }) => {
  if (menu?.open && (!menu.contains(target) || target.closest?.("a[href]"))) closeMenu();
});
header?.addEventListener("focusout", ({ target, relatedTarget }) => {
  if (relatedTarget) {
    if (menu.open && !menu.contains(relatedTarget) && !hidden()) menu.removeAttribute("open");
  } else if (document.hasFocus() && document.activeElement === document.body) {
    if ((isControl(target) && hidden()) || (target.matches(".rwn-site-nav a") && !target.offsetWidth)) repairFocus();
  }
});
window.addEventListener("resize", () => {
  if (menu && (menu.open || ownsFocus()) && hidden()) closeMenu();
}, { passive: true });
window.addEventListener("pageshow", event => {
  if (event.persisted && menu?.open) closeMenu();
});

if (header && "ResizeObserver" in window && !document.getElementById("root")) {
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--rwn-header-clearance", header.offsetHeight + 12 + "px");
  }).observe(header);
}
