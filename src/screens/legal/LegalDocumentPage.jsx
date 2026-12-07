"use client";

// Genel (boş) şablon hâlindeki Ön Bilgilendirme Formu / Mesafeli Satış Sözleşmesi sayfası.
import { useMemo } from "react";
import BreadCrumb from "../../components/shop/BreadCrumb";
import LegalDocumentView from "../../components/legal/LegalDocumentView.jsx";
import { buildLegalDocument } from "../../server/legal/documents.js";

export default function LegalDocumentPage({ documentKey }) {
  const doc = useMemo(() => buildLegalDocument(documentKey), [documentKey]);

  return (
    <main className="store-page bg-surface-light/60">
      <section className="mx-auto max-w-[1400px] px-4 sm:px-6 pt-6">
        <BreadCrumb items={[{ label: "Ana Sayfa", to: "/" }, { label: doc.title }]} />
      </section>

      <section className="mx-auto max-w-[1400px] px-4 sm:px-6 pb-14">
        <div className="glass-surface rounded-2xl border border-border bg-white/90 p-8 sm:p-12 shadow-sm">
          <header className="text-center">
            <h1 className="font-serif text-4xl font-extrabold tracking-tight text-primary">
              {doc.title}
            </h1>
          </header>

          <div className="mt-10">
            <LegalDocumentView document={doc} />
          </div>

          <footer className="glass-surface-soft mt-10 rounded-2xl border border-border bg-contact-bg/70 p-6 text-sm text-secondary">
            Bu sayfada belgenin genel metni yer alır. Siparişinize ait alıcı,
            ürün ve fiyat bilgileriyle doldurulmuş hâli ödeme adımında
            onayınıza sunulur; üye girişi yaparak verdiğiniz siparişlerde
            Hesabım &gt; Siparişler bölümünden de görüntüleyebilirsiniz.
          </footer>
        </div>
      </section>
    </main>
  );
}
