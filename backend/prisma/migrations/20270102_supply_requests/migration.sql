-- Eksikler / İstek listesi: personelin sistem sahibine yazdığı eksik malzemeler
CREATE TABLE IF NOT EXISTS "supply_requests" (
  "id" SERIAL PRIMARY KEY,
  "text" TEXT NOT NULL,
  "urgent" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'NEW',
  "owner_note" TEXT,
  "created_by_id" INTEGER,
  "created_by_name" TEXT NOT NULL,
  "closed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "supply_requests_status_idx" ON "supply_requests"("status");
