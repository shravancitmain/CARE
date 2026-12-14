-- ============================================================================
-- CARE — Initial PostgreSQL / Supabase Schema Migration
-- ============================================================================
-- Purpose:
--   Creates the core relational schema for CARE, separating:
--     1. Shared product & ingredient catalogue (read-only to ordinary users)
--     2. Provenance & evidence tracking (append-friendly, never silently overwritten)
--     3. User-owned profiles and shelf inventory (strictly scoped via RLS)
--
-- Design principles:
--   - Deterministic rules only (no AI/ML scoring or safety claims).
--   - Missing values remain NULL rather than being invented.
--   - Historical evidence is preserved via ON DELETE RESTRICT and lineage links.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Shared Helper Functions
-- ----------------------------------------------------------------------------

-- Automatically updates `updated_at` to the current timestamp on row updates.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. User Profiles (`profiles`)
-- ----------------------------------------------------------------------------
-- Extends Supabase `auth.users` with application-level profile data.
-- Each user owns exactly one profile row whose `id` matches `auth.users.id`.

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.profiles IS 'Application profile for each authenticated CARE user, 1:1 with auth.users.';
COMMENT ON COLUMN public.profiles.id IS 'Matches auth.users.id; deleting the auth user cascades to this profile.';
COMMENT ON COLUMN public.profiles.display_name IS 'Optional display name provided by the user; remains NULL if not set.';

CREATE TRIGGER trg_profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Automatically provision a minimal profile row when a new user signs up via Supabase Auth.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (
    NEW.id,
    NULLIF(btrim(NEW.raw_user_meta_data ->> 'display_name'), '')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 3. Data Sources (`data_sources`)
-- ----------------------------------------------------------------------------
-- Registry of external or internal origins for product data (e.g. Open Beauty Facts, manual entry).

CREATE TABLE public.data_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code = lower(btrim(code)) AND char_length(code) > 0),
  name text NOT NULL CHECK (char_length(btrim(name)) > 0),
  source_type text NOT NULL CHECK (
    source_type IN (
      'public_api',
      'manufacturer',
      'user_submitted',
      'regulatory_reference',
      'other'
    )
  ),
  base_url text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.data_sources IS 'Authoritative registry of product information sources (e.g., open_beauty_facts, manual_entry).';
COMMENT ON COLUMN public.data_sources.code IS 'Stable lowercase machine identifier for the source.';

CREATE TRIGGER trg_data_sources_set_updated_at
  BEFORE UPDATE ON public.data_sources
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Shared Master Product Catalogue (`products`)
-- ----------------------------------------------------------------------------
-- Canonical shared catalogue entries. Multiple users can own the same product
-- without duplicating or owning the master record.

CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_name text NOT NULL CHECK (char_length(btrim(canonical_name)) > 0),
  brand text,
  category text NOT NULL CHECK (
    category IN (
      'Skincare',
      'Haircare',
      'Body care',
      'Oral care',
      'Personal hygiene'
    )
  ),
  image_url text,
  verification_status text NOT NULL DEFAULT 'Needs review' CHECK (
    verification_status IN (
      'Source-reported',
      'Label-confirmed',
      'Reference-matched',
      'Conflicting',
      'Incomplete',
      'Needs review'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.products IS 'Shared master catalogue of personal care products across all CARE users.';
COMMENT ON COLUMN public.products.brand IS 'Brand name if known; remains NULL when missing from source data.';
COMMENT ON COLUMN public.products.verification_status IS 'Overall catalogue verification state; never implies product safety.';

CREATE INDEX idx_products_category ON public.products (category);
CREATE INDEX idx_products_brand_name ON public.products (lower(brand), lower(canonical_name));

CREATE TRIGGER trg_products_set_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Product Versions (`product_versions`)
-- ----------------------------------------------------------------------------
-- Distinguishes reformulations, regional variants, and package sizes of a
-- master product, and preserves the exact original ingredient text.

CREATE TABLE public.product_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  version_label text,
  market_region text,
  net_content text,
  original_ingredient_text text,
  ingredient_text_language text,
  image_url text,
  formulation_hash text,
  verification_status text NOT NULL DEFAULT 'Needs review' CHECK (
    verification_status IN (
      'Source-reported',
      'Label-confirmed',
      'Reference-matched',
      'Conflicting',
      'Incomplete',
      'Needs review'
    )
  ),
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Enables composite foreign keys that guarantee a referenced version belongs to the stated product.
  CONSTRAINT uq_product_versions_id_product UNIQUE (id, product_id)
);

COMMENT ON TABLE public.product_versions IS 'Distinct formulations, regional variants, or packaging versions of a master product.';
COMMENT ON COLUMN public.product_versions.original_ingredient_text IS 'Exact raw ingredient list preserved verbatim from the source without rewriting.';
COMMENT ON COLUMN public.product_versions.formulation_hash IS 'Optional deterministic hash of normalized ingredients for version comparison.';

CREATE INDEX idx_product_versions_product_id ON public.product_versions (product_id);
CREATE INDEX idx_product_versions_current ON public.product_versions (product_id, is_current);

-- Prevent duplicate named variants for the same product & market region,
-- while still allowing unnamed/conflicting entries when version_label is NULL.
CREATE UNIQUE INDEX uq_product_versions_named_variant
  ON public.product_versions (
    product_id,
    lower(btrim(version_label)),
    COALESCE(lower(btrim(market_region)), '')
  )
  WHERE version_label IS NOT NULL;

CREATE TRIGGER trg_product_versions_set_updated_at
  BEFORE UPDATE ON public.product_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Product Barcodes (`product_barcodes`)
-- ----------------------------------------------------------------------------
-- Maps retail barcodes (EAN/UPC/GTIN) to a master product and, when known,
-- to a specific product version.
--
-- Important ambiguity & versioning rule:
--   Brands frequently reuse one barcode across reformulations or regional
--   variants. Therefore, multiple rows MAY share the same `barcode` for
--   distinct `(product_id, product_version_id)` pairs. `is_primary` defaults
--   to false, and at most one row per barcode may be marked `is_primary = true`.
--   Future backend lookup logic MUST inspect all matching rows for a barcode
--   and surface ambiguity (`Conflicting` / `Needs review` / version choice)
--   rather than silently picking an arbitrary formulation.

CREATE TABLE public.product_barcodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  barcode text NOT NULL CHECK (barcode = btrim(barcode) AND char_length(barcode) BETWEEN 4 AND 64),
  barcode_type text CHECK (
    barcode_type IN ('EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'GTIN_14', 'OTHER')
  ),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_version_id uuid REFERENCES public.product_versions(id) ON DELETE RESTRICT,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_product_barcodes_version_matches_product
    FOREIGN KEY (product_version_id, product_id)
    REFERENCES public.product_versions(id, product_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE public.product_barcodes IS 'Maps barcodes to shared products and optionally specific product versions; allows historical/conflicting mappings without overwriting.';
COMMENT ON COLUMN public.product_barcodes.product_version_id IS 'Optional link to the exact formulation/variant; must belong to product_id when set.';
COMMENT ON COLUMN public.product_barcodes.is_primary IS 'Explicitly confirmed preferred mapping when multiple mappings exist (defaults to false; lookup must still never silently discard ambiguity).';

CREATE INDEX idx_product_barcodes_barcode ON public.product_barcodes (barcode);
CREATE INDEX idx_product_barcodes_product_id ON public.product_barcodes (product_id);
CREATE INDEX idx_product_barcodes_version_id ON public.product_barcodes (product_version_id);

-- Prevent identical duplicate barcode-to-product-version mappings while allowing
-- multiple distinct historical or conflicting version mappings for one barcode.
CREATE UNIQUE INDEX uq_product_barcodes_product_only
  ON public.product_barcodes (barcode, product_id)
  WHERE product_version_id IS NULL;

CREATE UNIQUE INDEX uq_product_barcodes_product_version
  ON public.product_barcodes (barcode, product_id, product_version_id)
  WHERE product_version_id IS NOT NULL;

-- Guarantee that at most one mapping per barcode can ever be marked primary.
CREATE UNIQUE INDEX uq_product_barcodes_single_primary
  ON public.product_barcodes (barcode)
  WHERE is_primary = true;

CREATE TRIGGER trg_product_barcodes_set_updated_at
  BEFORE UPDATE ON public.product_barcodes
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. Ingredients (`ingredients`) & Aliases (`ingredient_aliases`)
-- ----------------------------------------------------------------------------
-- Canonical ingredient dictionary and deterministic alias table.
-- Stores neutral identification metadata only (no safety judgments).

CREATE TABLE public.ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inci_name text NOT NULL CHECK (char_length(btrim(inci_name)) > 0),
  normalized_name text NOT NULL UNIQUE CHECK (
    normalized_name = lower(btrim(normalized_name)) AND char_length(normalized_name) > 0
  ),
  cas_number text,
  ec_number text,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.ingredients IS 'Canonical ingredient reference dictionary (INCI names and identifiers, no safety ratings).';
COMMENT ON COLUMN public.ingredients.normalized_name IS 'Lowercase trimmed INCI key used for deterministic matching.';

CREATE TRIGGER trg_ingredients_set_updated_at
  BEFORE UPDATE ON public.ingredients
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.ingredient_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id uuid NOT NULL REFERENCES public.ingredients(id) ON DELETE CASCADE,
  alias_name text NOT NULL CHECK (char_length(btrim(alias_name)) > 0),
  normalized_alias text NOT NULL CHECK (
    normalized_alias = lower(btrim(normalized_alias)) AND char_length(normalized_alias) > 0
  ),
  language_code text,
  alias_type text NOT NULL DEFAULT 'common_name' CHECK (
    alias_type IN ('common_name', 'inci_variant', 'synonym', 'translation', 'abbreviated', 'other')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_aliases_per_ingredient UNIQUE (ingredient_id, normalized_alias)
);

COMMENT ON TABLE public.ingredient_aliases IS 'Alternate names, translations, and spelling variants mapped deterministically to canonical ingredients.';

CREATE INDEX idx_ingredient_aliases_normalized ON public.ingredient_aliases (normalized_alias);
CREATE INDEX idx_ingredient_aliases_ingredient_id ON public.ingredient_aliases (ingredient_id);

CREATE TRIGGER trg_ingredient_aliases_set_updated_at
  BEFORE UPDATE ON public.ingredient_aliases
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 8. Product Version Ingredients (`product_ingredients`)
-- ----------------------------------------------------------------------------
-- Connects parsed ingredients to a specific `product_versions` row (never only
-- the master product), preserving label order and original raw token text.

CREATE TABLE public.product_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_version_id uuid NOT NULL REFERENCES public.product_versions(id) ON DELETE CASCADE,
  ingredient_id uuid REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  position integer NOT NULL CHECK (position >= 1),
  raw_ingredient_text text NOT NULL CHECK (char_length(btrim(raw_ingredient_text)) > 0),
  match_status text NOT NULL DEFAULT 'unmatched' CHECK (
    match_status IN ('exact_inci', 'alias_matched', 'manual_matched', 'unmatched', 'ambiguous')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_product_ingredients_version_position UNIQUE (product_version_id, position)
);

COMMENT ON TABLE public.product_ingredients IS 'Ordered ingredient entries for a specific product_version, preserving raw label tokens.';
COMMENT ON COLUMN public.product_ingredients.ingredient_id IS 'Nullable reference to canonical ingredients; stays NULL when unmatched rather than guessing.';
COMMENT ON COLUMN public.product_ingredients.position IS '1-based position in the original ingredient list.';

CREATE INDEX idx_product_ingredients_version_id ON public.product_ingredients (product_version_id);
CREATE INDEX idx_product_ingredients_ingredient_id ON public.product_ingredients (ingredient_id);

CREATE TRIGGER trg_product_ingredients_set_updated_at
  BEFORE UPDATE ON public.product_ingredients
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 9. Evidence Records (`evidence_records`)
-- ----------------------------------------------------------------------------
-- Stores provenance, raw source snapshots, retrieval timestamps, and
-- verification status. Designed to append new observations rather than
-- silently overwriting conflicting evidence.

CREATE TABLE public.evidence_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_source_id uuid NOT NULL REFERENCES public.data_sources(id) ON DELETE RESTRICT,
  product_id uuid REFERENCES public.products(id) ON DELETE RESTRICT,
  product_version_id uuid REFERENCES public.product_versions(id) ON DELETE RESTRICT,
  barcode text,
  external_record_id text,
  source_url text,
  original_product_name text,
  original_brand text,
  original_category text,
  original_ingredient_text text,
  original_variant_info text,
  raw_payload jsonb,
  evidence_status text NOT NULL CHECK (
    evidence_status IN (
      'Source-reported',
      'Label-confirmed',
      'Reference-matched',
      'Conflicting',
      'Incomplete',
      'Needs review'
    )
  ),
  conflict_notes text,
  supersedes_evidence_id uuid REFERENCES public.evidence_records(id) ON DELETE RESTRICT,
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_evidence_version_requires_product
    CHECK (product_version_id IS NULL OR product_id IS NOT NULL),
  CONSTRAINT fk_evidence_version_matches_product
    FOREIGN KEY (product_version_id, product_id)
    REFERENCES public.product_versions(id, product_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE public.evidence_records IS 'Immutable-by-convention provenance log preserving source data, retrieval times, and conflicts.';
COMMENT ON COLUMN public.evidence_records.raw_payload IS 'Original JSON payload returned by the external source (e.g. Open Beauty Facts).';
COMMENT ON COLUMN public.evidence_records.supersedes_evidence_id IS 'Optional pointer to an earlier evidence record so updates preserve history instead of deleting.';
COMMENT ON COLUMN public.evidence_records.evidence_status IS 'Verification state of this observation; Open Beauty Facts imports start as Source-reported.';

CREATE INDEX idx_evidence_records_product_retrieved ON public.evidence_records (product_id, retrieved_at DESC);
CREATE INDEX idx_evidence_records_version_retrieved ON public.evidence_records (product_version_id, retrieved_at DESC);
CREATE INDEX idx_evidence_records_barcode ON public.evidence_records (barcode);
CREATE INDEX idx_evidence_records_source_id ON public.evidence_records (data_source_id);
CREATE INDEX idx_evidence_records_status ON public.evidence_records (evidence_status);

CREATE TRIGGER trg_evidence_records_set_updated_at
  BEFORE UPDATE ON public.evidence_records
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 10. User Shelf / Inventory (`user_products`)
-- ----------------------------------------------------------------------------
-- Tracks the products an individual user owns, along with dates and status.
-- Deleting a user_products row removes it only from that user's shelf and
-- never deletes the shared catalogue product.

CREATE TABLE public.user_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_version_id uuid REFERENCES public.product_versions(id) ON DELETE RESTRICT,
  custom_nickname text,
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('unopened', 'active', 'finished', 'expired', 'discarded', 'archived')
  ),
  purchased_at date,
  opened_at date,
  expires_at date,
  period_after_opening_months integer CHECK (
    period_after_opening_months IS NULL OR period_after_opening_months > 0
  ),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_user_products_version_matches_product
    FOREIGN KEY (product_version_id, product_id)
    REFERENCES public.product_versions(id, product_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE public.user_products IS 'Personal shelf entries linking an individual user to shared catalogue products.';
COMMENT ON COLUMN public.user_products.product_version_id IS 'Optional specific formulation owned by the user; must belong to product_id when set.';
COMMENT ON COLUMN public.user_products.period_after_opening_months IS 'Optional Period After Opening (PAO) duration in months.';

CREATE INDEX idx_user_products_user_id ON public.user_products (user_id);
CREATE INDEX idx_user_products_user_status ON public.user_products (user_id, status);
CREATE INDEX idx_user_products_product_id ON public.user_products (product_id);

CREATE TRIGGER trg_user_products_set_updated_at
  BEFORE UPDATE ON public.user_products
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 11. Row Level Security (RLS) & Access Policies
-- ----------------------------------------------------------------------------
-- Enable RLS on ALL tables so access is denied by default unless explicitly
-- permitted by a policy.

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_barcodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evidence_records ENABLE ROW LEVEL SECURITY;

-- ---- User-specific table policies: `profiles` ----
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

CREATE POLICY profiles_insert_own
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

CREATE POLICY profiles_update_own
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- ---- User-specific table policies: `user_products` ----
CREATE POLICY user_products_select_own
  ON public.user_products
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY user_products_insert_own
  ON public.user_products
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY user_products_update_own
  ON public.user_products
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY user_products_delete_own
  ON public.user_products
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---- Shared catalogue & evidence policies (read-only for authenticated users) ----
-- Ordinary users cannot INSERT, UPDATE, or DELETE shared catalogue records.
-- Trusted backend code using the Supabase secret key performs catalogue writes.

CREATE POLICY data_sources_select_authenticated
  ON public.data_sources
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY products_select_authenticated
  ON public.products
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY product_versions_select_authenticated
  ON public.product_versions
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY product_barcodes_select_authenticated
  ON public.product_barcodes
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY ingredients_select_authenticated
  ON public.ingredients
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY ingredient_aliases_select_authenticated
  ON public.ingredient_aliases
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY product_ingredients_select_authenticated
  ON public.product_ingredients
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY evidence_records_select_authenticated
  ON public.evidence_records
  FOR SELECT
  TO authenticated
  USING (true);

-- ----------------------------------------------------------------------------
-- 12. Explicit Table Privileges (Defense in Depth Beyond RLS)
-- ----------------------------------------------------------------------------
-- Supabase default privileges in `public` can grant broad table permissions to
-- `anon` and `authenticated`. Revoke all table privileges from PUBLIC, `anon`,
-- and `authenticated`, then grant only the exact minimum required privileges.
-- Privileged backend roles (`service_role` and table owner) retain full access.

REVOKE ALL ON TABLE
  public.profiles,
  public.user_products,
  public.data_sources,
  public.products,
  public.product_versions,
  public.product_barcodes,
  public.ingredients,
  public.ingredient_aliases,
  public.product_ingredients,
  public.evidence_records
FROM PUBLIC, anon, authenticated;

-- User-owned tables (further restricted per row by RLS policies above).
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_products TO authenticated;

-- Shared catalogue & provenance tables (strictly read-only for authenticated users).
GRANT SELECT ON TABLE
  public.data_sources,
  public.products,
  public.product_versions,
  public.product_barcodes,
  public.ingredients,
  public.ingredient_aliases,
  public.product_ingredients,
  public.evidence_records
TO authenticated;

COMMIT;
