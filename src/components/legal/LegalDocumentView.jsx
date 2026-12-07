"use client";

// src/server/legal/documents.js tarafından üretilen belgeyi gösterir.

function FieldRows({ rows }) {
  return (
    <dl className="mt-3 divide-y divide-border/70 rounded-xl border border-border bg-contact-bg/60 text-sm">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="grid gap-1 px-4 py-2.5 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4"
        >
          <dt className="font-medium text-primary">{label}</dt>
          <dd className="break-words text-secondary">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ItemsTable({ block }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[480px] text-left text-sm">
        <thead className="bg-contact-bg/60 text-primary">
          <tr>
            {block.columns.map((column, idx) => (
              <th
                key={column}
                className={`px-4 py-2.5 font-medium ${idx === 0 ? "" : "text-right"}`}
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/70 text-secondary">
          {block.rows.map((row, rowIdx) => (
            <tr key={rowIdx}>
              {row.map((cell, idx) => (
                <td
                  key={idx}
                  className={`px-4 py-2.5 ${idx === 0 ? "text-primary" : "text-right whitespace-nowrap"}`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-border text-primary">
          {block.totals.map(([label, value], idx) => (
            <tr
              key={label}
              className={idx === block.totals.length - 1 ? "font-semibold" : ""}
            >
              <td className="px-4 py-2" colSpan={block.columns.length - 1}>
                {label}
              </td>
              <td className="px-4 py-2 text-right whitespace-nowrap">{value}</td>
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

function Block({ block }) {
  if (block.type === "fields") return <FieldRows rows={block.rows} />;
  if (block.type === "items") return <ItemsTable block={block} />;
  if (block.type === "list") {
    return (
      <ul className="mt-3 list-disc space-y-2 pl-5 text-secondary">
        {block.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    );
  }
  return <p className="mt-3 text-secondary">{block.text}</p>;
}

export default function LegalDocumentView({ document: doc, compact = false }) {
  if (!doc) return null;
  const headingClass = compact
    ? "text-base font-semibold text-primary"
    : "font-serif text-2xl font-semibold text-primary";

  return (
    <div className={compact ? "space-y-6 text-sm leading-6" : "space-y-8"}>
      {doc.intro ? <p className="text-secondary">{doc.intro}</p> : null}
      {doc.sections.map((section) => (
        <section key={section.heading}>
          <h2 className={headingClass}>{section.heading}</h2>
          {section.blocks.map((block, idx) => (
            <Block key={idx} block={block} />
          ))}
        </section>
      ))}
      <p className="text-xs text-secondary/80">Belge sürümü: {doc.version}</p>
    </div>
  );
}
