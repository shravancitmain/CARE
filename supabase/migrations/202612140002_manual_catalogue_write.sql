BEGIN;

CREATE OR REPLACE FUNCTION public.create_manual_catalogue_product(p_product jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  source_id uuid;
  new_product_id uuid;
  new_version_id uuid;
  product_barcode text;
BEGIN
  INSERT INTO public.data_sources (code, name, source_type)
  VALUES ('manual_entry', 'Manual entry', 'user_submitted')
  ON CONFLICT (code) DO NOTHING;

  SELECT id
    INTO source_id
    FROM public.data_sources
   WHERE code = 'manual_entry';

  INSERT INTO public.products (
    canonical_name,
    brand,
    category,
    verification_status
  )
  VALUES (
    p_product ->> 'canonical_name',
    NULLIF(p_product ->> 'brand', ''),
    p_product ->> 'category',
    'Needs review'
  )
  RETURNING id INTO new_product_id;

  INSERT INTO public.product_versions (
    product_id,
    version_label,
    market_region,
    net_content,
    original_ingredient_text,
    ingredient_text_language,
    verification_status
  )
  VALUES (
    new_product_id,
    NULLIF(p_product ->> 'version_label', ''),
    NULLIF(p_product ->> 'market_region', ''),
    NULLIF(p_product ->> 'net_content', ''),
    NULLIF(p_product ->> 'original_ingredient_text', ''),
    NULLIF(p_product ->> 'ingredient_text_language', ''),
    'Needs review'
  )
  RETURNING id INTO new_version_id;

  product_barcode := NULLIF(p_product ->> 'barcode', '');

  IF product_barcode IS NOT NULL THEN
    INSERT INTO public.product_barcodes (
      barcode,
      barcode_type,
      product_id,
      product_version_id,
      is_primary
    )
    VALUES (
      product_barcode,
      NULLIF(p_product ->> 'barcode_type', ''),
      new_product_id,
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
    original_brand,
    original_category,
    original_ingredient_text,
    original_variant_info,
    raw_payload,
    evidence_status
  )
  VALUES (
    source_id,
    new_product_id,
    new_version_id,
    product_barcode,
    NULLIF(p_product ->> 'source_url', ''),
    p_product ->> 'canonical_name',
    NULLIF(p_product ->> 'brand', ''),
    p_product ->> 'category',
    NULLIF(p_product ->> 'original_ingredient_text', ''),
    NULLIF(p_product ->> 'version_label', ''),
    p_product,
    'Needs review'
  );

  RETURN new_product_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_manual_catalogue_product(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_manual_catalogue_product(jsonb)
  TO service_role;

COMMIT;
