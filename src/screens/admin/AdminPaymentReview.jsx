"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShoppingCart, CheckCircle2 } from "lucide-react";
import { paymentReviewApi } from "../../api/paymentReview";
import AlertBanner from "../../components/ui/AlertBanner.jsx";
import LoadingOverlay from "../../components/ui/LoadingOverlay.jsx";
import { formatPaymentReviewReason } from "../../utils/paymentReviewReasons";

const money = (value) => {
  if (value === null || value === undefined) return "-";
  try {
    return new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY" }).format(
      Number(value || 0)
    );
  } catch {
    return `₺${Number(value || 0).toFixed(2)}`;
  }
};

const dateText = (value) => (value ? new Date(value).toLocaleString("tr-TR") : "-");

function parseError(error, fallback) {
  let message = error?.message || fallback;
  try {
    message = JSON.parse(error.message)?.message || message;
  } catch {
    // ignore non-json error body
  }
  return message || fallback;
}

function variantText(entry) {
  return [entry?.color, entry?.size, entry?.attribute].filter(Boolean).join(" / ");
}

const buttonClass =
  "inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border-admin)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--color-bg-hover)] disabled:opacity-60";

function NoteForm({ placeholder, busy, onSubmit, onCancel }) {
  const [note, setNote] = useState("");
  return (
    <form
      className="flex flex-wrap items-center justify-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(note.trim());
      }}
    >
      <input
        autoFocus
        className="w-48 rounded-full border border-[var(--color-border-admin)] bg-[var(--color-bg-admin)] px-3 py-1.5 text-xs outline-none"
        placeholder={placeholder}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <button type="submit" disabled={busy} className={buttonClass}>
        Kaydet
      </button>
      <button type="button" onClick={onCancel} className={buttonClass}>
        Vazgeç
      </button>
    </form>
  );
}

function CustomerCell({ customer }) {
  return (
    <div className="flex flex-col">
      <span className="font-medium text-[var(--color-text-admin)]">{customer?.fullName || "—"}</span>
      <span className="text-xs text-[var(--color-text-admin-muted)]">{customer?.email || "—"}</span>
      {customer?.phone ? (
        <span className="text-xs text-[var(--color-text-admin-muted)]">{customer.phone}</span>
      ) : null}
    </div>
  );
}

export default function AdminPaymentReview() {
  const [sessions, setSessions] = useState([]);
  const [waiting, setWaiting] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [noteFor, setNoteFor] = useState(null);

  const fetchAll = useCallback(async () => {
    const [sessionData, orderData] = await Promise.all([
      paymentReviewApi.listSessions(),
      paymentReviewApi.listFlaggedOrders(),
    ]);
    return {
      sessions: sessionData?.sessions || [],
      waiting: sessionData?.waiting || [],
      orders: orderData?.orders || [],
    };
  }, []);

  const apply = (data) => {
    setSessions(data.sessions);
    setWaiting(data.waiting);
    setOrders(data.orders);
  };

  const showLoadError = (error) =>
    setBanner({ variant: "danger", message: parseError(error, "Kayıtlar yüklenemedi") });

  const load = async () => {
    setLoading(true);
    try {
      apply(await fetchAll());
    } catch (error) {
      showLoadError(error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    fetchAll()
      .then((data) => active && apply(data))
      .catch((error) => active && showLoadError(error))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [fetchAll]);

  const run = async (id, work, successMessage) => {
    setBusyId(id);
    try {
      await work();
      setBanner({ variant: "success", message: successMessage });
      setNoteFor(null);
      await load();
    } catch (error) {
      setBanner({ variant: "danger", message: parseError(error, "İşlem tamamlanamadı") });
    } finally {
      setBusyId(null);
    }
  };

  const onConvert = (session) => {
    if (
      !window.confirm(
        `${money(session.paidAmount ?? session.total)} tutarındaki ödeme siparişe çevrilsin mi?`
      )
    ) {
      return;
    }
    run(
      session.id,
      async () => {
        try {
          await paymentReviewApi.convertSession(session.id);
        } catch (error) {
          // Paynet could not confirm the payment right now: convert only after
          // the admin says they checked it in the Paynet panel.
          if (error?.code !== "CONFIRMATION_REQUIRED") throw error;
          const confirmed = window.confirm(
            `${parseError(error, "Paynet ödemeyi şu anda doğrulayamadı.")}\n\nÖdemeyi Paynet panelinde gördünüz mü? Onaylarsanız sipariş oluşturulur.`
          );
          if (!confirmed) throw new Error("Siparişe çevirme iptal edildi.");
          await paymentReviewApi.convertSession(session.id, { force: true });
        }
      },
      "Ödeme siparişe çevrildi."
    );
  };

  const onResolveSession = (session, note) => {
    if (!note) {
      setBanner({ variant: "warning", message: "Lütfen kısa bir not yazın (ör. iade edildi)." });
      return;
    }
    run(
      session.id,
      () => paymentReviewApi.resolveSession(session.id, note),
      session.customer?.email
        ? "Kayıt çözüldü olarak işaretlendi. Müşteriye bilgilendirme e-postası gönderildi."
        : "Kayıt çözüldü olarak işaretlendi. Müşterinin e-postası olmadığı için kendisine ayrıca haber verin."
    );
  };

  const onResolveOrder = (order, note) =>
    run(
      order.id,
      () => paymentReviewApi.resolveFlaggedOrder(order.id, note),
      "Sipariş uyarısı kapatıldı."
    );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--color-text-admin)]">Ödeme İnceleme</h1>
          <p className="text-sm text-[var(--color-text-admin-muted)]">
            Otomatik siparişe çevrilmeyen ödemeleri ve kontrol edilmesi gereken siparişleri buradan
            yönetin.
          </p>
        </div>
        <button
          onClick={load}
          className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border-admin)] px-4 py-2 text-sm hover:bg-[var(--color-bg-hover)]"
        >
          <RefreshCw className="h-4 w-4" /> Yenile
        </button>
      </header>

      {banner && (
        <AlertBanner variant={banner.variant} message={banner.message} onClose={() => setBanner(null)} />
      )}

      <section className="relative rounded-3xl border border-[var(--color-border-admin)] bg-[var(--color-bg-card)]">
        <LoadingOverlay show={loading} />
        <div className="px-4 pt-4">
          <h2 className="text-base font-semibold text-[var(--color-text-admin)]">
            Kontrol bekleyen ödemeler
          </h2>
          <p className="text-xs text-[var(--color-text-admin-muted)]">
            Para alınmış olabilir ama sipariş oluşmadı. Siparişe çevirin ya da iade ettikten sonra
            çözüldü olarak işaretleyin.
          </p>
        </div>
        <div className="admin-table-container overflow-x-auto">
          <table className="admin-table min-w-full divide-y divide-[var(--color-border-admin)]/60 text-sm">
            <thead className="bg-[var(--color-bg-admin)]/60">
              <tr className="text-left text-[var(--color-text-admin-muted)]">
                <th className="px-4 py-3 font-medium">Referans</th>
                <th className="px-4 py-3 font-medium">Müşteri</th>
                <th className="px-4 py-3 font-medium">Tutar</th>
                <th className="px-4 py-3 font-medium">Sebep</th>
                <th className="px-4 py-3 font-medium">Zaman</th>
                <th className="px-4 py-3 font-medium text-right">İşlemler</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-admin)]/50">
              {!loading && sessions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm">
                    Kontrol bekleyen ödeme yok.
                  </td>
                </tr>
              ) : (
                sessions.map((session) => (
                  <tr key={session.id} className="hover:bg-[var(--color-bg-admin)]/40">
                    <td className="px-4 py-3 align-top" data-label="Referans">
                      <span className="font-semibold text-[var(--color-text-admin)]">
                        {session.referanceNo}
                      </span>
                      {session.providerXactId ? (
                        <div className="text-xs text-[var(--color-text-admin-muted)]">
                          Paynet: {session.providerXactId}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Müşteri">
                      <CustomerCell customer={session.customer} />
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Tutar">
                      <div>{session.orphan ? "-" : money(session.total)}</div>
                      {session.paidAmount !== null && session.paidAmount !== undefined ? (
                        <div className="text-xs text-[var(--color-text-admin-muted)]">
                          Ödenen: {money(session.paidAmount)}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Sebep">
                      {formatPaymentReviewReason(session.reasonCode)}
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Zaman">
                      {dateText(session.callbackAt || session.updatedAt)}
                    </td>
                    <td className="px-4 py-3 align-top text-right" data-label="İşlemler">
                      {noteFor === session.id ? (
                        <NoteForm
                          placeholder="Not (ör. iade edildi)"
                          busy={busyId === session.id}
                          onSubmit={(note) => onResolveSession(session, note)}
                          onCancel={() => setNoteFor(null)}
                        />
                      ) : (
                        <div className="flex flex-wrap justify-end gap-2">
                          {session.canConvert ? (
                            <button
                              type="button"
                              disabled={busyId === session.id}
                              onClick={() => onConvert(session)}
                              className={buttonClass}
                            >
                              <ShoppingCart className="h-3.5 w-3.5" /> Siparişe çevir
                            </button>
                          ) : null}
                          <button
                            type="button"
                            disabled={busyId === session.id}
                            onClick={() => setNoteFor(session.id)}
                            className={buttonClass}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Çözüldü olarak işaretle
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {waiting.length ? (
          <div className="border-t border-[var(--color-border-admin)]/60 px-4 py-3 text-xs text-[var(--color-text-admin-muted)]">
            Paynet onayı beklenen {waiting.length} ödeme var; sistem bunları otomatik olarak tekrar
            kontrol ediyor ({waiting.map((s) => s.referanceNo).join(", ")}).
          </div>
        ) : null}
      </section>

      <section className="rounded-3xl border border-[var(--color-border-admin)] bg-[var(--color-bg-card)]">
        <div className="px-4 pt-4">
          <h2 className="text-base font-semibold text-[var(--color-text-admin)]">
            Kontrol edilmesi gereken siparişler
          </h2>
          <p className="text-xs text-[var(--color-text-admin-muted)]">
            Ödemesi alınmış, otomatik oluşturulmuş ama stok eksiği, olası mükerrer ödeme veya limiti
            dolduğu için sayılamayan kupon kullanımı olan siparişler.
          </p>
        </div>
        <div className="admin-table-container overflow-x-auto">
          <table className="admin-table min-w-full divide-y divide-[var(--color-border-admin)]/60 text-sm">
            <thead className="bg-[var(--color-bg-admin)]/60">
              <tr className="text-left text-[var(--color-text-admin-muted)]">
                <th className="px-4 py-3 font-medium">Sipariş</th>
                <th className="px-4 py-3 font-medium">Müşteri</th>
                <th className="px-4 py-3 font-medium">Tutar</th>
                <th className="px-4 py-3 font-medium">Uyarı</th>
                <th className="px-4 py-3 font-medium">Tarih</th>
                <th className="px-4 py-3 font-medium text-right">İşlemler</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-admin)]/50">
              {!loading && orders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm">
                    Kontrol bekleyen sipariş yok.
                  </td>
                </tr>
              ) : (
                orders.map((order) => (
                  <tr key={order.id} className="hover:bg-[var(--color-bg-admin)]/40">
                    <td className="px-4 py-3 align-top font-semibold" data-label="Sipariş">
                      {order.orderNumber}
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Müşteri">
                      <CustomerCell customer={order.customer} />
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Tutar">
                      {money(order.total)}
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Uyarı">
                      <ul className="space-y-1">
                        {order.stockShortfall.map((entry, index) => (
                          <li key={index}>
                            Stok eksik: {entry.productName || "Ürün"}
                            {variantText(entry) ? ` (${variantText(entry)})` : ""} – {entry.missing} adet
                          </li>
                        ))}
                        {order.possibleDuplicatePayment ? (
                          <li>
                            Olası mükerrer ödeme
                            {order.duplicateOrderNumbers.length
                              ? ` (${order.duplicateOrderNumbers.join(", ")})`
                              : ""}
                          </li>
                        ) : null}
                        {order.couponNotConsumed ? (
                          <li>Kupon limiti dolu, kullanım sayılmadı: {order.couponNotConsumed}</li>
                        ) : null}
                      </ul>
                    </td>
                    <td className="px-4 py-3 align-top" data-label="Tarih">
                      {dateText(order.createdAt)}
                    </td>
                    <td className="px-4 py-3 align-top text-right" data-label="İşlemler">
                      {noteFor === order.id ? (
                        <NoteForm
                          placeholder="Not (isteğe bağlı)"
                          busy={busyId === order.id}
                          onSubmit={(note) => onResolveOrder(order, note)}
                          onCancel={() => setNoteFor(null)}
                        />
                      ) : (
                        <button
                          type="button"
                          disabled={busyId === order.id}
                          onClick={() => setNoteFor(order.id)}
                          className={buttonClass}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Çözüldü olarak işaretle
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
