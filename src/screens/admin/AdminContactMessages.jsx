"use client";

import { useCallback, useEffect, useState } from "react";
import { Mail, MailOpen, Phone, RefreshCw, Search, Trash2 } from "lucide-react";
import { CONTACT_MESSAGES_CHANGED_EVENT, contactMessageApi } from "../../api/contact";
import AlertBanner from "../../components/ui/AlertBanner.jsx";
import LoadingOverlay from "../../components/ui/LoadingOverlay.jsx";
import { useConfirm } from "../../components/ui/ConfirmDialog.jsx";

const FILTERS = [
  { value: "all", label: "Tümü" },
  { value: "new", label: "Okunmamış" },
  { value: "resolved", label: "Okunmuş" },
];

const PAGE_SIZE = 20;

const buttonClass =
  "inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border-admin)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--color-bg-hover)] disabled:opacity-60";

const dateText = (value) =>
  value
    ? new Date(value).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" })
    : "-";

function notifyChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CONTACT_MESSAGES_CHANGED_EVENT));
  }
}

export default function AdminContactMessages() {
  const confirm = useConfirm();
  const [messages, setMessages] = useState([]);
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0, pages: 1 });
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [banner, setBanner] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await contactMessageApi.adminList({
        status,
        search: appliedSearch,
        page,
        limit: PAGE_SIZE,
      });
      setMessages(Array.isArray(data?.messages) ? data.messages : []);
      setPagination(data?.pagination || { total: 0, pages: 1 });
      setUnreadCount(Number(data?.unreadCount || 0) || 0);
    } catch (error) {
      setBanner({ variant: "danger", message: error?.message || "Mesajlar yüklenemedi" });
    } finally {
      setLoading(false);
    }
  }, [status, appliedSearch, page]);

  useEffect(() => {
    load();
  }, [load]);

  const setRead = async (message, read, { silent = false } = {}) => {
    setBusyId(message.id);
    try {
      await contactMessageApi.adminSetRead(message.id, read);
      const nextStatus = read ? "resolved" : "new";
      setMessages((prev) =>
        prev.map((item) => (item.id === message.id ? { ...item, status: nextStatus } : item))
      );
      setUnreadCount((count) => Math.max(0, count + (read ? -1 : 1)));
      notifyChanged();
      if (!silent) {
        setBanner({
          variant: "success",
          message: read ? "Mesaj okundu olarak işaretlendi" : "Mesaj okunmadı olarak işaretlendi",
        });
      }
    } catch (error) {
      setBanner({ variant: "danger", message: error?.message || "Mesaj güncellenemedi" });
    } finally {
      setBusyId(null);
    }
  };

  const toggleOpen = (message) => {
    const opening = openId !== message.id;
    setOpenId(opening ? message.id : null);
    if (opening && message.status === "new") {
      setRead(message, true, { silent: true });
    }
  };

  const remove = async (message) => {
    const ok = await confirm({
      title: "Mesajı sil",
      description: `${message.name || message.email} tarafından gönderilen mesaj silinsin mi? Bu işlem geri alınamaz.`,
      confirmText: "Sil",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(message.id);
    try {
      await contactMessageApi.adminRemove(message.id);
      setBanner({ variant: "success", message: "Mesaj silindi" });
      notifyChanged();
      if (messages.length === 1 && page > 1) setPage(page - 1);
      else await load();
    } catch (error) {
      setBanner({ variant: "danger", message: error?.message || "Mesaj silinemedi" });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--color-text-admin)]">
            İletişim Mesajları
          </h1>
          <p className="text-sm text-[var(--color-text-admin-muted)]">
            İletişim formundan gelen mesajlar. Okunmamış: {unreadCount}
          </p>
        </div>
        <button type="button" onClick={load} className={buttonClass}>
          <RefreshCw className="h-4 w-4" /> Yenile
        </button>
      </header>

      {banner && (
        <AlertBanner
          variant={banner.variant}
          message={banner.message}
          onClose={() => setBanner(null)}
        />
      )}

      <section className="rounded-3xl border border-[var(--color-border-admin)] bg-[var(--color-bg-card)] p-4">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedSearch(search.trim());
          }}
          className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto] md:items-center"
        >
          <div className="flex items-center gap-2 rounded-full border border-[var(--color-border-admin)] bg-[var(--color-bg-admin)] px-3 py-1.5">
            <Search className="h-4 w-4 text-[var(--color-text-admin-muted)]" />
            <input
              className="w-full border-0 bg-transparent text-sm outline-none"
              placeholder="Ad, e-posta, konu veya mesajda ara"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
            <select
              className="w-full rounded-full border border-[var(--color-border-admin)] bg-[var(--color-bg-admin)] px-3 py-1.5 text-sm sm:w-auto"
              value={status}
              onChange={(event) => {
                setPage(1);
                setStatus(event.target.value);
              }}
            >
              {FILTERS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[var(--color-text-admin)] px-4 py-2 text-sm font-semibold text-[var(--color-bg-admin)] hover:opacity-90 sm:w-auto"
            >
              <Search className="h-4 w-4" /> Ara
            </button>
          </div>
        </form>
      </section>

      <section className="relative rounded-3xl border border-[var(--color-border-admin)] bg-[var(--color-bg-card)]">
        <LoadingOverlay show={loading} />
        {!loading && messages.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-[var(--color-text-admin-muted)]">
            Mesaj bulunamadı.
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-border-admin)]/50">
            {messages.map((message) => {
              const unread = message.status === "new";
              const open = openId === message.id;
              return (
                <li key={message.id} className="px-4 py-3">
                  <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <button
                      type="button"
                      onClick={() => toggleOpen(message)}
                      className="min-w-0 flex-1 text-left"
                      aria-expanded={open}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        {unread ? (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-accent)]" aria-label="Okunmamış" />
                        ) : null}
                        <span
                          className={`text-sm text-[var(--color-text-admin)] ${unread ? "font-semibold" : "font-medium"}`}
                        >
                          {message.subject || "(Konu yok)"}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-[var(--color-text-admin-muted)]">
                        {message.name} · {message.email} · {dateText(message.createdAt)}
                      </div>
                      {!open ? (
                        <p className="mt-1 line-clamp-1 text-xs text-[var(--color-text-admin-muted)]">
                          {message.message}
                        </p>
                      ) : null}
                    </button>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === message.id}
                        onClick={() => setRead(message, unread)}
                        className={buttonClass}
                      >
                        {unread ? <MailOpen className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}
                        {unread ? "Okundu yap" : "Okunmadı yap"}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === message.id}
                        onClick={() => remove(message)}
                        className={`${buttonClass} text-rose-600`}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Sil
                      </button>
                    </div>
                  </div>
                  {open ? (
                    <div className="mt-3 space-y-2 rounded-2xl border border-[var(--color-border-admin)]/60 bg-[var(--color-bg-admin)]/40 p-4 text-sm text-[var(--color-text-admin)]">
                      <p className="whitespace-pre-wrap break-words">{message.message}</p>
                      <div className="flex flex-wrap gap-3 pt-1 text-xs">
                        <a
                          href={`mailto:${message.email}?subject=${encodeURIComponent(`Re: ${message.subject || ""}`)}`}
                          className="inline-flex items-center gap-1 underline"
                        >
                          <Mail className="h-3.5 w-3.5" /> Yanıtla
                        </a>
                        {message.phone ? (
                          <a href={`tel:${message.phone}`} className="inline-flex items-center gap-1 underline">
                            <Phone className="h-3.5 w-3.5" /> {message.phone}
                          </a>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <footer className="flex flex-col gap-3 border-t border-[var(--color-border-admin)]/60 px-4 py-3 text-sm text-[var(--color-text-admin-muted)] sm:flex-row sm:items-center sm:justify-between">
          <span>Toplam {pagination.total || 0} mesaj</span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              className="rounded-full border border-[var(--color-border-admin)] px-3 py-1.5 text-xs hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
            >
              Önceki
            </button>
            <span>
              Sayfa {page} / {pagination.pages || 1}
            </span>
            <button
              type="button"
              disabled={page >= (pagination.pages || 1) || loading}
              onClick={() => setPage((current) => current + 1)}
              className="rounded-full border border-[var(--color-border-admin)] px-3 py-1.5 text-xs hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
            >
              Sonraki
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
