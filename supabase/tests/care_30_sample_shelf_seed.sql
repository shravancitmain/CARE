-- CARE 30-product sample shelf seed.
-- Run the entire file in Supabase SQL Editor against a reviewed project.
-- Execute the whole file in one run and one database session; do not run sections separately.
-- Set care.sample_shelf_user_id to the intended authenticated profile UUID below.
-- Product titles, brands, and categories come from the request; no package,
-- ingredient list, or external product identity has been verified here.

BEGIN;

-- Replace the empty string with the UUID from the intended user's profiles.id.
-- This transaction-local value is cast to uuid in the validation block below.
SET LOCAL care.sample_shelf_user_id = 'ab951b5f-4411-4ca6-aad0-1b8c125c9a5b';

CREATE TEMP TABLE care_30_sample_seed_items (
  item_no integer PRIMARY KEY,
  canonical_name text NOT NULL,
  brand text NOT NULL,
  category text NOT NULL CHECK (
    category IN ('Skincare', 'Haircare', 'Body care', 'Oral care', 'Personal hygiene')
  ),
  product_id uuid,
  created_version_id uuid,
  catalogue_action text,
  shelf_entry_id uuid,
  shelf_action text,
  CONSTRAINT uq_care_30_seed_item UNIQUE (canonical_name, brand, category)
) ON COMMIT PRESERVE ROWS;

INSERT INTO care_30_sample_seed_items (item_no, canonical_name, brand, category)
VALUES
  (1, 'Cetaphil Gentle Skin Cleanser', 'Cetaphil', 'Skincare'),
  (2, 'CeraVe Moisturising Cream', 'CeraVe', 'Skincare'),
  (3, 'Neutrogena Ultra Sheer Sunscreen SPF 50+', 'Neutrogena', 'Skincare'),
  (4, 'The Ordinary Niacinamide 10% + Zinc 1%', 'The Ordinary', 'Skincare'),
  (5, 'Bioderma Sensibio H2O Micellar Water', 'Bioderma', 'Skincare'),
  (6, 'Minimalist 2% Salicylic Acid Serum', 'Minimalist', 'Skincare'),
  (7, 'L''Oréal Paris Hyaluron Moisture Shampoo', 'L''Oréal Paris', 'Haircare'),
  (8, 'Dove Intense Repair Conditioner', 'Dove', 'Haircare'),
  (9, 'Tresemmé Keratin Smooth Hair Mask', 'Tresemmé', 'Haircare'),
  (10, 'Mamaearth Onion Hair Oil', 'Mamaearth', 'Haircare'),
  (11, 'Head & Shoulders Anti-Dandruff Shampoo', 'Head & Shoulders', 'Haircare'),
  (12, 'BBlunt Heat Protection Spray', 'BBlunt', 'Haircare'),
  (13, 'Nivea Nourishing Body Milk', 'Nivea', 'Body care'),
  (14, 'Vaseline Intensive Care Deep Restore Lotion', 'Vaseline', 'Body care'),
  (15, 'Dove Deeply Nourishing Body Wash', 'Dove', 'Body care'),
  (16, 'The Body Shop Shea Body Butter', 'The Body Shop', 'Body care'),
  (17, 'Palmer''s Cocoa Butter Formula', 'Palmer''s', 'Body care'),
  (18, 'Chemist at Play Exfoliating Body Wash', 'Chemist at Play', 'Body care'),
  (19, 'Colgate Total Advanced Health Toothpaste', 'Colgate', 'Oral care'),
  (20, 'Sensodyne Repair & Protect Toothpaste', 'Sensodyne', 'Oral care'),
  (21, 'Listerine Cool Mint Mouthwash', 'Listerine', 'Oral care'),
  (22, 'Oral-B Pro-Health Toothbrush', 'Oral-B', 'Oral care'),
  (23, 'Himalaya Complete Care Toothpaste', 'Himalaya', 'Oral care'),
  (24, 'Colgate Plax Fresh Mint Mouthwash', 'Colgate', 'Oral care'),
  (25, 'Dove Original Roll-On Deodorant', 'Dove', 'Personal hygiene'),
  (26, 'Nivea Fresh Active Deodorant', 'Nivea', 'Personal hygiene'),
  (27, 'Whisper Ultra Sanitary Pads', 'Whisper', 'Personal hygiene'),
  (28, 'Stayfree Secure Sanitary Pads', 'Stayfree', 'Personal hygiene'),
  (29, 'Pee Safe Intimate Wash', 'Pee Safe', 'Personal hygiene'),
  (30, 'Dettol Original Liquid Handwash', 'Dettol', 'Personal hygiene');

DO $seed$
DECLARE
  seed_user_id uuid :=
    NULLIF(current_setting('care.sample_shelf_user_id', true), '')::uuid;
  manual_source_id uuid;
  item record;
  normalized_name text;
  normalized_brand text;
  loose_product_name text;
  loose_product_brand text;
  matching_product_count integer;
  shelf_entry_count integer;
  product_version_count integer;
  target_product_id uuid;
  target_version_id uuid;
  target_shelf_entry_id uuid;
  product_action text;
  shelf_action_value text;
BEGIN
  IF seed_user_id IS NULL THEN
    RAISE EXCEPTION
      'Set care.sample_shelf_user_id to the intended user profile UUID before running';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = seed_user_id) THEN
    RAISE EXCEPTION
      'The supplied UUID does not exist in public.profiles';
  END IF;

  IF (SELECT count(*) FROM pg_temp.care_30_sample_seed_items) <> 30 THEN
    RAISE EXCEPTION 'The seed input must contain exactly 30 products';
  END IF;

  INSERT INTO public.data_sources (code, name, source_type)
  VALUES ('manual_entry', 'Manual entry', 'user_submitted')
  ON CONFLICT (code) DO NOTHING;

  SELECT id
    INTO manual_source_id
    FROM public.data_sources
   WHERE code = 'manual_entry'
     AND source_type = 'user_submitted';

  IF manual_source_id IS NULL THEN
    RAISE EXCEPTION 'The manual_entry data source is missing or has an unexpected type';
  END IF;

  -- Prevent concurrent catalogue or shelf inserts while the check-then-insert
  -- logic runs; this briefly blocks writes to these two shared tables.
  LOCK TABLE public.products, public.user_products IN SHARE ROW EXCLUSIVE MODE;

  FOR item IN
    SELECT item_no, canonical_name, brand, category
    FROM pg_temp.care_30_sample_seed_items
    ORDER BY item_no
  LOOP
    normalized_name := lower(btrim(item.canonical_name));
    normalized_brand := lower(btrim(item.brand));
    loose_product_name := lower(regexp_replace(
      translate(btrim(item.canonical_name), 'Éé', 'Ee'),
      '[^a-zA-Z0-9]+',
      '',
      'g'
    ));
    loose_product_brand := lower(regexp_replace(
      translate(btrim(item.brand), 'Éé', 'Ee'),
      '[^a-zA-Z0-9]+',
      '',
      'g'
    ));

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'care-30-sample-product:' || normalized_name || ':' || normalized_brand,
        0
      )
    );

    IF EXISTS (
      SELECT 1
      FROM public.products AS product
      WHERE lower(btrim(product.canonical_name)) = normalized_name
        AND (
          lower(btrim(COALESCE(product.brand, ''))) <> normalized_brand
          OR product.category <> item.category
        )
    ) THEN
      RAISE EXCEPTION
        'A same-name catalogue product has a different brand or category: %',
        item.canonical_name;
    END IF;

    SELECT count(*)
      INTO matching_product_count
      FROM public.products AS product
     WHERE lower(btrim(product.canonical_name)) = normalized_name
       AND lower(btrim(COALESCE(product.brand, ''))) = normalized_brand
       AND product.category = item.category;

    IF matching_product_count > 1 THEN
      RAISE EXCEPTION
        'Multiple exact catalogue matches require manual resolution: %',
        item.canonical_name;
    ELSIF matching_product_count = 1 THEN
      SELECT product.id
        INTO target_product_id
        FROM public.products AS product
       WHERE lower(btrim(product.canonical_name)) = normalized_name
         AND lower(btrim(COALESCE(product.brand, ''))) = normalized_brand
         AND product.category = item.category
       FOR UPDATE;
      target_version_id := NULL;
      product_action := 'reused';
    ELSE
      IF EXISTS (
        SELECT 1
        FROM public.products AS product
        WHERE lower(regexp_replace(
                translate(btrim(COALESCE(product.brand, '')), 'Éé', 'Ee'),
                '[^a-zA-Z0-9]+',
                '',
                'g'
              )) = loose_product_brand
          AND lower(btrim(product.canonical_name)) <> normalized_name
          AND (
            lower(regexp_replace(
                translate(btrim(product.canonical_name), 'Éé', 'Ee'),
                '[^a-zA-Z0-9]+',
                '',
                'g'
              )) = loose_product_name
            OR position(
              loose_product_name in lower(regexp_replace(
                translate(btrim(product.canonical_name), 'Éé', 'Ee'),
                '[^a-zA-Z0-9]+',
                '',
                'g'
              ))
            ) > 0
            OR position(
              lower(regexp_replace(
                translate(btrim(product.canonical_name), 'Éé', 'Ee'),
                '[^a-zA-Z0-9]+',
                '',
                'g'
              )) in loose_product_name
            ) > 0
          )
      ) THEN
        RAISE EXCEPTION
          'A similar same-brand catalogue product requires manual resolution: %',
          item.canonical_name;
      END IF;

      target_product_id := public.create_manual_catalogue_product(
        jsonb_build_object(
          'canonical_name', item.canonical_name,
          'brand', item.brand,
          'category', item.category,
          'barcode', NULL,
          'barcode_type', NULL,
          'version_label', NULL,
          'market_region', NULL,
          'net_content', NULL,
          'original_ingredient_text', NULL,
          'ingredient_text_language', NULL,
          'source_url', NULL,
          'seed_batch', 'care_30_sample_shelf_seed_v1',
          'source_note',
            'Name, brand, and category supplied by the requester; no product variant, package, ingredients, or external identity was verified.'
        )
      );

      IF target_product_id IS NULL THEN
        RAISE EXCEPTION 'Manual catalogue creation returned no product ID for %',
          item.canonical_name;
      END IF;

      SELECT count(*)
        INTO product_version_count
        FROM public.product_versions AS version
       WHERE version.product_id = target_product_id;

      IF product_version_count <> 1 THEN
        RAISE EXCEPTION
          'Expected one review-needed initial version for new product %',
          item.canonical_name;
      END IF;

      SELECT version.id
        INTO target_version_id
        FROM public.product_versions AS version
       WHERE version.product_id = target_product_id;

      product_action := 'created';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.evidence_records AS evidence
      WHERE evidence.data_source_id = manual_source_id
        AND evidence.product_id = target_product_id
        AND evidence.raw_payload ->> 'seed_batch' = 'care_30_sample_shelf_seed_v1'
    ) THEN
      INSERT INTO public.evidence_records (
        data_source_id,
        product_id,
        original_product_name,
        original_brand,
        original_category,
        raw_payload,
        evidence_status
      )
      VALUES (
        manual_source_id,
        target_product_id,
        item.canonical_name,
        item.brand,
        item.category,
        jsonb_build_object(
          'seed_batch', 'care_30_sample_shelf_seed_v1',
          'canonical_name', item.canonical_name,
          'brand', item.brand,
          'category', item.category,
          'source_note',
            'Name, brand, and category supplied by the requester; no product variant, package, ingredients, or external identity was verified.'
        ),
        'Needs review'
      );
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'care-30-sample-shelf:' || seed_user_id::text || ':' || target_product_id::text,
        0
      )
    );

    PERFORM 1
      FROM public.user_products AS shelf
     WHERE shelf.user_id = seed_user_id
       AND shelf.product_id = target_product_id
     FOR UPDATE;

    SELECT count(*)
      INTO shelf_entry_count
      FROM public.user_products AS shelf
     WHERE shelf.user_id = seed_user_id
       AND shelf.product_id = target_product_id;

    IF shelf_entry_count > 1 THEN
      RAISE EXCEPTION
        'Multiple existing shelf entries need manual resolution for product %',
        item.canonical_name;
    ELSIF shelf_entry_count = 1 THEN
      SELECT shelf.id
        INTO target_shelf_entry_id
        FROM public.user_products AS shelf
       WHERE shelf.user_id = seed_user_id
         AND shelf.product_id = target_product_id;
      shelf_action_value := 'already_on_shelf';
    ELSE
      INSERT INTO public.user_products (user_id, product_id)
      VALUES (seed_user_id, target_product_id)
      RETURNING id INTO target_shelf_entry_id;
      shelf_action_value := 'added';
    END IF;

    UPDATE pg_temp.care_30_sample_seed_items
       SET product_id = target_product_id,
           created_version_id = target_version_id,
           catalogue_action = product_action,
           shelf_entry_id = target_shelf_entry_id,
           shelf_action = shelf_action_value
     WHERE item_no = item.item_no;
  END LOOP;

  IF (
    SELECT count(*)
    FROM pg_temp.care_30_sample_seed_items AS seed
    JOIN public.user_products AS shelf
      ON shelf.id = seed.shelf_entry_id
     AND shelf.user_id = seed_user_id
     AND shelf.product_id = seed.product_id
  ) <> 30 THEN
    RAISE EXCEPTION 'The seed did not resolve exactly 30 products on the selected shelf';
  END IF;
END;
$seed$;

SELECT
  seed.item_no,
  seed.canonical_name,
  seed.brand,
  product.category,
  seed.catalogue_action,
  product.verification_status AS catalogue_verification_status,
  seed.created_version_id,
  shelf.id AS shelf_entry_id,
  shelf.user_id AS shelf_user_id,
  seed.shelf_action,
  shelf.status AS shelf_status,
  shelf.product_version_id AS shelf_product_version_id,
  COALESCE(barcodes.barcode_values, ARRAY[NULL::text]) AS barcodes,
  COALESCE(
    barcodes.barcode_details,
    jsonb_build_array(jsonb_build_object(
      'barcode', NULL,
      'barcode_type', NULL,
      'product_version_id', NULL,
      'evidence', '[]'::jsonb
    ))
  ) AS barcode_details,
  evidence.evidence_statuses,
  evidence.evidence_sources,
  ingredient_info.version_count,
  ingredient_info.versions_with_ingredient_text,
  ingredient_info.product_ingredient_rows,
  CASE
    WHEN ingredient_info.version_count = 0 THEN 'No product versions recorded'
    WHEN ingredient_info.versions_with_ingredient_text = 0
      AND ingredient_info.product_ingredient_rows = 0
      THEN 'No ingredient information recorded'
    WHEN ingredient_info.versions_with_ingredient_text < ingredient_info.version_count
      THEN 'Some product versions lack ingredient text'
    WHEN ingredient_info.product_ingredient_rows = 0
      THEN 'Ingredient text exists; no parsed ingredient rows'
    ELSE 'Ingredient information exists; verification not inferred'
  END AS ingredient_information_summary
FROM pg_temp.care_30_sample_seed_items AS seed
JOIN public.products AS product
  ON product.id = seed.product_id
JOIN public.user_products AS shelf
  ON shelf.id = seed.shelf_entry_id
 AND shelf.user_id = NULLIF(
   current_setting('care.sample_shelf_user_id', true),
   ''
 )::uuid
 AND shelf.product_id = seed.product_id
LEFT JOIN LATERAL (
  SELECT
    array_agg(DISTINCT barcode.barcode ORDER BY barcode.barcode) AS barcode_values,
    jsonb_agg(
      jsonb_build_object(
        'barcode', barcode.barcode,
        'barcode_type', barcode.barcode_type,
        'product_version_id', barcode.product_version_id,
        'evidence', COALESCE((
          SELECT jsonb_agg(DISTINCT jsonb_build_object(
            'source', barcode_source.code,
            'status', barcode_evidence.evidence_status,
            'source_url', barcode_evidence.source_url
          ))
          FROM public.evidence_records AS barcode_evidence
          LEFT JOIN public.data_sources AS barcode_source
            ON barcode_source.id = barcode_evidence.data_source_id
          WHERE barcode_evidence.product_id = barcode.product_id
            AND barcode_evidence.barcode = barcode.barcode
        ), '[]'::jsonb)
      )
      ORDER BY barcode.barcode
    ) AS barcode_details
  FROM public.product_barcodes AS barcode
  WHERE barcode.product_id = product.id
) AS barcodes ON true
LEFT JOIN LATERAL (
  SELECT
    string_agg(DISTINCT record.evidence_status, ', ' ORDER BY record.evidence_status)
      AS evidence_statuses,
    string_agg(DISTINCT source.code, ', ' ORDER BY source.code) AS evidence_sources
  FROM public.evidence_records AS record
  LEFT JOIN public.data_sources AS source
    ON source.id = record.data_source_id
  WHERE record.product_id = product.id
) AS evidence ON true
LEFT JOIN LATERAL (
  SELECT
    count(DISTINCT version.id) AS version_count,
    count(DISTINCT version.id) FILTER (
      WHERE NULLIF(btrim(version.original_ingredient_text), '') IS NOT NULL
    ) AS versions_with_ingredient_text,
    count(DISTINCT ingredient.id) AS product_ingredient_rows
  FROM public.product_versions AS version
  LEFT JOIN public.product_ingredients AS ingredient
    ON ingredient.product_version_id = version.id
  WHERE version.product_id = product.id
) AS ingredient_info ON true
ORDER BY seed.item_no;

DROP TABLE pg_temp.care_30_sample_seed_items;

COMMIT;
