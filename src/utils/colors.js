import {
  COLOR_PALETTE,
  COLOR_NAME_LOOKUP,
  COLOR_VALUE_LOOKUP,
} from "../constants/colorPalette.js";
import {
  DEFAULT_LANG,
  normalizeLang,
} from "../constants/lang.js";

const HEX_REGEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
// A capitalised word made only of a-f letters ("Bed", "Cafe", "Fade") is a
// name, not a code. Codes without "#" have digits or one case ("fff", "FFFFFF").
const HEX_LETTER_WORD = /^[A-F][a-f]+$/;

function isHexLetterWord(value) {
  return HEX_LETTER_WORD.test(value);
}

export function isHexColor(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return HEX_REGEX.test(trimmed) && !isHexLetterWord(trimmed);
}

function expandHex(hex) {
  if (!hex) return null;
  const cleaned = hex.replace("#", "").trim();
  if (cleaned.length === 3) {
    return cleaned
      .split("")
      .map((char) => char + char)
      .join("")
      .toUpperCase();
  }
  if (cleaned.length === 6) {
    return cleaned.toUpperCase();
  }
  return null;
}

export function normalizeColorValue(input) {
  if (input === undefined || input === null) return null;
  const value = String(input).trim();
  if (!value) return null;

  const paletteByName = COLOR_NAME_LOOKUP.get(value.toLowerCase());
  if (paletteByName) return paletteByName.value.toUpperCase();

  const paletteByValue = COLOR_VALUE_LOOKUP.get(value.toUpperCase());
  if (paletteByValue) return paletteByValue.value.toUpperCase();

  if (isHexColor(value)) {
    const expanded = expandHex(value);
    return expanded ? `#${expanded}` : null;
  }

  return value;
}

export function dedupeColors(list = []) {
  const seen = new Set();
  const result = [];
  list.forEach((item) => {
    const normalized = normalizeColorValue(item);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(normalized);
  });
  return result;
}

// ---------------------------------------------------------------------------
// Colour names
//
// A colour is stored as a hex code but is never shown as one. The text for a
// colour always comes from resolveColorName():
//   1. the palette name,
//   2. the name the admin gave a custom colour (global registry below),
//   3. the name of the nearest palette colour,
//   4. a plain word stored as the colour ("Bordo") as it is.
// Anything else that looks like a code falls back to a generic word.

const CUSTOM_COLOR_FALLBACK = Object.freeze({
  tr: "Özel renk",
  en: "Custom colour",
});

export const COLOR_NAME_MAX_LENGTH = 40;

// Shared through globalThis so each server bundle (API routes, pages) and the
// browser bundle keep a single registry.
const registryState = (globalThis.__ceplifeColorNames ||= {
  names: new Map(),
  version: 0,
  listeners: new Set(),
});

/** "#RRGGBB" for a 3/6-digit hex code (with or without "#"), else null. */
export function canonicalHexColor(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!isHexColor(trimmed)) return null;
  const expanded = expandHex(trimmed);
  return expanded ? `#${expanded}` : null;
}

function cleanName(value) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, COLOR_NAME_MAX_LENGTH);
}

/**
 * Replaces the global list of custom colour names.
 * @param {Array<{value:string, labels?:{tr?:string,en?:string}}>} list
 * @param {{silent?: boolean}} [options] silent: do not notify subscribers
 *   (used while rendering, where updating another component is not allowed).
 * @returns {boolean} true when the registry changed
 */
export function registerColorNames(list = [], { silent = false } = {}) {
  const next = new Map();
  (Array.isArray(list) ? list : []).forEach((entry) => {
    const hex = canonicalHexColor(entry?.value);
    if (!hex) return;
    const labels = {
      tr: cleanName(entry?.labels?.tr),
      en: cleanName(entry?.labels?.en),
    };
    if (!labels.tr && !labels.en) return;
    // A name must never be a code itself.
    if (looksLikeColorCode(labels.tr)) labels.tr = "";
    if (looksLikeColorCode(labels.en)) labels.en = "";
    if (!labels.tr && !labels.en) return;
    next.set(hex, labels);
  });

  const current = registryState.names;
  const same =
    current.size === next.size &&
    Array.from(next.entries()).every(([hex, labels]) => {
      const prev = current.get(hex);
      return prev && prev.tr === labels.tr && prev.en === labels.en;
    });
  if (same) return false;

  registryState.names = next;
  registryState.version += 1;
  if (!silent) notifyColorNames();
  return true;
}

/**
 * Tells subscribers to read the registry again, e.g. after a silent
 * registration during render. Subscribers using useColorNamesVersion only
 * re-render when the version moved since their last render.
 */
export function notifyColorNames() {
  registryState.listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // A broken subscriber must not stop the others.
    }
  });
}

/** The registered custom names as a list (for admin screens). */
export function getRegisteredColorNames() {
  return Array.from(registryState.names.entries()).map(([value, labels]) => ({
    value,
    labels: { ...labels },
  }));
}

/** Changes whenever the registry changes (for useSyncExternalStore). */
export function getColorNamesVersion() {
  return registryState.version;
}

export function subscribeColorNames(listener) {
  registryState.listeners.add(listener);
  return () => {
    registryState.listeners.delete(listener);
  };
}

function hexToRgb(hex) {
  const expanded = expandHex(hex);
  if (!expanded) return null;
  return [
    parseInt(expanded.slice(0, 2), 16),
    parseInt(expanded.slice(2, 4), 16),
    parseInt(expanded.slice(4, 6), 16),
  ];
}

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function rgbToHex([r, g, b]) {
  return `#${[r, g, b]
    .map((part) => clampByte(part).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

function hslToRgb(h, s, l) {
  const hue = (((h % 360) + 360) % 360) / 360;
  const sat = Math.max(0, Math.min(1, s));
  const light = Math.max(0, Math.min(1, l));
  if (sat === 0) return [light * 255, light * 255, light * 255];
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const channel = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [
    channel(hue + 1 / 3) * 255,
    channel(hue) * 255,
    channel(hue - 1 / 3) * 255,
  ];
}

const RGB_FUNC_REGEX =
  /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i;
const HSL_FUNC_REGEX =
  /^hsla?\(\s*([\d.]+)(?:deg)?\s*[, ]\s*([\d.]+)%\s*[, ]\s*([\d.]+)%\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i;
const HEX_ALPHA_REGEX = /^#?([0-9a-f]{4}|[0-9a-f]{8})$/i;

/**
 * Turns a colour code (hex, #RRGGBBAA, rgb(), hsl()) into "#RRGGBB".
 * Returns null for anything that is not a parsable code.
 */
export function colorCodeToHex(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isHexLetterWord(trimmed)) return null;
  const hex = canonicalHexColor(trimmed);
  if (hex) return hex;
  const withAlpha = trimmed.match(HEX_ALPHA_REGEX);
  if (withAlpha) {
    const digits = withAlpha[1];
    const rgb =
      digits.length === 4
        ? digits
            .slice(0, 3)
            .split("")
            .map((char) => char + char)
            .join("")
        : digits.slice(0, 6);
    return `#${rgb.toUpperCase()}`;
  }
  const rgb = trimmed.match(RGB_FUNC_REGEX);
  if (rgb) {
    return rgbToHex([Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]);
  }
  const hsl = trimmed.match(HSL_FUNC_REGEX);
  if (hsl) {
    return rgbToHex(
      hslToRgb(Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100)
    );
  }
  return null;
}

/** True for text that reads as a colour code rather than a name. */
export function looksLikeColorCode(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (colorCodeToHex(trimmed)) return true;
  if (trimmed.includes("#")) return true;
  if (/^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\s*\(/i.test(trimmed)) {
    return true;
  }
  // Bare hex digits with at least one number ("4d1821", "0f0f") are codes.
  return /^(0x)?[0-9a-f]{2,8}$/i.test(trimmed) && /\d/.test(trimmed);
}

// "Redmean" weighted RGB distance: a cheap approximation of how far apart
// two colours look.
function rgbDistance(a, b) {
  const meanRed = (a[0] + b[0]) / 2;
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return (
    (2 + meanRed / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - meanRed) / 256) * db * db
  );
}

const PALETTE_RGB = COLOR_PALETTE.map((entry) => ({
  entry,
  rgb: hexToRgb(entry.value),
}));

/** The palette entry closest to a colour code (null for anything else). */
export function findNearestPaletteColor(value) {
  const hex = colorCodeToHex(value);
  if (!hex) return null;
  const rgb = hexToRgb(hex);
  let best = null;
  let bestDistance = Infinity;
  PALETTE_RGB.forEach(({ entry, rgb: candidate }) => {
    const distance = rgbDistance(rgb, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = entry;
    }
  });
  return best;
}

function paletteLabel(entry, lang) {
  if (!entry) return "";
  const labels = entry.labels || {};
  return (
    labels[lang] ||
    labels[DEFAULT_LANG] ||
    labels.en ||
    entry.name ||
    ""
  );
}

function customLabel(labels, lang) {
  if (!labels) return "";
  return labels[lang] || labels[DEFAULT_LANG] || labels.tr || labels.en || "";
}

const EMPTY_RESULT = Object.freeze({
  label: "",
  source: "empty",
  hex: null,
  suggestedLabel: "",
});

/**
 * The display name of a colour. Never returns a colour code.
 * source: palette | custom (admin named it) | nearest (unnamed custom colour,
 * nearest palette name) | text (a stored word) | fallback (unusable code).
 * @returns {{label: string, source: string, hex: string|null, suggestedLabel: string}}
 */
export function resolveColorName(rawValue, lang = DEFAULT_LANG) {
  if (rawValue === undefined || rawValue === null) return { ...EMPTY_RESULT };
  const text = String(rawValue).trim();
  if (!text) return { ...EMPTY_RESULT };

  const normalizedLang = normalizeLang(lang);
  const fallbackWord =
    CUSTOM_COLOR_FALLBACK[normalizedLang] || CUSTOM_COLOR_FALLBACK.tr;

  const byName = COLOR_NAME_LOOKUP.get(text.toLowerCase());
  if (byName) {
    const label = paletteLabel(byName, normalizedLang);
    return {
      label,
      source: "palette",
      hex: byName.value.toUpperCase(),
      suggestedLabel: label,
    };
  }

  const hex = colorCodeToHex(text);
  if (hex) {
    const palette = COLOR_VALUE_LOOKUP.get(hex);
    if (palette) {
      const label = paletteLabel(palette, normalizedLang);
      return { label, source: "palette", hex, suggestedLabel: label };
    }
    const nearest = findNearestPaletteColor(hex);
    const suggestedLabel = paletteLabel(nearest, normalizedLang) || fallbackWord;
    const custom = customLabel(registryState.names.get(hex), normalizedLang);
    if (custom) {
      return { label: custom, source: "custom", hex, suggestedLabel };
    }
    return { label: suggestedLabel, source: "nearest", hex, suggestedLabel };
  }

  if (looksLikeColorCode(text)) {
    return {
      label: fallbackWord,
      source: "fallback",
      hex: null,
      suggestedLabel: fallbackWord,
    };
  }

  return { label: text, source: "text", hex: null, suggestedLabel: text };
}

export function getColorInfo(rawValue, lang = DEFAULT_LANG) {
  const normalized = normalizeColorValue(rawValue);
  const resolved = resolveColorName(rawValue, lang);
  const swatch = resolved.hex || (isHexColor(normalized) ? normalized : "");

  return {
    value: resolved.hex || normalized || null,
    label: resolved.label,
    swatch,
    isHex: isHexColor(swatch),
    source: resolved.source,
    suggestedLabel: resolved.suggestedLabel,
  };
}

export function colorListToInfo(list = [], lang = DEFAULT_LANG) {
  return dedupeColors(list).map((value) => getColorInfo(value, lang));
}

/** The text to show for a colour. Never a colour code. */
export function formatColorLabel(value, lang = DEFAULT_LANG) {
  return resolveColorName(value, lang).label;
}

/**
 * Variant text parts with the colour as a name: [colour, size, attribute].
 * Accepts `attribute` or `attributeValue`.
 */
export function formatVariantParts(variant, lang = DEFAULT_LANG) {
  if (!variant || typeof variant !== "object") return [];
  const clean = (value) =>
    value === undefined || value === null ? "" : String(value).trim();
  return [
    formatColorLabel(variant.color, lang),
    clean(variant.size),
    clean(variant.attribute ?? variant.attributeValue),
  ].filter(Boolean);
}

/** "Siyah / M / 128GB" style text with the colour as a name. */
export function formatVariantText(variant, separator = " / ", lang = DEFAULT_LANG) {
  return formatVariantParts(variant, lang).join(separator);
}

export { COLOR_PALETTE };
