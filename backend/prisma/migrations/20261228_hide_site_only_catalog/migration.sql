-- Sitedeki katalog ürünleri (Bostann, Fiber Saksı, Kaktüs & Sazlık, Metal Saksı, Dekoratif Plastik Saksı)
-- görseller yetersiz olduğu için 28 Aralık 2026 itibarıyla gizleniyor (status = PASSIVE).
--
-- Geri açmak için:
--   UPDATE products SET status = 'ACTIVE', updated_at = NOW()
--   WHERE model_code = ANY(
--     SELECT jsonb_array_elements_text(value::jsonb->'model_codes')
--     FROM app_settings WHERE key = 'site_only_catalog_hidden_v1'
--   );
--   UPDATE product_groups SET is_active = true, updated_at = NOW()
--   WHERE slug LIKE 'bostann-%' OR slug LIKE '%-dekoratif';

-- 1. Şu an ACTIVE olan WEB- ürünlerinin listesini sakla
INSERT INTO app_settings (key, value, updated_at)
SELECT
  'site_only_catalog_hidden_v1',
  jsonb_build_object(
    'hidden_at', to_char(NOW(), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'model_codes', to_jsonb(array_agg(model_code ORDER BY model_code))
  )::text,
  NOW()
FROM products
WHERE status = 'ACTIVE' AND (
  model_code LIKE 'WEB-BST-%' OR
  model_code LIKE 'WEB-SRN-FBR-%' OR
  model_code LIKE 'WEB-CNP-%' OR
  model_code LIKE 'WEB-OVV-%' OR
  model_code LIKE 'WEB-DKS-%'
)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();

-- 2. Ürünleri gizle
UPDATE products
SET status = 'PASSIVE', updated_at = NOW()
WHERE status = 'ACTIVE' AND (
  model_code LIKE 'WEB-BST-%' OR
  model_code LIKE 'WEB-SRN-FBR-%' OR
  model_code LIKE 'WEB-CNP-%' OR
  model_code LIKE 'WEB-OVV-%' OR
  model_code LIKE 'WEB-DKS-%'
);

-- 3. Ürün gruplarını gizle (Bostann ve Dekoratif plastik saksı grupları)
UPDATE product_groups
SET is_active = false, updated_at = NOW()
WHERE slug LIKE 'bostann-%' OR slug LIKE '%-dekoratif';
