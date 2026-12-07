"use client";

import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { authApi } from "../api/auth";
import { getApiErrorMessage } from "../api/client";
import {
  getPasswordPolicyHint,
  validatePasswordPolicy,
} from "../utils/passwordPolicy.js";

export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get("token") || "";
  const [pass, setPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [doneMessage, setDoneMessage] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    if (!pass || !confirmPass) return;
    const passwordCheck = validatePasswordPolicy(pass);
    if (!passwordCheck.ok) {
      setPasswordError(passwordCheck.message);
      return;
    }
    if (pass !== confirmPass) {
      setConfirmError("Şifreler eşleşmiyor.");
      return;
    }
    setError("");
    setLoading(true);
    try {
      const data = await authApi.resetPassword({ token, password: pass });
      setDoneMessage(
        data?.message ||
          "Şifreniz güncellendi. Yeni şifrenizle giriş yapabilirsiniz."
      );
      // Drop the used token from the address bar and history; the route
      // change also makes the layout re-read the (now cleared) session.
      navigate("/reset-password", { replace: true });
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="store-page bg-surface-light/60">
      <div className="mx-auto max-w-[1400px] px-4 sm:px-6 py-12">
        <div className="glass-surface mx-auto max-w-md rounded-2xl border border-border bg-white p-6 shadow-sm">
          <h1 className="text-center font-serif text-3xl font-extrabold text-primary">
            Yeni şifre belirle
          </h1>
          <p className="mt-2 text-center text-secondary">
            Hesabın için yeni bir şifre oluştur.
          </p>

          {!token && !doneMessage ? (
            <div className="glass-surface-soft mt-4 rounded-lg bg-surface-light p-3 text-sm text-accent">
              Şifre sıfırlama bağlantısı eksik veya hatalı. Lütfen e-postandaki bağlantıyı kullan ya da yeni bir bağlantı iste.
            </div>
          ) : null}

          {error && (
            <div className="glass-surface-soft mt-4 rounded-lg bg-surface-light p-3 text-sm text-accent">
              {error}
            </div>
          )}

          {doneMessage ? (
            <>
              <div className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">
                {doneMessage}
              </div>
              <Link
                to="/account?view=login"
                className="mt-6 block w-full rounded-full bg-accent px-5 py-3 text-center text-sm font-semibold text-white hover:bg-accent-hover"
              >
                Giriş yap
              </Link>
            </>
          ) : token ? (
            <form onSubmit={submit} className="mt-6 space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-primary">
                  Yeni şifre
                </label>
                <input
                  type="password"
                  value={pass}
                  onChange={(e) => {
                    const nextPass = e.target.value;
                    setPass(nextPass);
                    if (passwordError) {
                      const check = validatePasswordPolicy(nextPass);
                      setPasswordError(check.ok ? "" : check.message);
                    }
                    if (confirmPass) {
                      setConfirmError(nextPass === confirmPass ? "" : "Şifreler eşleşmiyor.");
                    }
                  }}
                  className="w-full rounded-lg border border-border bg-contact-bg px-3 py-2 text-primary outline-none placeholder:text-secondary/60"
                  autoComplete="new-password"
                  placeholder="Yeni şifrenizi girin"
                  required
                />
                <p className="mt-1 text-xs text-secondary">{getPasswordPolicyHint()}</p>
                {passwordError ? (
                  <p className="mt-1 text-xs text-rose-600">{passwordError}</p>
                ) : null}
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-primary">
                  Yeni şifre (Tekrar)
                </label>
                <input
                  type="password"
                  value={confirmPass}
                  onChange={(e) => {
                    const nextConfirm = e.target.value;
                    setConfirmPass(nextConfirm);
                    setConfirmError(pass === nextConfirm ? "" : "Şifreler eşleşmiyor.");
                  }}
                  className="w-full rounded-lg border border-border bg-contact-bg px-3 py-2 text-primary outline-none placeholder:text-secondary/60"
                  autoComplete="new-password"
                  placeholder="Yeni şifrenizi tekrar girin"
                  required
                />
                {confirmError ? (
                  <p className="mt-1 text-xs text-rose-600">{confirmError}</p>
                ) : null}
              </div>

              <button
                type="submit"
                disabled={loading}
                className="mt-2 w-full rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {loading ? "Kaydediliyor..." : "Şifreyi güncelle"}
              </button>
            </form>
          ) : null}

          {!doneMessage ? (
            <div className="mt-6 text-center text-sm">
              <Link
                to="/forgot-password"
                className="text-accent hover:text-accent-hover underline"
              >
                Yeni sıfırlama bağlantısı iste
              </Link>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
