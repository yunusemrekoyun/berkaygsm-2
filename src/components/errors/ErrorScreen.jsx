"use client";

import { useEffect } from "react";
import Link from "next/link";

/**
 * Branded error message used by the error boundaries (store, admin, global).
 * Same look as the 404 page. `fullScreen` is for boundaries that render
 * without the site header/footer around them.
 */
export default function ErrorScreen({
  error,
  reset,
  title = "Bir sorun oluştu",
  message = "Sayfa şu anda yüklenemedi. Birkaç saniye sonra tekrar deneyin.",
  homeHref = "/",
  homeLabel = "Ana sayfaya dön",
  fullScreen = false,
}) {
  useEffect(() => {
    if (error) console.error(error);
  }, [error]);

  return (
    <div
      className={`flex flex-col items-center justify-center bg-surface px-6 text-center ${
        fullScreen ? "min-h-screen py-20" : "min-h-[60vh] py-16"
      }`}
    >
      {fullScreen ? (
        <Link href="/" className="mb-10 inline-flex items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/ceplife-logo-cropped.png"
            alt="CepLife"
            width={520}
            height={250}
            className="h-10 w-auto max-w-[180px] object-contain sm:h-12 sm:max-w-[210px]"
          />
        </Link>
      ) : null}

      <h1 className="mb-3 text-2xl font-semibold text-primary sm:text-3xl">
        {title}
      </h1>
      <p className="mb-10 max-w-sm text-base leading-relaxed text-secondary">
        {message}
      </p>

      <div className="flex flex-wrap items-center justify-center gap-3">
        {typeof reset === "function" ? (
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-full bg-accent px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-accent-hover"
          >
            Tekrar dene
          </button>
        ) : null}
        <Link
          href={homeHref}
          className="rounded-full border border-border bg-white px-6 py-2.5 text-sm font-semibold text-primary shadow-sm transition hover:bg-surface-light"
        >
          {homeLabel}
        </Link>
      </div>
      {error?.digest ? (
        <p className="mt-8 text-xs text-secondary/70">
          Hata kodu: {error.digest}
        </p>
      ) : null}
    </div>
  );
}
