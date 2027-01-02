-- Şemada olup hiçbir migration'da yer almayan sütun/tablolar (eskiden db push ile elle eklenmişti).
-- Bunlar olmadan boş veritabanı migration'lardan eksik kuruluyordu. Canlıda zaten var olanlara dokunmaz.

ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "brand" TEXT NOT NULL DEFAULT 'Erhan Flowers',
ADD COLUMN IF NOT EXISTS "color_variant" TEXT,
ADD COLUMN IF NOT EXISTS "cost_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "desi" DOUBLE PRECISION NOT NULL DEFAULT 1,
ADD COLUMN IF NOT EXISTS "image_urls" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN IF NOT EXISTS "list_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "market_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "material" TEXT,
ADD COLUMN IF NOT EXISTS "origin" TEXT NOT NULL DEFAULT 'Türkiye',
ADD COLUMN IF NOT EXISTS "package_dimensions" TEXT,
ADD COLUMN IF NOT EXISTS "shipping_cost" DOUBLE PRECISION NOT NULL DEFAULT 5,
ADD COLUMN IF NOT EXISTS "shop_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "site_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "vat_rate" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN IF NOT EXISTS "warranty_months" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "warranty_type" TEXT;

ALTER TABLE "retail_sale_items" ADD COLUMN IF NOT EXISTS "external_image_url" TEXT;

DO $$ BEGIN
  CREATE TYPE "ProductMediaAuditChannel" AS ENUM ('GLOBAL', 'TRENDYOL', 'ERHANFLOWERS_COM', 'FLORAYAPAYCICEK_COM');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProductMediaAuditStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProductMediaRecommendation" AS ENUM ('KEEP', 'IMPROVE', 'REBUILD');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProductMediaIssueSeverity" AS ENUM ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProductMediaRequirementType" AS ENUM ('MAIN_PRODUCT', 'HOME_LIFESTYLE', 'OFFICE_LIFESTYLE', 'CAFE_LIFESTYLE', 'CLOSE_UP', 'TOP_VIEW', 'MEASUREMENT', 'VIDEO');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProductMediaRequirementStatus" AS ENUM ('PRESENT', 'MISSING', 'NEEDS_IMPROVEMENT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProductMediaPublishState" AS ENUM ('DRAFT', 'MEDIA_PREPARATION', 'READY_FOR_REVIEW', 'APPROVED', 'READY_TO_PUBLISH', 'PUBLISHING', 'PUBLISHED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  IF to_regclass('public.product_media_audits') IS NULL THEN
    CREATE TABLE "product_media_audits" (
        "id" SERIAL NOT NULL,
        "company_id" INTEGER NOT NULL,
        "product_id" INTEGER,
        "channel" "ProductMediaAuditChannel" NOT NULL,
        "status" "ProductMediaAuditStatus" NOT NULL DEFAULT 'QUEUED',
        "overall_visual_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "main_image_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "realism_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "lifestyle_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "detail_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "measurement_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "consistency_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "commercial_score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "change_priority_score" INTEGER NOT NULL DEFAULT 0,
        "recommendation" "ProductMediaRecommendation" NOT NULL,
        "publish_state" "ProductMediaPublishState" NOT NULL DEFAULT 'DRAFT',
        "ai_summary" TEXT,
        "ai_issues" JSONB NOT NULL DEFAULT '[]',
        "ai_recommendation" TEXT,
        "recommended_set" JSONB NOT NULL DEFAULT '[]',
        "sales_signals" JSONB NOT NULL DEFAULT '{}',
        "before_after_plan" JSONB NOT NULL DEFAULT '{}',
        "media_task_id" INTEGER,
        "analyzed_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
    
        CONSTRAINT "product_media_audits_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "product_media_audits_company_id_channel_idx" ON "product_media_audits"("company_id", "channel");
    CREATE INDEX "product_media_audits_company_id_product_id_channel_idx" ON "product_media_audits"("company_id", "product_id", "channel");
    CREATE INDEX "product_media_audits_company_id_status_idx" ON "product_media_audits"("company_id", "status");
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.product_media_issues') IS NULL THEN
    CREATE TABLE "product_media_issues" (
        "id" SERIAL NOT NULL,
        "audit_id" INTEGER NOT NULL,
        "issue_type" TEXT NOT NULL,
        "severity" "ProductMediaIssueSeverity" NOT NULL,
        "title" TEXT NOT NULL,
        "description" TEXT NOT NULL,
        "image_url" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
        CONSTRAINT "product_media_issues_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "product_media_issues_audit_id_idx" ON "product_media_issues"("audit_id");
    CREATE INDEX "product_media_issues_severity_idx" ON "product_media_issues"("severity");
    ALTER TABLE "product_media_issues" ADD CONSTRAINT "product_media_issues_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "product_media_audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.product_media_requirements') IS NULL THEN
    CREATE TABLE "product_media_requirements" (
        "id" SERIAL NOT NULL,
        "audit_id" INTEGER NOT NULL,
        "media_type" "ProductMediaRequirementType" NOT NULL,
        "status" "ProductMediaRequirementStatus" NOT NULL,
    
        CONSTRAINT "product_media_requirements_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "product_media_requirements_audit_id_status_idx" ON "product_media_requirements"("audit_id", "status");
    CREATE UNIQUE INDEX "product_media_requirements_audit_id_media_type_key" ON "product_media_requirements"("audit_id", "media_type");
    ALTER TABLE "product_media_requirements" ADD CONSTRAINT "product_media_requirements_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "product_media_audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.product_media_audit_images') IS NULL THEN
    CREATE TABLE "product_media_audit_images" (
        "id" SERIAL NOT NULL,
        "audit_id" INTEGER NOT NULL,
        "product_image_id" INTEGER,
        "image_url" TEXT NOT NULL,
        "sort_order" INTEGER NOT NULL DEFAULT 0,
        "image_type" "ProductMediaRequirementType" NOT NULL,
        "score" DECIMAL(4,1) NOT NULL DEFAULT 0,
        "analysis_data" JSONB NOT NULL DEFAULT '{}',
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
        CONSTRAINT "product_media_audit_images_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "product_media_audit_images_audit_id_sort_order_idx" ON "product_media_audit_images"("audit_id", "sort_order");
    ALTER TABLE "product_media_audit_images" ADD CONSTRAINT "product_media_audit_images_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "product_media_audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
