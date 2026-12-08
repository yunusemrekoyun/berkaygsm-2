import { useState } from "react";
import { Link } from "react-router-dom";
import TurnstileWidget from "../ui/TurnstileWidget.jsx";
import {
  formatTrPhoneForInput,
  formatTrPhoneForSubmit,
} from "../../utils/phoneMask.js";
import {
  getPasswordPolicyHint,
  validatePasswordPolicy,
} from "../../utils/passwordPolicy.js";
import { hasFirstAndLastName } from "../../utils/fullName.js";

const TURNSTILE_SITE_KEY =
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";

export const AGREEMENT_REQUIRED_MESSAGE =
  "Devam etmek için Kullanım Koşulları’nı kabul etmeniz ve Aydınlatma Metni’ni okuduğunuzu onaylamanız gerekiyor.";

export default function RegisterForm({ onSubmit, loadingText = "Yükleniyor..." }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [phone, setPhone] = useState("");
  const [agree, setAgree] = useState(false);
  const [agreeError, setAgreeError] = useState("");
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [maintenanceAnnouncementsEnabled, setMaintenanceAnnouncementsEnabled] =
    useState(false);
  const [loading, setLoading] = useState(false);
  const [nameError, setNameError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaError, setCaptchaError] = useState("");
  const [captchaResetCounter, setCaptchaResetCounter] = useState(0);
  const captchaEnabled = Boolean(TURNSTILE_SITE_KEY);

  const submit = async (e) => {
    e.preventDefault();
    if (!name || !email || !pass || !confirmPass) return;
    if (!hasFirstAndLastName(name)) {
      setNameError("Lütfen ad ve soyadınızı girin.");
      return;
    }
    if (!agree) {
      setAgreeError(AGREEMENT_REQUIRED_MESSAGE);
      return;
    }

    if (pass !== confirmPass) {
      setConfirmError("Şifreler eşleşmiyor.");
      return;
    }
    setConfirmError("");

    const passwordCheck = validatePasswordPolicy(pass);
    if (!passwordCheck.ok) {
      setPasswordError(passwordCheck.message);
      return;
    }
    if (captchaEnabled && !captchaToken) {
      setCaptchaError("Lütfen doğrulama adımını tamamlayın.");
      return;
    }
    setLoading(true);
    try {
      await onSubmit?.({
        name,
        email,
        pass,
        phone: formatTrPhoneForSubmit(phone),
        maintenanceAnnouncementsEnabled,
        termsAccepted: true,
        privacyNoticeAcknowledged: true,
        marketingConsent,
        turnstileToken: captchaToken,
      });
    } finally {
      setLoading(false);
      if (captchaEnabled) {
        setCaptchaToken("");
        setCaptchaResetCounter((prev) => prev + 1);
      }
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="mb-1 block text-sm font-medium text-primary">
          Ad Soyad
        </label>
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (nameError) setNameError("");
          }}
          className="w-full rounded-lg border border-border bg-contact-bg px-3 py-2 text-primary outline-none placeholder:text-secondary/60"
          placeholder="Ayla Yılmaz"
          aria-invalid={nameError ? "true" : undefined}
          required
        />
        {nameError ? (
          <p className="mt-1 text-xs text-rose-600">{nameError}</p>
        ) : null}
      </div>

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
          required
        />
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium text-primary">
          Telefon
        </label>
        <input
          value={phone}
          onChange={(e) => setPhone(formatTrPhoneForInput(e.target.value))}
          className="w-full rounded-lg border border-border bg-contact-bg px-3 py-2 text-primary outline-none placeholder:text-secondary/60"
          inputMode="numeric"
          autoComplete="tel"
          placeholder="+90 5xx xxx xx xx"
        />
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium text-primary">
          Şifre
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
          placeholder="Şifrenizi girin"
          required
        />
        <p className="mt-1 text-xs text-secondary">{getPasswordPolicyHint()}</p>
        {passwordError ? (
          <p className="mt-1 text-xs text-rose-600">{passwordError}</p>
        ) : null}
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium text-primary">
          Şifre (Tekrar)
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
          placeholder="Şifrenizi tekrar girin"
          required
        />
        {confirmError ? (
          <p className="mt-1 text-xs text-rose-600">{confirmError}</p>
        ) : null}
      </div>

      <div>
        <label className="flex items-start gap-2 text-sm text-secondary">
          <input
            type="checkbox"
            checked={agree}
            onChange={(e) => {
              setAgree(e.target.checked);
              if (e.target.checked) setAgreeError("");
            }}
            className="mt-1"
            aria-invalid={agreeError ? "true" : undefined}
          />
          <span>
            <Link
              to="/terms"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline hover:text-accent-hover"
            >
              Kullanım Koşulları
            </Link>
            ’nı kabul ediyorum ve{" "}
            <Link
              to="/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline hover:text-accent-hover"
            >
              Aydınlatma Metni
            </Link>
            ’ni okudum.
          </span>
        </label>
        {agreeError ? (
          <p className="mt-1 text-xs text-rose-600">{agreeError}</p>
        ) : null}
      </div>

      <label className="flex items-start gap-2 text-sm text-secondary">
        <input
          type="checkbox"
          checked={marketingConsent}
          onChange={(e) => setMarketingConsent(e.target.checked)}
          className="mt-1"
        />
        Kampanya ve fırsatlardan e-posta ile haberdar olmak için ticari
        elektronik ileti almayı kabul ediyorum. (İsteğe bağlı)
      </label>

      <label className="flex items-start gap-2 text-sm text-secondary">
        <input
          type="checkbox"
          checked={maintenanceAnnouncementsEnabled}
          onChange={(e) => setMaintenanceAnnouncementsEnabled(e.target.checked)}
          className="mt-1"
        />
        Bakım ve site durumu duyurularından haberdar olmak istiyorum.
      </label>

      {captchaEnabled ? (
        <TurnstileWidget
          siteKey={TURNSTILE_SITE_KEY}
          resetSignal={captchaResetCounter}
          onTokenChange={(token) => {
            setCaptchaToken(token);
            if (captchaError) setCaptchaError("");
          }}
          onError={(message) => {
            setCaptchaToken("");
            setCaptchaError(message);
          }}
        />
      ) : null}

      {captchaError ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          {captchaError}
        </div>
      ) : null}

      <button
        type="submit"
        disabled={loading}
        className="mt-2 w-full rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
      >
        {loading ? loadingText : "Hesap oluştur"}
      </button>
    </form>
  );
}
