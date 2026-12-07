// Small parsers for product form / query input (multipart fields arrive as
// strings, JSON strings or arrays).

export const isId = (s) => typeof s === "string" && /^[0-9a-fA-F]{24}$/.test(s);

// 🔁 ESKİ normalizeArray yerine biraz daha esnek hâli
// (virgül, ; ve satır sonuna göre böler)
export const normalizeArray = (v) => {
  if (Array.isArray(v)) {
    return v
      .map(String)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  if (typeof v === "string") {
    const trimmed = v.trim();

    // 1) JSON array olarak geldiyse: '["#000000","red"]'
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed
            .map(String)
            .map((s) => s.trim())
            .filter(Boolean);
        }
      } catch (_err) {
        // parse edemezsek normal yola düşsün
      }
    }

    // 2) klasik "kırmızı,mavi" formatı
    return trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return [];
};

export function parseBool(v, def = true) {
  if (v === undefined) return def;
  const s = String(v).trim().toLowerCase();
  return ["1", "true", "yes", "on"].includes(s);
}

// customAttribute arrives as an object or a JSON string; invalid JSON throws.
export function parseCustomAttributeInput(customAttribute) {
  const rawAttr =
    typeof customAttribute === "string"
      ? JSON.parse(customAttribute || "{}")
      : customAttribute || {};
  return {
    title: rawAttr.title ? String(rawAttr.title).trim() : "",
    values: normalizeArray(rawAttr.values),
    show: rawAttr.show === undefined ? false : !!rawAttr.show,
  };
}
