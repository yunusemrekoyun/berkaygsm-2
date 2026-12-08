"use client";

import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import BreadCrumb from "../components/shop/BreadCrumb";
import { orderApi } from "../api/orders";
import { paymentReviewApi } from "../api/paymentReview";
import { useCart } from "../hooks/useCart.jsx";
import {
  getAccessToken,
  getUser,
  refreshAccessToken,
  hasAuthSession,
} from "../api/client";
import {
  formatOrderStatus,
  formatPaymentFailureMessage,
  formatPaymentStatus,
} from "../utils/paymentReviewReasons";
import { formatTRY } from "../utils/currency.js";

const POLL_INTERVAL_MS = 4000;
const POLL_MAX_ATTEMPTS = 15; // ~1 dakika
// Tarayıcıdan gelen "başarısız" bilgisi doğrulanmamıştır; sunucu ödemeyi
// sonradan onaylarsa sayfa birkaç sessiz kontrolle bunu yakalar.
const FAILED_RECHECK_ATTEMPTS = 3;

const KNOWN_STATES = new Set(["paid", "review", "pending", "failed"]);

function initialState(statusParam, hasRef) {
  if (KNOWN_STATES.has(statusParam)) return statusParam;
  if (statusParam === "success") return "paid";
  return hasRef ? "pending" : "paid";
}

export default function SuccessPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const ref = String(searchParams.get("ref") || "").trim();
  // Eski yönlendirmeler: yalnızca giriş yapmış kullanıcı için sipariş id'si.
  const legacyOrderId = String(searchParams.get("order") || "").trim();
  const statusParam = String(searchParams.get("status") || "")
    .trim()
    .toLowerCase();
  const reasonParam = String(searchParams.get("reason") || "").trim();
  const [paymentState, setPaymentState] = useState(() =>
    initialState(statusParam, Boolean(ref))
  );
  const [order, setOrder] = useState(null);
  const [isGuest, setIsGuest] = useState(!hasAuthSession());
  const [slow, setSlow] = useState(false);
  const { clearCart, clearCoupon } = useCart() || {};
  const hasSession = hasAuthSession();

  useEffect(() => {
    if (!ref && !legacyOrderId && !statusParam && !hasSession) {
      navigate(
        `/account?view=login&redirect=${encodeURIComponent("/checkout/success")}`,
        { replace: true }
      );
    }
  }, [hasSession, legacyOrderId, navigate, ref, statusParam]);

  // Ödeme durumunu referans ile sor; beklemedeyse bir süre tekrar dene.
  const failedSignal = statusParam === "failed";
  useEffect(() => {
    if (!ref) return undefined;
    let cancelled = false;
    let timer = null;
    let attempts = 0;

    const check = async () => {
      attempts += 1;
      try {
        const data = await paymentReviewApi.status(ref);
        if (cancelled) return;
        if (typeof data?.isGuest === "boolean") setIsGuest(data.isGuest);
        if (data?.order) setOrder(data.order);
        const next = KNOWN_STATES.has(data?.state) ? data.state : "pending";
        if (failedSignal) {
          // Yalnızca sunucu ödemeyi gördüyse "başarısız" ekranından çık.
          if (next === "paid" || next === "review") {
            setPaymentState(next);
            return;
          }
        } else {
          setPaymentState(next);
          if (next !== "pending") return;
        }
      } catch {
        if (cancelled) return;
      }
      if (failedSignal) {
        if (attempts < FAILED_RECHECK_ATTEMPTS) timer = setTimeout(check, POLL_INTERVAL_MS);
        return;
      }
      if (attempts >= POLL_MAX_ATTEMPTS) {
        setSlow(true);
        return;
      }
      timer = setTimeout(check, POLL_INTERVAL_MS);
    };

    check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [failedSignal, ref]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (ref || !legacyOrderId) return;
      let hasToken = Boolean(getAccessToken());
      if (!hasToken && getUser()) {
        hasToken = await refreshAccessToken();
      }
      if (!hasToken) return;
      try {
        const o = await orderApi.get(legacyOrderId);
        if (mounted && o) {
          setOrder(o);
          setPaymentState(
            String(o?.payment?.status || "").toLowerCase() === "failed" ? "failed" : "paid"
          );
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      mounted = false;
    };
  }, [legacyOrderId, ref]);

  const paymentFailed = paymentState === "failed";
  const paymentReview = paymentState === "review";
  const paymentPending = paymentState === "pending";
  const paymentPaid = paymentState === "paid";

  const heading = paymentFailed
    ? "Ödeme tamamlanamadı"
    : paymentReview
      ? "Ödemeniz kontrol ediliyor"
      : paymentPending
        ? "Ödemeniz işleniyor..."
        : "Teşekkürler!";
  const message = paymentFailed
    ? formatPaymentFailureMessage(reasonParam)
    : paymentReview
      ? "Ödemeniz kontrol ediliyor. Gerekirse sizinle iletişime geçeceğiz; tekrar ödeme yapmanıza gerek yok."
      : paymentPending
        ? slow
          ? "Ödemenizin onayı beklenenden uzun sürüyor. Onaylandığında siparişiniz oluşturulacak ve size e-posta ile bilgi vereceğiz. Tekrar ödeme yapmanıza gerek yok."
          : "Ödemenizin onayını bekliyoruz. Bu işlem birkaç saniye sürebilir, lütfen sayfayı kapatmayın."
        : isGuest
          ? "Siparişiniz başarıyla oluşturuldu. Sipariş özetini e-posta adresinize gönderdik."
          : "Siparişiniz başarıyla oluşturuldu.";

  // Ödeme onaylandığında sepeti bir kez temizle.
  const clearKey = ref || legacyOrderId;
  useEffect(() => {
    if (!paymentPaid || !clearKey) return;
    if (typeof window === "undefined") return;

    const handledKey = `checkout-success-cleared:${clearKey}`;
    try {
      if (window.sessionStorage.getItem(handledKey)) return;
    } catch {
      // ignore storage errors
    }

    clearCart?.();
    clearCoupon?.();

    try {
      window.sessionStorage.setItem(handledKey, "1");
    } catch {
      // ignore storage errors
    }
  }, [clearCart, clearCoupon, clearKey, paymentPaid]);

  const orderPaymentStatus = order?.paymentStatus ?? order?.payment?.status ?? null;

  return (
    <section className="store-page bg-surface-light/60">
      <div className="mx-auto max-w-[1400px] px-4 sm:px-6 py-6">
        <BreadCrumb
          items={[
            { label: "Ana Sayfa", to: "/" },
            { label: paymentPaid ? "Başarılı" : "Ödeme Sonucu" },
          ]}
        />
      </div>

      <div className="mx-auto max-w-xl px-4 sm:px-6 pb-16">
        <div className="glass-surface rounded-2xl border border-border bg-white p-6 text-center">
          <h1 className="text-2xl font-semibold text-primary">{heading}</h1>
          <p className="mt-2 text-secondary">{message}</p>

          {order && paymentPaid && (
            <div className="mt-4 text-left text-sm">
              <div className="font-medium text-primary">
                Sipariş #{order.orderNumber || order.id}
              </div>
              <div className="text-xs text-secondary">
                Durum: <span>{formatOrderStatus(order.status)}</span>
                {orderPaymentStatus && (
                  <>
                    {" "}
                    • Ödeme: <span>{formatPaymentStatus(orderPaymentStatus)}</span>
                  </>
                )}{" "}
                • {order.shippingName || "Kargo"}:{" "}
                {formatTRY(order.shipping)}
              </div>
              <ul className="mt-2 space-y-1">
                {(order.items || []).map((it, i) => (
                  <li key={i} className="flex justify-between">
                    <span className="text-primary truncate">
                      {it.name} × {it.qty}
                    </span>
                    <span className="text-secondary">
                      {formatTRY(it.lineTotal ?? it.unitPrice * it.qty)}
                    </span>
                  </li>
                ))}
              </ul>
              {Number(order.couponDiscount) > 0 && (
                <div className="mt-2 flex justify-between text-secondary">
                  <span>
                    Kupon indirimi{order.couponCode ? ` (${order.couponCode})` : ""}
                  </span>
                  <span>-{formatTRY(order.couponDiscount)}</span>
                </div>
              )}
              <div className="mt-3 border-t border-border pt-3 flex justify-between">
                <span className="text-primary font-semibold">Toplam</span>
                <span className="text-primary font-semibold">
                  {formatTRY(order.total)}
                </span>
              </div>
            </div>
          )}

          <div className="mt-6 flex justify-center gap-3">
            <Link
              to={paymentFailed ? "/checkout" : "/"}
              className="glass-chip rounded-full border border-border px-4 py-2 text-sm text-primary hover:bg-surface-hover"
            >
              {paymentFailed ? "Ödeme sayfasına dön" : "Alışverişe devam et"}
            </Link>
            <Link
              to={hasSession ? "/account?tab=Orders" : "/"}
              className="rounded-full bg-accent px-4 py-2 text-sm text-white hover:bg-accent-hover"
            >
              {hasSession ? "Siparişlerimi gör" : "Ana sayfaya dön"}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
