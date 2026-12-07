/**
 * Merkezi uyarı kancası (geçici stub).
 *
 * Gerçek uygulama ayrı bir iş kolunda yazılıyor; birleştirmede o sürüm bu
 * dosyanın yerini alır. İmza sabittir: notifyAlert({ level, title, details, dedupeKey }).
 */
export async function notifyAlert({ level, title, details, dedupeKey } = {}) {
  void level;
  void title;
  void details;
  void dedupeKey;
  return { ok: false, skipped: true };
}
