// Satıcının yasal bilgileri — tek kaynak.
// Sözleşmeler, satıcı bilgileri sayfası ve e-postalar buradan beslenir.
// Bu dosya istemci tarafında da kullanılır; gizli bilgi eklemeyin.
import {
  OFFICIAL_PHONE,
  OFFICIAL_SUPPORT_EMAIL,
} from "../../config/siteContact.js";
import { formatTrPhoneForInput } from "../../utils/phoneMask.js";

export const SELLER_INFO = Object.freeze({
  brand: "CepLife",
  legalName: "Yücel Aydın (CepLife)",
  address: "Cemalettin Mah. Adnan Menderes Blv. No: 57 Merkez / Kütahya",
  taxOffice: "Çinili Vergi Dairesi",
  taxNumber: "1150389183",
  phone: formatTrPhoneForInput(OFFICIAL_PHONE),
  email: OFFICIAL_SUPPORT_EMAIL,
  website: "www.ceplife.com",
  // ETBİS kaydı tamamlanınca kayıt numarası buraya yazılır; null iken hiçbir yerde gösterilmez.
  etbisNumber: null,
});

/**
 * Ekranda/sözleşmede gösterilecek satıcı bilgisi satırları.
 * Boş alanlar (örn. ETBİS) listeye girmez.
 * @returns {Array<[string, string]>}
 */
export function getSellerInfoRows(seller = SELLER_INFO) {
  const rows = [
    ["Satıcı", seller.legalName],
    ["Marka", seller.brand],
    ["Adres", seller.address],
    ["Vergi dairesi", seller.taxOffice],
    ["Vergi kimlik no", seller.taxNumber],
    ["Telefon", seller.phone],
    ["E-posta", seller.email],
    ["İnternet sitesi", seller.website],
  ];
  if (seller.etbisNumber) rows.push(["ETBİS kayıt no", String(seller.etbisNumber)]);
  return rows.filter(([, value]) => Boolean(String(value ?? "").trim()));
}
