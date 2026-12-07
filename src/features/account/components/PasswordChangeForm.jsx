import { useState } from "react";
import { authApi } from "../../../api/auth.js";
import { extractErrorMessage } from "../helpers.js";
import {
  getPasswordPolicyHint,
  validatePasswordPolicy,
} from "../../../utils/passwordPolicy.js";

const inputClass =
  "w-full rounded-lg border border-border bg-contact-bg px-3 py-2 text-sm text-primary outline-none";

function PasswordField({ label, value, onChange, autoComplete, help, error }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-primary">{label}</span>
      <input
        type="password"
        className={inputClass}
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        required
      />
      {help && <span className="mt-1 block text-xs text-secondary">{help}</span>}
      {error && <span className="mt-1 block text-xs text-rose-600">{error}</span>}
    </label>
  );
}

export default function PasswordChangeForm() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldError, setFieldError] = useState({});
  const [message, setMessage] = useState(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setMessage(null);
    const policy = validatePasswordPolicy(newPassword);
    if (!policy.ok) {
      setFieldError({ newPassword: policy.message });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFieldError({ confirmPassword: "Şifreler eşleşmiyor." });
      return;
    }
    setFieldError({});
    setSaving(true);
    try {
      const data = await authApi.changePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setMessage({
        type: "success",
        text: data?.message || "Şifreniz güncellendi.",
      });
    } catch (error) {
      setMessage({ type: "error", text: extractErrorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-10 border-t border-border pt-8">
      <h3 className="text-lg font-semibold text-primary">Şifre değiştir</h3>
      <p className="mt-1 text-sm text-secondary">
        Şifreniz değiştiğinde diğer cihazlardaki oturumlarınız kapatılır.
      </p>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {message && (
          <div
            className={[
              "rounded-lg px-3 py-2 text-sm",
              message.type === "success"
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-rose-50 text-rose-700 border border-rose-200",
            ].join(" ")}
          >
            {message.text}
          </div>
        )}

        <PasswordField
          label="Mevcut şifre"
          value={currentPassword}
          onChange={setCurrentPassword}
          autoComplete="current-password"
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <PasswordField
            label="Yeni şifre"
            value={newPassword}
            onChange={setNewPassword}
            autoComplete="new-password"
            error={fieldError.newPassword}
          />
          <PasswordField
            label="Yeni şifre (Tekrar)"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            error={fieldError.confirmPassword}
          />
        </div>
        <p className="text-xs text-secondary">{getPasswordPolicyHint()}</p>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-60"
          >
            {saving ? "Kaydediliyor..." : "Şifreyi güncelle"}
          </button>
        </div>
      </form>
    </div>
  );
}
