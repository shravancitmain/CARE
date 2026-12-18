BEGIN;

CREATE OR REPLACE FUNCTION public.create_manual_catalogue_version(
  p_product_id uuid,
  p_version jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  source_id uuid;
  new_version_id uuid;
  version_barcode text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.products
     WHERE id = p_product_id
  ) THEN
    RAISE EXCEPTION 'Catalogue product was not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.data_sources (code, name, source_type)
  VALUES ('manual_entry', 'Manual entry', 'user_submitted')
  ON CONFLICT (code) DO NOTHING;

  SELECT id
    INTO source_id
    FROM public.data_sources
   WHERE code = 'manual_entry';

  INSERT INTO public.product_versions (
    product_id,
    version_label,
    market_region,
    net_content,
    original_ingredient_text,
    ingredient_text_language,
    verification_status,
    is_current
  )
  VALUES (
    p_product_id,
    NULLIF(p_version ->> 'version_label', ''),
    NULLIF(p_version ->> 'market_region', ''),
    NULLIF(p_version ->> 'net_content', ''),
    NULLIF(p_version ->> 'original_ingredient_text', ''),
    NULLIF(p_version ->> 'ingredient_text_language', ''),
    'Needs review',
    false
  )
  RETURNING id INTO new_version_id;

  version_barcode := NULLIF(p_version ->> 'barcode', '');
  IF version_barcode IS NOT NULL THEN
    INSERT INTO public.product_barcodes (
      barcode,
      barcode_type,
      product_id,
      product_version_id,
      is_primary
    )
    VALUES (
      version_barcode,
      NULLIF(p_version ->> 'barcode_type', ''),
      p_product_id,
      new_version_id,
      false
    );
  END IF;

  INSERT INTO public.evidence_records (
    data_source_id,
    product_id,
    product_version_id,
    barcode,
    source_url,
    original_product_name,
    original_ingredient_text,
    original_variant_info,
    raw_payload,
    evidence_status
  )
  SELECT
    source_id,
    p_product_id,
    new_version_id,
    version_barcode,
    NULLIF(p_version ->> 'source_url', ''),
    product.canonical_name,
    NULLIF(p_version ->> 'original_ingredient_text', ''),
    NULLIF(p_version ->> 'version_label', ''),
    p_version,
    'Needs review'
  FROM public.products AS product
  WHERE product.id = p_product_id;

  RETURN new_version_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_manual_catalogue_barcode(
  p_product_id uuid,
  p_product_version_id uuid,
  p_mapping jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  source_id uuid;
  new_mapping_id uuid;
  mapping_barcode text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.products
     WHERE id = p_product_id
  ) THEN
    RAISE EXCEPTION 'Catalogue product was not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_product_version_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.product_versions
     WHERE id = p_product_version_id
       AND product_id = p_product_id
  ) THEN
    RAISE EXCEPTION 'Product version does not belong to this product' USING ERRCODE = '23503';
  END IF;

  INSERT INTO public.data_sources (code, name, source_type)
  VALUES ('manual_entry', 'Manual entry', 'user_submitted')
  ON CONFLICT (code) DO NOTHING;

  SELECT id
    INTO source_id
    FROM public.data_sources
   WHERE code = 'manual_entry';

  mapping_barcode := p_mapping ->> 'barcode';
  INSERT INTO public.product_barcodes (
    barcode,
    barcode_type,
    product_id,
    product_version_id,
    is_primary
  )
  VALUES (
    mapping_barcode,
    NULLIF(p_mapping ->> 'barcode_type', ''),
    p_product_id,
    p_product_version_id,
    false
  )
  RETURNING id INTO new_mapping_id;

  INSERT INTO public.evidence_records (
    data_source_id,
    product_id,
    product_version_id,
    barcode,
    source_url,
    raw_payload,
    evidence_status
  )
  VALUES (
    source_id,
    p_product_id,
    p_product_version_id,
    mapping_barcode,
    NULLIF(p_mapping ->> 'source_url', ''),
    p_mapping,
    'Needs review'
  );

  RETURN new_mapping_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_manual_catalogue_version(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_manual_catalogue_version(uuid, jsonb)
  TO service_role;

REVOKE ALL ON FUNCTION public.add_manual_catalogue_barcode(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_manual_catalogue_barcode(uuid, uuid, jsonb)
  TO service_role;

COMMIT;
