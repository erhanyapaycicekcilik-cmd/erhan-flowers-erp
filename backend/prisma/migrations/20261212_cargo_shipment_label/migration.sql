-- Sürat Kargo ortak barkod etiketi (PDF base64 / ZPL / EPL)
ALTER TABLE "cargo_shipments" ADD COLUMN IF NOT EXISTS "label_format" TEXT;
ALTER TABLE "cargo_shipments" ADD COLUMN IF NOT EXISTS "label_data" TEXT;
