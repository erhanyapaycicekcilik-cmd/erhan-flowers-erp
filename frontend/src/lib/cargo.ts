/** Sürat Kargo gönderi durumları (backend cargo_shipments.status) */
export const SHIPMENT_STATUS: Record<string, { label: string; color: string }> = {
  SENT: { label: "Sürat'a iletildi · kurye bekleniyor", color: 'bg-amber-100 text-amber-800' },
  IN_TRANSIT: { label: 'Kargoda', color: 'bg-indigo-100 text-indigo-800' },
  DELIVERED: { label: 'Teslim edildi', color: 'bg-green-100 text-green-800' },
  RETURNING: { label: 'İade sürecinde', color: 'bg-orange-100 text-orange-800' },
  RETURNED: { label: 'İade bize döndü', color: 'bg-red-100 text-red-800' },
  CANCELLED: { label: 'İptal', color: 'bg-gray-100 text-gray-600' },
  ERROR: { label: 'Hata', color: 'bg-red-100 text-red-700' },
}
