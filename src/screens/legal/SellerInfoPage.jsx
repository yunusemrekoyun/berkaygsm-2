"use client";

import BreadCrumb from "../../components/shop/BreadCrumb";
import { getSellerInfoRows } from "../../server/legal/seller.js";

export default function SellerInfoPage() {
  const rows = getSellerInfoRows();

  return (
    <main className="store-page bg-surface-light/60">
      <section className="mx-auto max-w-[1400px] px-4 sm:px-6 pt-6">
        <BreadCrumb
          items={[{ label: "Ana Sayfa", to: "/" }, { label: "Satıcı Bilgileri" }]}
        />
      </section>

      <section className="mx-auto max-w-[1400px] px-4 sm:px-6 pb-14">
        <div className="glass-surface rounded-2xl border border-border bg-white/90 p-8 sm:p-12 shadow-sm">
          <header className="text-center">
            <h1 className="font-serif text-4xl font-extrabold tracking-tight text-primary">
              Satıcı Bilgileri
            </h1>
            <p className="mt-3 text-secondary">
              6563 sayılı Elektronik Ticaretin Düzenlenmesi Hakkında Kanun
              kapsamında satıcıya ait bilgiler.
            </p>
          </header>

          <dl className="mx-auto mt-10 max-w-3xl divide-y divide-border/70 rounded-2xl border border-border bg-contact-bg/60">
            {rows.map(([label, value]) => (
              <div
                key={label}
                className="grid gap-1 px-5 py-3.5 sm:grid-cols-[200px_minmax(0,1fr)] sm:gap-6"
              >
                <dt className="font-medium text-primary">{label}</dt>
                <dd className="break-words text-secondary">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </main>
  );
}
