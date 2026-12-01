-- Satışa özel fatura bilgisi (teslimat adresinden farklı fatura adresi / şirket faturası)
ALTER TABLE "retail_sales" ADD COLUMN IF NOT EXISTS "invoice_info" JSONB;
