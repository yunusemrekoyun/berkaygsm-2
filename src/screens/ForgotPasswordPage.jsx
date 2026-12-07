"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import TurnstileWidget from "../components/ui/TurnstileWidget.jsx";
import { authApi } from "../api/auth";
import { getApiErrorMessage } from "../api/client";

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [sentMessage, setSentMessage] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetCounter, setCaptchaResetCounter] = useState(0);
  const captchaEnabled = Boolean(TURNSTILE_SITE_KEY);

  const submit = async (e) => {
    e.preventDefault();
    if (!email) return;
    if (captchaEnabled && !captchaToken) {
      setError("Lütfen doğrulama adımını tamamlayın.");
      return;
    }
    setError("");
    setLoading(true);
    try {
      const data = await authApi.forgotPassword({
        email,
        turnstileToken: captchaToken,
      });
      setSentMessage(
        data?.message ||
          "Bu e-posta adresiyle kayıtlı bir hesap varsa, şifre sıfırlama bağlantısını birkaç dakika içinde göndereceğiz."
      );
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setLoading(false);
      if (captchaEnabled) {
        setCaptchaToken("");
        setCaptchaResetCounter((prev) => prev + 1);
      }
    }
  };

  return (
    <section className="store-page bg-surface-light/60">
      <div className="mx-auto max-w-[1400px] px-4 sm:px-6 py-12">
        <div className="glass-surface mx-auto max-w-md rounded-2xl border border-border bg-white p-6 shadow-sm">
          <h1 className="text-center font-serif text-3xl font-extrabold text-primary">
            Şifremi unuttum
          </h1>
          <p className="mt-2 text-center text-secondary">
            Hesabına kayıtlı e-posta adresini yaz, sana şifreni yenilemen için bir bağlantı gönderelim.
          </p>

          {error && (
            <div className="glass-surface-soft mt-4 rounded-lg bg-surface-light p-3 text-sm text-accent">
              {error}
            </div>
          )}

          {sentMessage ? (
            <div className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">
              {sentMessage}
            </div>
          ) : (
            <form onSubmit={submit} className="mt-6 space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-primary">
                  E-posta
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-border bg-contact-bg px-3 py-2 text-primary outline-none placeholder:text-secondary/60"
                  placeholder="ornek@eposta.com"
                  autoComplete="email"
                  required
                />
              </div>

              {captchaEnabled ? (
                <TurnstileWidget
                  siteKey={TURNSTILE_SITE_KEY}
                  resetSignal={captchaResetCounter}
                  onTokenChange={(token) => {
                    setCaptchaToken(token);
                    if (error) setError("");
                  }}
                  onError={(message) => {
                    setCaptchaToken("");
                    setError(message);
                  }}
                />
              ) : null}

              <button
                type="submit"
                disabled={loading}
                className="mt-2 w-full rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {loading ? "Gönderiliyor..." : "Sıfırlama bağlantısı gönder"}
              </button>
            </form>
          )}

          <div className="mt-6 text-center text-sm">
            <span className="text-secondary">
              Şifreni hatırladın mı?{" "}
              <Link
                to="/account?view=login"
                className="text-accent hover:text-accent-hover underline"
              >
                Giriş yap
              </Link>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
