// Mağazanın üst menüsü (duyuru bandı + header) sabit durduğu için tarayıcının
// scrollIntoView'u öğeyi bu menünün altına kaydırabilir. Bu yardımcılar
// sabit/yapışkan header'ın alt kenarını hesaba katarak kaydırır.

const DEFAULT_GAP = 16;

/**
 * Öğeyi göstermek için gereken yeni scrollY değerini döner; öğe header'ın
 * altında ve ekranın içinde tamamen görünüyorsa null döner.
 */
export function getRevealScrollTop({
  top,
  bottom,
  scrollY = 0,
  viewportHeight,
  headerBottom = 0,
  gap = DEFAULT_GAP,
  align = "start",
}) {
  const safeHeader = Math.max(0, Number(headerBottom) || 0);
  if (top >= safeHeader && bottom <= viewportHeight) return null;

  let offset = gap;
  if (align === "center") {
    const freeSpace = viewportHeight - safeHeader - (bottom - top);
    offset = Math.max(gap, freeSpace / 2);
  }
  return Math.max(0, Math.round(scrollY + top - safeHeader - offset));
}

/** Ekranın üstüne sabitlenmiş header'ların en alt kenarı (px). */
export function getFixedHeaderBottom() {
  if (typeof document === "undefined" || typeof window === "undefined") return 0;
  let maxBottom = 0;
  for (const el of document.querySelectorAll("header")) {
    const { position } = window.getComputedStyle(el);
    if (position !== "fixed" && position !== "sticky") continue;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0 || rect.top > window.innerHeight / 2) continue;
    maxBottom = Math.max(maxBottom, rect.bottom);
  }
  return maxBottom;
}

/**
 * Öğe header'ın altında kalıyorsa veya ekran dışındaysa onu header'ın hemen
 * altına (ya da kalan alanın ortasına) kaydırır. Kaydırma yaptıysa true döner.
 */
export function scrollIntoViewBelowHeader(node, { align = "start", gap } = {}) {
  if (!node || typeof window === "undefined") return false;
  const rect = node.getBoundingClientRect();
  const target = getRevealScrollTop({
    top: rect.top,
    bottom: rect.bottom,
    scrollY: window.scrollY,
    viewportHeight: window.innerHeight,
    headerBottom: getFixedHeaderBottom(),
    gap,
    align,
  });
  if (target === null) return false;
  window.scrollTo({ top: target, behavior: "smooth" });
  return true;
}
