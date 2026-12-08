import { useMemo, useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import {
  COLOR_NAME_MAX_LENGTH,
  COLOR_PALETTE,
  dedupeColors,
  getColorInfo,
  getRegisteredColorNames,
  looksLikeColorCode,
  normalizeColorValue,
} from "../../../utils/colors.js";
import { colorNamesApi } from "../../../api/colorNames.js";
import { getApiErrorMessage } from "../../../api/client.js";
import { useColorNamesVersion } from "../../../hooks/useColorNamesVersion.js";

const inputClass =
  "w-36 rounded-lg border border-[var(--color-border-admin)] bg-white px-2 py-1.5 text-xs text-[var(--color-text-admin)] outline-none focus:border-[var(--color-text-admin)]";

function registeredLabels(value) {
  const key = String(value || "").toUpperCase();
  return (
    getRegisteredColorNames().find((entry) => entry.value === key)?.labels || {
      tr: "",
      en: "",
    }
  );
}

function validateName(tr, en) {
  if (!tr.trim()) return "Türkçe renk adı zorunlu.";
  if (looksLikeColorCode(tr) || looksLikeColorCode(en)) {
    return "Renk adı bir renk kodu olamaz; Bordo, Buz Mavisi gibi bir ad yazın.";
  }
  return "";
}

/** Turkish (required) and English (optional) name inputs for a colour. */
function NameInputs({ tr, en, onChange, placeholder, disabled }) {
  return (
    <>
      <input
        type="text"
        value={tr}
        maxLength={COLOR_NAME_MAX_LENGTH}
        onChange={(event) => onChange({ tr: event.target.value, en })}
        placeholder={placeholder ? `Renk adı (ör. ${placeholder})` : "Renk adı"}
        disabled={disabled}
        className={inputClass}
        aria-label="Renk adı (Türkçe)"
      />
      <input
        type="text"
        value={en}
        maxLength={COLOR_NAME_MAX_LENGTH}
        onChange={(event) => onChange({ tr, en: event.target.value })}
        placeholder="İngilizce adı (isteğe bağlı)"
        disabled={disabled}
        className={inputClass}
        aria-label="Renk adı (İngilizce)"
      />
    </>
  );
}

export default function ColorSelector({
  values = [],
  onChange,
  disabled = false,
}) {
  // Re-render when a colour is named here or elsewhere.
  useColorNamesVersion();
  const [customColor, setCustomColor] = useState("#000000");
  const [customName, setCustomName] = useState({ tr: "", en: "" });
  const [customError, setCustomError] = useState("");
  const [saving, setSaving] = useState(false);
  // { value, tr, en, error } while a selected custom colour is being named.
  const [editing, setEditing] = useState(null);

  const normalizedValues = useMemo(() => dedupeColors(values), [values]);

  const selectedSet = useMemo(() => {
    const set = new Set();
    normalizedValues.forEach((value) => set.add(value.toLowerCase()));
    return set;
  }, [normalizedValues]);

  const customInfo = getColorInfo(customColor);
  const customIsPalette = customInfo.source === "palette";

  const emitChange = (nextValues) => {
    if (disabled) return;
    const unique = dedupeColors(nextValues);
    onChange?.(unique);
  };

  const handleTogglePalette = (colorValue) => {
    if (disabled) return;
    const normalized = normalizeColorValue(colorValue);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (selectedSet.has(key)) {
      emitChange(normalizedValues.filter((item) => item.toLowerCase() !== key));
    } else {
      emitChange([...normalizedValues, normalized]);
    }
  };

  const handleCustomColorChange = (value) => {
    setCustomColor(value);
    setCustomError("");
    // Prefill the name a colour already has.
    setCustomName({ ...registeredLabels(normalizeColorValue(value)) });
  };

  const handleAddCustom = async () => {
    if (disabled || saving) return;
    const normalized = normalizeColorValue(customColor);
    if (!normalized) return;
    if (customIsPalette) {
      emitChange([...normalizedValues, normalized]);
      return;
    }
    const tr = customName.tr.trim();
    const en = customName.en.trim();
    const error = validateName(tr, en);
    if (error) {
      setCustomError(error);
      return;
    }
    setSaving(true);
    try {
      await colorNamesApi.save({ value: normalized, labels: { tr, en } });
      emitChange([...normalizedValues, normalized]);
      setCustomName({ tr: "", en: "" });
      setCustomError("");
    } catch (err) {
      setCustomError(getApiErrorMessage(err, "Renk adı kaydedilemedi."));
    } finally {
      setSaving(false);
    }
  };

  const startEditing = (value, info) => {
    const labels = registeredLabels(value);
    setEditing({
      value,
      tr: labels.tr || (info.source === "nearest" ? "" : info.label),
      en: labels.en || "",
      placeholder: info.suggestedLabel,
      error: "",
    });
  };

  const handleSaveName = async () => {
    if (!editing || saving) return;
    const tr = editing.tr.trim();
    const en = editing.en.trim();
    const error = validateName(tr, en);
    if (error) {
      setEditing((prev) => ({ ...prev, error }));
      return;
    }
    setSaving(true);
    try {
      await colorNamesApi.save({ value: editing.value, labels: { tr, en } });
      setEditing(null);
    } catch (err) {
      setEditing((prev) =>
        prev ? { ...prev, error: getApiErrorMessage(err, "Renk adı kaydedilemedi.") } : prev
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = (value) => {
    if (disabled) return;
    const key = value.toLowerCase();
    if (editing?.value?.toLowerCase() === key) setEditing(null);
    emitChange(normalizedValues.filter((item) => item.toLowerCase() !== key));
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-5 gap-2">
        {COLOR_PALETTE.map((entry) => {
          const normalized = normalizeColorValue(entry.value);
          const active = selectedSet.has(normalized.toLowerCase());
          return (
            <button
              key={entry.value}
              type="button"
              disabled={disabled}
              onClick={() => handleTogglePalette(entry.value)}
              title={entry.labels?.tr || entry.name}
              className={[
                "group flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition",
                active
                  ? "border-[var(--color-text-admin)] bg-[var(--color-bg-admin)]/40 text-[var(--color-text-admin)]"
                  : "border-[var(--color-border-admin)] bg-[var(--color-bg-card)] text-[var(--color-text-admin)] hover:border-[var(--color-text-admin)]",
                disabled ? "opacity-60" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span
                className="grid h-6 w-6 place-items-center rounded-full border border-white/60 shadow-inner"
                style={{ background: entry.value }}
              >
                {active ? (
                  <Check className="h-3.5 w-3.5 text-white drop-shadow" />
                ) : null}
              </span>
              <span className="truncate">{entry.labels?.tr || entry.name}</span>
            </button>
          );
        })}
      </div>

      <div className="space-y-2 rounded-xl border border-dashed border-[var(--color-border-admin)] bg-[var(--color-bg-card)] px-3 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <input
              type="color"
              value={customColor}
              onChange={(event) => handleCustomColorChange(event.target.value)}
              disabled={disabled}
              className="h-9 w-9 cursor-pointer rounded-lg border border-[var(--color-border-admin)] bg-white p-0"
              title="Özel renk seç"
            />
            <div>
              <div className="text-xs font-semibold text-[var(--color-text-admin)]">
                Özel renk
              </div>
              <div className="text-[10px] text-[var(--color-text-admin-muted)]">
                {customIsPalette ? customInfo.label : "Ad verin"}
              </div>
            </div>
          </div>
          {!customIsPalette ? (
            <NameInputs
              tr={customName.tr}
              en={customName.en}
              placeholder={customInfo.suggestedLabel}
              disabled={disabled || saving}
              onChange={(next) => {
                setCustomName(next);
                setCustomError("");
              }}
            />
          ) : null}
          <button
            type="button"
            onClick={handleAddCustom}
            disabled={disabled || saving}
            className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border-admin)] px-4 py-1.5 text-xs font-semibold text-[var(--color-text-admin)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
          >
            {saving && !editing ? "Kaydediliyor..." : "Renk ekle"}
          </button>
        </div>
        {customError ? (
          <p className="text-[11px] text-red-600">{customError}</p>
        ) : (
          <p className="text-[11px] text-[var(--color-text-admin-muted)]">
            Özel renge müşterilerin göreceği bir ad verin; ad tüm ürünlerde kullanılır.
          </p>
        )}
      </div>

      {normalizedValues.length > 0 ? (
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-admin-muted)]">
            Seçilen renkler
          </div>
          <ul className="flex flex-wrap gap-2">
            {normalizedValues.map((value) => {
              const info = getColorInfo(value);
              const unnamed = info.source === "nearest";
              const renamable = unnamed || info.source === "custom";
              return (
                <li key={value}>
                  <span
                    className={[
                      "inline-flex items-center gap-2 rounded-full border bg-[var(--color-bg-card)] px-3 py-1.5 text-xs text-[var(--color-text-admin)]",
                      unnamed
                        ? "border-dashed border-amber-400"
                        : "border-[var(--color-border-admin)]",
                    ].join(" ")}
                  >
                    <span
                      className="h-4 w-4 rounded-full border border-white/80 shadow-inner"
                      style={{ background: info.swatch }}
                      aria-hidden="true"
                    />
                    <span>{info.label}</span>
                    {unnamed ? (
                      <span className="text-[10px] text-amber-700">(önerilen ad)</span>
                    ) : null}
                    {renamable && !disabled ? (
                      <button
                        type="button"
                        onClick={() => startEditing(value, info)}
                        className="inline-flex items-center gap-1 rounded-full p-0.5 text-[var(--color-text-admin-muted)] hover:text-[var(--color-text-admin)]"
                        aria-label={unnamed ? `Ad ver: ${info.label}` : `Yeniden adlandır: ${info.label}`}
                        title={unnamed ? "Ad ver" : "Yeniden adlandır"}
                      >
                        <Pencil className="h-3 w-3" />
                        {unnamed ? <span className="text-[10px]">Ad ver</span> : null}
                      </button>
                    ) : null}
                    {!disabled ? (
                      <button
                        type="button"
                        onClick={() => handleRemove(value)}
                        className="rounded-full p-0.5 text-[var(--color-text-admin-muted)] hover:text-[var(--color-text-admin)]"
                        aria-label={`Kaldır ${info.label}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>

          {editing ? (
            <div className="space-y-2 rounded-xl border border-[var(--color-border-admin)] bg-[var(--color-bg-card)] px-3 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <span
                  className="h-6 w-6 rounded-full border border-white/80 shadow-inner"
                  style={{ background: getColorInfo(editing.value).swatch }}
                  aria-hidden="true"
                />
                <NameInputs
                  tr={editing.tr}
                  en={editing.en}
                  placeholder={editing.placeholder}
                  disabled={saving}
                  onChange={(next) =>
                    setEditing((prev) => (prev ? { ...prev, ...next, error: "" } : prev))
                  }
                />
                <button
                  type="button"
                  onClick={handleSaveName}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-full bg-[var(--color-text-admin)] px-4 py-1.5 text-xs font-semibold text-[var(--color-bg-admin)] hover:opacity-90 disabled:opacity-60"
                >
                  {saving ? "Kaydediliyor..." : "Adı kaydet"}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border-admin)] px-4 py-1.5 text-xs font-semibold text-[var(--color-text-admin)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
                >
                  Vazgeç
                </button>
              </div>
              <p
                className={`text-[11px] ${
                  editing.error ? "text-red-600" : "text-[var(--color-text-admin-muted)]"
                }`}
              >
                {editing.error || "Bu ad, bu rengi kullanan tüm ürünlerde, siparişlerde ve belgelerde görünür."}
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-[var(--color-border-admin)]/60 bg-[var(--color-bg-card)] px-3 py-2 text-xs text-[var(--color-text-admin-muted)]">
          Henüz renk seçilmedi.
        </div>
      )}
    </div>
  );
}
