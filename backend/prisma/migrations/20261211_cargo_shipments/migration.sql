-- Kargo firması entegrasyonu (Sürat Kargo): ERP'den açılan gönderiler ve takip durumu
CREATE TABLE IF NOT EXISTS "cargo_shipments" (
  "id" SERIAL PRIMARY KEY,
  "provider" TEXT NOT NULL DEFAULT 'SURAT',
  "source_type" TEXT NOT NULL,
  "source_id" INTEGER NOT NULL,
  "order_code" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SENT',
  "status_code" INTEGER,
  "status_text" TEXT,
  "tracking_number" TEXT,
  "tracking_url" TEXT,
  "location" TEXT,
  "receiver_name" TEXT,
  "delivered_at" TIMESTAMP(3),
  "desi" DECIMAL(10,2),
  "kg" DECIMAL(10,2),
  "pieces" INTEGER NOT NULL DEFAULT 1,
  "request_payload" JSONB,
  "last_response" JSONB,
  "last_error" TEXT,
  "last_checked_at" TIMESTAMP(3),
  "created_by_id" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "cargo_shipments_provider_order_code_key" ON "cargo_shipments"("provider", "order_code");
CREATE INDEX IF NOT EXISTS "cargo_shipments_source_idx" ON "cargo_shipments"("source_type", "source_id");
CREATE INDEX IF NOT EXISTS "cargo_shipments_status_idx" ON "cargo_shipments"("status");
