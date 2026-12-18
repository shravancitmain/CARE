# CARE — Personal Care Management Application

CARE helps you organise the personal care products you own (skincare, haircare, body care, oral care, and personal hygiene), inspect ingredients and product source evidence, and manage your personal shelf.

> **Important:** CARE does not use AI or machine learning for recommendations or safety judgments, and never treats catalogue data as a guarantee that a product is safe for you.

---

## Project Structure

- `frontend/` — React + TypeScript + Vite web interface
- `backend/` — Node.js + TypeScript + Express REST API
  - `src/routes/` — API endpoint definitions
  - `src/services/` — Business logic
  - `src/integrations/` — External service connectors (n8n, Supabase)
  - `src/middleware/` — Validation, authentication, and error handling
  - `src/types/` — Shared TypeScript types
  - `src/tests/` — Automated backend tests
- `supabase/migrations/` — ordered PostgreSQL schema and catalogue migrations

---

## Prerequisites

1. **Node.js** (v20 or newer recommended) and **npm**
2. **Git**

---

## Local Setup (Phase 1)

1. Copy `.env.example` to `.env` in the project root (`care/.env`):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Install dependencies for both the backend and frontend:
   ```powershell
   npm --prefix backend install
   npm --prefix frontend install
   ```
3. Start the backend server (runs on `http://localhost:4000`):
   ```powershell
   npm run dev:backend
   ```
4. In a second terminal, start the frontend app (runs on `http://localhost:5173`):
   ```powershell
   npm run dev:frontend
   ```
5. Open `http://localhost:5173` in your browser. You should see the CARE interface and a green status confirming it is connected to the backend.

---

## Running Tests

```powershell
npm test
```

---

## Product Catalogue Setup

The initial CARE schema migration creates the existing catalogue and shelf tables. Do not rerun it on a database where those tables already exist. Apply the newer numbered migrations (`202612140002` through `202612140004`) in order after migration 001. The external lookup job migration (`202612150001`) must be applied after 004 before using external product lookup. Apply migrations manually in the Supabase SQL Editor; CARE never runs them automatically.

Configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` in the root `.env`. The secret key is used only by the backend for shared catalogue writes; never add it to a `VITE_` variable or browser code. Catalogue API requests require a verified user JWT. Catalogue reads and My Shelf access remain restricted by the existing RLS policies.

Manual product, version, barcode, and ingredient records are saved as **Needs review**. Barcode lookups return all recorded mappings; CARE does not choose a product version or mark a barcode as primary automatically. Ingredient text is preserved as entered, and ingredient matches or aliases are added only when explicitly supplied.

Shared ingredient and alias editing is additionally restricted to the comma-separated Supabase Auth user IDs in `CATALOGUE_INGREDIENT_EDITOR_USER_IDS`. Leave it empty to deny all ingredient writes. This allowlist is backend-only and does not change catalogue reads or My Shelf access.

---

## External Product Data Integration

The external lookup flow is CARE frontend → authenticated CARE backend → optional n8n workflow → Open Beauty Facts → CARE backend validation and exact matching → Supabase evidence and lookup-job records. n8n transfers data only; it must not write to Supabase. CARE remains the authority for catalogue decisions and uses deterministic matching only.

Open Beauty Facts is the first product source. CARE validates GTIN/EAN/UPC check digits, retains field states (`absent`, `empty`, `malformed`, or `present`), and preserves the original response in an append-only `evidence_records` row. External data is never marked **Label-confirmed** and never overwrites existing product/version/barcode data. CARE does not automatically create products, versions, barcodes, canonical ingredients, or aliases; extracted ingredient rows are attached only to a uniquely matched existing version when that version has no recorded formulation. Ingredient text is split conservatively and matched only against exact canonical names or registered aliases; unresolved tokens stay unresolved and all matches remain unverified. Ambiguous barcode mappings, duplicate product records, reformulations, and cross-source field differences are surfaced for review instead of merged or arbitrarily selected.

Ingredient enrichment uses deterministic canonical-name/alias matching. For uniquely matched ingredients, CARE can retrieve compound properties and source-attributed annotations from PubChem PUG REST/PUG View and preserve the original payload, retrieval date, source attribution, and any supplied license URL in the existing ingredient-reference tables. A CIR label is shown only when PubChem explicitly attributes that annotation to CIR. These references are not product-specific or individualized safety conclusions.

### Environment configuration

The backend reads these values from the root `.env`:

- `N8N_WEBHOOK_URL` — optional n8n product lookup webhook.
- `N8N_WEBHOOK_SECRET` — backend-to-n8n Bearer credential.
- `N8N_CALLBACK_SECRET` — separate secret sent in the `X-CARE-Callback-Secret` header by n8n to authenticate callbacks.
- `N8N_TIMEOUT_MS` — n8n request timeout; retries are bounded to three attempts.
- `OPEN_BEAUTY_FACTS_CONTACT_EMAIL` — contact address included in CARE's identifying User-Agent for direct Open Beauty Facts requests.
- `EXTERNAL_SOURCE_TIMEOUT_MS` — direct Open Beauty Facts timeout; transient failures use at most three attempts, with documented `Retry-After` delays honored when bounded.

The direct barcode connector uses the Open Beauty Facts API v3.6 product endpoint and requests only barcode, product name, brand, ingredient text, quantity, packaging, category tags, and country tags. Name discovery currently uses the legacy `/cgi/search.pl` keyword endpoint because `/api/v3/search` is not implemented and the structured v2 endpoint does not provide full-text keyword search. Open Beauty Facts documents this legacy endpoint but does not recommend it for new integrations; treat it as a compatibility path and replace it if a supported beauty-product keyword-search API becomes available. Discovery requests are serialized and rate-limited. Direct requests are spaced by at least 4.1 seconds per backend process; this is a conservative process-local limit, so deployments with multiple backend instances must coordinate their aggregate traffic. Configure any n8n workflow to respect Open Beauty Facts' published rate limits as well.

Keep the webhook secrets in backend-only environment variables. Do not use `VITE_` names, include secrets in request bodies, or log request headers. Use HTTPS for deployed n8n URLs. Configure the n8n workflow to accept a JSON request with `requestId`, `source`, `barcode`, and `timestamp`; retrieve the requested source data; then either respond with HTTP 202/204 or `{ "accepted": true }` and POST the callback payload below. The workflow must not write to Supabase.

When n8n is not configured in local development, CARE uses the direct Open Beauty Facts connector. If a configured n8n service is unavailable, CARE may use that same direct connector only outside production. The API response and UI identify the retrieval path and fallback reason; failures are not silently disguised. In production, configure n8n or the lookup is rejected.
Partial or invalid n8n configuration is treated as a configuration error and does not trigger the direct fallback.

### API

- `POST /api/integrations/product-lookup` — authenticated. JSON body: `{ "barcode": "<valid GTIN/EAN/UPC>", "source": "open_beauty_facts" }`. Returns a completed result for direct/immediate lookups or HTTP 202 with a job ID while n8n is processing.
- `GET /api/integrations/product-search?q=<name-or-brand>` — authenticated. Searches configured discovery connectors (currently Open Beauty Facts) and returns source-reported candidates with deterministic catalogue matching and source-conflict information. Search results are not persisted; use a valid Open Beauty Facts barcode to continue through the existing v3.6 lookup and evidence workflow.
- `GET /api/integrations/jobs/:id` — authenticated and RLS-scoped to the job owner; returns status, safe error information, retrieval path, and validated result.
- `POST /api/integrations/n8n/callback` — server-to-server only. Requires `X-CARE-Callback-Secret` and a validated JSON payload:

  ```json
  {
    "requestId": "the-request-id-from-the-webhook",
    "source": "open_beauty_facts",
    "barcode": "valid-requested-barcode",
    "retrievedAt": "2026-12-15T00:00:00.000Z",
    "rawResponse": {}
  }
  ```

Callbacks are idempotent by request ID, and a callback must match the source and barcode recorded on its job. A request ID alone is not authentication. Job status and evidence writes use the backend-only catalogue admin client; user-owned shelf requests continue to use the user's JWT and existing RLS.

Manufacturer product discovery is an extension point, not an enabled integration. A connector can be registered only with an explicit permission reference via `createAuthorizedManufacturerConnector`; no manufacturer API or automated website access is assumed or configured. Existing external lookup jobs and evidence persistence currently support Open Beauty Facts only.

### Local development and tests

1. Apply `202612150001_external_data_jobs.sql` manually after migrations 001–004.
2. Leave n8n variables empty to exercise the clearly identified direct Open Beauty Facts development path, or configure a local HTTPS-capable n8n workflow and its two distinct secrets.
3. Sign in, open **Add Product**, search by product name/brand to compare catalogue and Open Beauty Facts discovery results, or search a valid barcode in CARE's catalogue and choose **Search Open Beauty Facts** to request external data.
4. Run `npm --prefix backend test`, `npm --prefix backend run typecheck`, `npm --prefix backend run build`, `npm --prefix frontend run typecheck`, and `npm --prefix frontend run build`.

The product-detail and ingredient-enrichment workflows use PubChem with deterministic ingredient matching. Migration `202612150003_pubchem_reference_source.sql` registers the PubChem source and must be applied manually before reference persistence; it has been applied for the current CARE environment. CARE does not execute migrations.

My Shelf reads and edits only the authenticated user's `user_products` rows under the existing RLS policies. It supports status, purchase/opened/expiry dates, PAO duration, notes, filtering, and sorting. The PAO date is calculated deterministically from the opened date and duration; it is displayed separately from any user-entered expiry date.

Unit tests mock external HTTP calls. They do not prove that a live n8n workflow is configured or reachable. The Open Beauty Facts search endpoint was live-checked, but the CARE connector still requires a valid `OPEN_BEAUTY_FACTS_CONTACT_EMAIL` for its identifying User-Agent.

### Ingredient reference sources

CARE exposes an authenticated reference-source directory for CosIng, Cosmetic Ingredient Review (CIR), CosmeticsInfo, and INKEEDecoder (formerly INCI Decoder). Their roles remain distinct; CIR assessments are not treated as equivalent to CosIng nomenclature or general ingredient descriptions. A reference listing is not a safety conclusion.

- **CosIng:** approved catalogue contributors can preview and import the European Commission's official CSV exports for Annexes II–VI. These exports cover regulatory annexes, not the full CosIng ingredient inventory, and do not provide a general ingredient-functions dataset. The importer validates the source headers, preserves each row and source URL, records retrieval/import provenance, uses deterministic matching, and persists through the existing atomic reference-import RPC. CosIng is informational and non-legally-binding; an annex reference is not an ingredient or product safety conclusion.
- **CIR:** manual consultation only. Its robots policy specifies a crawl delay and disallows search paths; CARE does not automate requests to this site.
- **CosmeticsInfo:** manual consultation only. Its robots policy does not grant content reuse rights, and no official API or licensed data feed was verified.
- **INKEEDecoder:** manual consultation only. Its robots file permits some crawling, but that is not a content reuse license; no official API or reuse license was verified.
- **openFDA:** no cosmetics-specific API endpoint or dataset was verified. CARE does not substitute food-complaint or drug data for cosmetics ingredient evidence.

The authenticated endpoints `GET /api/integrations/ingredient-sources` and `GET /api/integrations/ingredient-sources/:source` return each source's role, official URL, access method, and availability. `POST /api/integrations/ingredient-reference-imports/cosing-official/preview` downloads and validates the five CosIng annex exports for an authorized contributor. `POST /api/integrations/ingredient-reference-imports/cosing-official` re-fetches the exports, verifies the preview fingerprint, then persists through the existing atomic import RPC. Both endpoints require the existing contributor allowlist and have a dedicated rate limit. No schema migration or new environment variable is required.

### Ingredient reference imports

Approved contributors can preview and import legitimately obtained reference records through the backend. The import service accepts JSON arrays, CSV text, or one manually supplied JSON record, together with an explicit field mapping. Source adapters restrict which fields can be mapped for each source; CARE does not assume a vendor file format or retrieve these sources automatically.

- `POST /api/integrations/ingredient-reference-imports/preview` validates the request, checks deterministic matches against existing canonical names, aliases, and supported identifiers, and returns row errors, duplicate/conflict counts, and a preview. It does not write database records.
- `POST /api/integrations/ingredient-reference-imports` performs the same validation and matching, then persists an append-only import batch and source observations. It never writes product formulations, canonical ingredient descriptions, or `ingredient_aliases`.

Both routes require a verified user JWT and membership in the backend-only `CATALOGUE_INGREDIENT_EDITOR_USER_IDS` allowlist. The import request uses `sourceCode`, `inputFormat` (`csv`, `json`, or `manual`), `content`, and `fieldMapping`. `sourceName` and either a row-mapped `sourceUrl` or `defaultSourceUrl` are required. The field mapping maps CARE field names to CSV column names or JSON object paths. Optional `originalFilename` and `datasetVersion` are retained as batch metadata. Inputs are limited to 900 KB and 5,000 rows.

New records retain the original input row, source URL, retrieval time, source identifiers, publication date, and any supplied descriptions, functions, assessments, and references. The citation URL must use HTTPS and a host registered for the selected source; external domains are not accepted as that source's record URL. Matching is exact and deterministic; unresolved or ambiguous names stay unlinked. Re-imports with identical source URLs and mapped observations are deduplicated independent of retrieval time, while changed source URLs, mapped observations, and disagreements remain separate observations for review. New records remain unverified and pending review; they are not product evidence and do not imply safety. Dry-run previews are not persisted.

Migration `202612150002_ingredient_reference_imports.sql` must be reviewed and manually applied after the preceding CARE migrations before these import routes can persist or match against the new reference tables. CARE does not execute migrations. The migration adds separate import, observation, source-name, and conflict-group tables; it does not modify existing ingredient or product-formulation tables or their policies. Backend tests can be run with `npm --prefix backend test`.
