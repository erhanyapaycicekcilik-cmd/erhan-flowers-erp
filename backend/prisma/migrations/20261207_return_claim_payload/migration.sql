ALTER TABLE "marketplace_orders" ADD COLUMN IF NOT EXISTS "claim_payload" JSONB;
ALTER TABLE "marketplace_orders" ADD COLUMN IF NOT EXISTS "damage_report" JSONB;
