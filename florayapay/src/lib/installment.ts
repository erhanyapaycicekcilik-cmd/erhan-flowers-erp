// Peşin fiyatına 3 taksit: müşteri vade farkı ödemez, farkı (banka komisyonu) mağaza karşılar.
// Tarayıcıda da kullanılır; ayar site-config'te (taksit3Aktif / taksit3MinTutar).
export const INSTALLMENT_COUNT = 3

export interface InstallmentSettings {
  taksit3Aktif?: boolean
  taksit3MinTutar?: number
}

export function installmentAllowed(cfg: InstallmentSettings, amount: number): boolean {
  return cfg.taksit3Aktif === true && amount > 0 && amount >= (Number(cfg.taksit3MinTutar) || 0)
}

export function monthlyText(amount: number): string {
  return new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount / INSTALLMENT_COUNT) + ' TL'
}

/**
 * Tami installment-info cevabından kartın 3 taksite uygunluğu.
 * null = cevaptan anlaşılamadı → seçenek gösterilir, son sözü ödeme sırasında banka söyler.
 */
export function supportsInstallment(raw: unknown): boolean | null {
  const r = raw as Record<string, unknown> | null
  if (!r || typeof r !== 'object' || r.success === false) return null
  if (/debit|prepaid/i.test(String(r.cardType ?? ''))) return false
  for (const list of Object.values(r)) {
    if (!Array.isArray(list) || !list.length) continue
    const counts = list.map((x) => Number(x !== null && typeof x === 'object'
      ? (x as Record<string, unknown>).installmentCount ?? (x as Record<string, unknown>).installment ?? (x as Record<string, unknown>).count
      : x))
    if (counts.every((n) => Number.isInteger(n) && n >= 0)) return counts.includes(INSTALLMENT_COUNT)
  }
  return null
}
