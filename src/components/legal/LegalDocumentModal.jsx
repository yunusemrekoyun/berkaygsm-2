"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import LegalDocumentView from "./LegalDocumentView.jsx";

/**
 * Doldurulmuş sözleşme/form metnini modal içinde gösterir.
 * @param {{ document: object|null, onClose: () => void }} props
 */
export default function LegalDocumentModal({ document: doc, onClose }) {
  useEffect(() => {
    if (!doc) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [doc, onClose]);

  if (!doc || typeof window === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 px-4 py-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="legal-document-modal-title"
        className="flex max-h-full w-full max-w-3xl flex-col rounded-2xl border border-border bg-white shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h2
            id="legal-document-modal-title"
            className="text-lg font-semibold text-primary"
          >
            {doc.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full hover:bg-surface-hover"
          >
            <X className="h-4 w-4 text-secondary" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <LegalDocumentView document={doc} compact />
        </div>
        <div className="flex shrink-0 justify-end border-t border-border px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-accent px-5 py-2 text-sm font-semibold text-white transition hover:bg-accent-hover"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>,
    window.document.body
  );
}
