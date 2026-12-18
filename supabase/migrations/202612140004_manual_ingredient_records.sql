BEGIN;

CREATE OR REPLACE FUNCTION public.add_manual_ingredient_record(
  p_product_version_id uuid,
  p_ingredient jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  linked_product_id uuid;
  linked_product_name text;
  linked_version_label text;
  source_id uuid;
  ingredient_id uuid;
  new_product_ingredient_id uuid;
  inci_name_value text;
  normalized_name_value text;
  alias_name_value text;
  raw_text_value text;
BEGIN
  SELECT product_id, version_label
    INTO linked_product_id, linked_version_label
    FROM public.product_versions
   WHERE id = p_product_version_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product version was not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT canonical_name
    INTO linked_product_name
    FROM public.products
   WHERE id = linked_product_id;

  inci_name_value := NULLIF(btrim(p_ingredient ->> 'inci_name'), '');
  normalized_name_value := lower(btrim(inci_name_value));
  raw_text_value := p_ingredient ->> 'raw_ingredient_text';

  INSERT INTO public.ingredients (
    inci_name,
    normalized_name,
    cas_number,
    ec_number
  )
  VALUES (
    inci_name_value,
    normalized_name_value,
    NULLIF(btrim(p_ingredient ->> 'cas_number'), ''),
    NULLIF(btrim(p_ingredient ->> 'ec_number'), '')
  )
  ON CONFLICT (normalized_name) DO NOTHING;

  SELECT id
    INTO ingredient_id
    FROM public.ingredients
   WHERE normalized_name = normalized_name_value;

  alias_name_value := NULLIF(btrim(p_ingredient ->> 'alias_name'), '');
  IF alias_name_value IS NOT NULL
     AND lower(alias_name_value) <> normalized_name_value THEN
    INSERT INTO public.ingredient_aliases (
      ingredient_id,
      alias_name,
      normalized_alias,
      language_code,
      alias_type
    )
    VALUES (
      ingredient_id,
      alias_name_value,
      lower(alias_name_value),
      NULLIF(btrim(p_ingredient ->> 'language_code'), ''),
      COALESCE(NULLIF(p_ingredient ->> 'alias_type', ''), 'common_name')
    )
    ON CONFLICT (ingredient_id, normalized_alias) DO NOTHING;
  END IF;

  INSERT INTO public.data_sources (code, name, source_type)
  VALUES ('manual_entry', 'Manual entry', 'user_submitted')
  ON CONFLICT (code) DO NOTHING;

  SELECT id
    INTO source_id
    FROM public.data_sources
   WHERE code = 'manual_entry';

  INSERT INTO public.product_ingredients (
    product_version_id,
    ingredient_id,
    position,
    raw_ingredient_text,
    match_status
  )
  VALUES (
    p_product_version_id,
    ingredient_id,
    (p_ingredient ->> 'position')::integer,
    raw_text_value,
    'manual_matched'
  )
  RETURNING id INTO new_product_ingredient_id;

  INSERT INTO public.evidence_records (
    data_source_id,
    product_id,
    product_version_id,
    source_url,
    original_product_name,
    original_ingredient_text,
    original_variant_info,
    raw_payload,
    evidence_status
  )
  VALUES (
    source_id,
    linked_product_id,
    p_product_version_id,
    NULLIF(p_ingredient ->> 'source_url', ''),
    linked_product_name,
    raw_text_value,
    linked_version_label,
    p_ingredient,
    'Needs review'
  );

  RETURN new_product_ingredient_id;
END;
$$;

REVOKE ALL ON FUNCTION public.add_manual_ingredient_record(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_manual_ingredient_record(uuid, jsonb)
  TO service_role;

COMMIT;
