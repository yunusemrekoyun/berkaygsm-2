"use client";

import ErrorScreen from "../../components/errors/ErrorScreen.jsx";

export default function AdminError({ error, reset }) {
  return (
    <ErrorScreen
      error={error}
      reset={reset}
      message="Yönetim paneli bu sayfayı şu anda yükleyemedi. Tekrar deneyin; sorun sürerse sayfayı yenileyin."
      homeHref="/admin"
      homeLabel="Panele dön"
      fullScreen
    />
  );
}
