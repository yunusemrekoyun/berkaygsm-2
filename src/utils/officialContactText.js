import {
  OFFICIAL_ADDRESS,
  OFFICIAL_SUPPORT_EMAIL,
} from "../config/siteContact.js";

const REPLACEMENTS = [
  ["ceplife43@gmail.com", OFFICIAL_SUPPORT_EMAIL],
  ["privacy@berkaygsm.com", OFFICIAL_SUPPORT_EMAIL],
  ["returns@berkaygsm.com", OFFICIAL_SUPPORT_EMAIL],
  ["support@evimstil.com", OFFICIAL_SUPPORT_EMAIL],
  ["destek@berkaygsm.com", OFFICIAL_SUPPORT_EMAIL],
  ["hello@berkaygsm.com", OFFICIAL_SUPPORT_EMAIL],
  ["Kurfürstendamm 45, 10719 Berlin, Almanya", OFFICIAL_ADDRESS],
  ["Kurfürstendamm 45, 10719 Berlin", OFFICIAL_ADDRESS],
  ["Bağdat Caddesi 45, Kadıköy / İstanbul", OFFICIAL_ADDRESS],
  ["Bağdat Caddesi 123, Kadıköy / İstanbul", OFFICIAL_ADDRESS],
  // Old brand and the Berlin-era timezone label still stored in CMS text.
  ["Berkay GSM", "CepLife"],
  [" (CET)", ""],
  ["(CET)", ""],
];

export function replaceLegacyContactText(value) {
  let next = String(value || "");
  REPLACEMENTS.forEach(([from, to]) => {
    next = next.split(from).join(to);
  });
  return next;
}
