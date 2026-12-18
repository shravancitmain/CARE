# CARE dataset imports

The contributor-only importer stages openFDA UNII and paired PubChem/CIR observations in this
prototype. It does not create CARE ingredients, approve names or identifiers, or expose staged
CIR content to normal users. FDA SRS imports, controls, recovery and identifier reconciliation
are unavailable. Historical SRS jobs remain visible for auditability, but are read-only.

## Local setup

1. Review the dataset import migrations, including
   `supabase/migrations/202612150005_dataset_import_jobs.sql`,
   `supabase/migrations/202612160001_recover_failed_dataset_import_jobs.sql`, and
   `supabase/migrations/202612160002_verify_dataset_import_snapshots.sql`, plus
   `supabase/migrations/202612170001_restrict_dataset_imports_to_prototype.sql` and
   `supabase/migrations/202612170002_enforce_prototype_srs_boundary.sql`. They are not applied by
   the backend or frontend. This repository currently has no `supabase/config.toml`,
   so the CLI workflow requires initializing and configuring Supabase first.
2. For a disposable local Supabase project, from the repository root run `supabase init` once,
   configure the generated local project, then run `supabase start` and `supabase migration up`.
   Verify the CLI is targeting the local stack before applying anything. Do not link or push this
   migration to a remote project without explicit approval.
3. Keep original source datasets unchanged and outside Git. Set
   `CARE_DATASET_IMPORT_DIRECTORY` in the backend environment to a staging root with this layout:

   ```text
   CARE_DATASET_IMPORT_DIRECTORY/
     fda-unii/
       other-unii-0001-of-0001.json
     pubchem-cir-fresh/
       manifest.json
       cosmetics/page-1.json ... page-7.json
       uses/page-1.json ... page-7.json
   ```

   The UNII source may be gzip-compressed. The backend does not move or copy source files
   automatically; prepare the staging layout without changing the original files. The CIR
   collection may instead be directly at the configured root. Keep the backend root on persistent
   storage that is available to its worker.
4. Configure the backend's existing Supabase URL and secret key only in the backend environment.
   Configure `CATALOGUE_INGREDIENT_EDITOR_USER_IDS` with approved contributor user IDs. Never put
   the secret key in Vite variables or frontend code.
5. Restart the backend. The worker starts only when the dataset directory and backend Supabase
   configuration are present. Contributors can open **Dataset Imports** in CARE to inspect files,
   queue jobs, monitor progress, pause/resume/cancel jobs, and inspect failures. Identifier
   reconciliation remains disabled in prototype mode. Local discovery support does not mean a
   database import has completed or that migrations have been applied to a remote project.

## Prototype exclusions

FDA SRS is excluded from prototype imports and reconciliation. The backend rejects new SRS jobs,
SRS recovery, and SRS pause/resume/cancel actions. Historical SRS jobs remain readable, including
their checkpoints and failure reports. The worker refuses to claim SRS jobs. Identifier
reconciliation is disabled and must not be used to infer direct UNII-to-CIR relationships.

## Supported CIR input formats

The legacy format remains supported when no fresh page collection is configured: one Cosmetics
JSON file and one Uses JSON file, using the existing exact PubChem filenames or their `.gz`
equivalents. They may be placed at the import root or in the existing nested
`<filename>/<filename>` layout. Both files are required. Legacy records retain the original
annotation objects in `original_records`.

The page-collection format uses the seven-page dataset layout:

```text
pubchem-cir-fresh/
  cosmetics/page-1.json ... page-7.json
  uses/page-1.json ... page-7.json
  manifest.json
```

The importer checks for a manifest at the configured root and under `pubchem-cir-fresh/`.
When a valid fresh collection and legacy files are both present, it selects the manifest-validated
collection and reports that the legacy inputs were ignored. Multiple fresh manifests, duplicate
copies of an expected source file, page files without a manifest, or an invalid collection make
the CIR option unavailable; the importer does not silently fall back to legacy files. If no fresh
collection is configured, a complete legacy pair remains selectable. Missing UNII files are
reported as unavailable with the supported locations. Resolved source and page paths must remain
inside the configured root; symlink escapes are rejected.

The manifest is required and must declare `schemaVersion: 1`,
`status: "retrieval_complete"`, the exact CIR source name, the observed source-filter status,
the PubChem endpoint template, and a consistent `expectedPages` value for both headings. Each
category must list every page in order and provide its heading, page and total-page numbers,
request URL, HTTP status, JSON content type, retrieval timestamp, byte size, annotation count,
source-name counts, validation status, SHA-256 and relative file path. The collection validator
also checks the category validation summary, every page's actual response metadata and hash,
every annotation's ANID and exact `SourceName`, and the import job's pinned source-file metadata.
Missing, extra, duplicate, malformed or inconsistent pages reject the collection; a missing field
is never inferred.

The `source=Cosmetic%20Ingredient%20Review%20(CIR)` query parameter is experimentally observed
PubChem behavior, not a documented API contract. A successful retrieval-completeness validation
does not establish an independently repeated or frozen PubChem snapshot. Do not describe the
resulting files as a permanent or authoritative snapshot.

Both formats require `SourceName` to equal exactly `Cosmetic Ingredient Review (CIR)` and require
a positive integer ANID or its digit-string representation. Pairing uses the existing ANID key
conversion (positive numeric IDs become their decimal string); it does not normalize names or
match by text. Raw ANID values and annotation fields remain in source evidence. Unmatched
Cosmetics/Uses observations are retained and reported in the completed job's warning summary.
Duplicate ANIDs within a page collection reject the input; legacy duplicate source observations
remain represented rather than being silently dropped.

For page collections, each imported source observation keeps its own source-file ID, heading, row
number, page number, original page metadata, request URL and parameters, retrieval time, response
SHA-256, manifest SHA-256, filename and relative path. The exact annotation JSON object is stored
inside `original_records` with that provenance envelope. Cosmetics and Uses provenance remains
separate, including when both observations are paired into one staged annotation. The original
page response files stay unchanged in the configured directory and are not uploaded to PostgreSQL.

Each raw page and each legacy input is limited to 16 MiB; the manifest is limited to 1 MiB and a
page collection to 64 MiB total. The legacy `.gz` path retains its 16 MiB decompressed-output
limit. Page collections are validated as uncompressed JSON. CIR persistence remains capped at
100 records and 512 KiB of normalized data per batch. The complete collection is validated and
its source hashes pinned before the first data batch; interrupted processing after worker lease
expiry can resume from the committed checkpoint. A paused UNII or CIR job can be resumed. A
terminal failed UNII or CIR job currently cannot be recovered: the prototype recovery RPC is
disabled, and no failed-to-queued database transition is available. Completed and cancelled jobs
are terminal as well. Earlier committed batches may remain in private staging, but a failed job is
not marked complete. Do not retry it by changing its source files or by treating it as recovered.
A future recovery must verify every original source checksum and, for CIR, the pinned manifest
hash; unavailable or changed sources must be rejected rather than substituted. A database
migration and corresponding checksum-, manifest-, checkpoint-, lease-, and state-validated RPC
are required before terminal failed-job recovery can be enabled. FDA SRS recovery remains
unavailable.

## Import order

1. Queue **FDA UNII/name listing**.
2. After reviewing the dataset option and validating its source collection, queue **PubChem CIR
   annotations** only with explicit operational approval. The importer merges Cosmetics and Uses
   by ANID and records each heading's independent source-file and row provenance.
No direct UNII-to-CIR match is generated. UNII and CIR observations remain separate staged
datasets and do not create canonical ingredients or aliases. Reconciliation is disabled.

The worker streams large FDA JSON arrays, optionally decompresses `.gz` inputs, and batches at
most 100 observations and 512 KiB of normalized data per database call. Before parsing an FDA
file, it copies the source to a private temporary snapshot while computing SHA-256, verifies that
snapshot against the pinned checksum, and parses only that snapshot. Ensure the backend temporary
volume has enough free space for an additional copy of the largest source file. CIR legacy gzip
files are decompressed with a 16 MiB output limit. Checkpoints commit atomically with each batch.
Resume re-reads and skips previously committed rows, so source files must remain available and
unchanged under the configured directory. The worker verifies pinned source checksums during
processing; CIR jobs also pin the manifest hash in the dataset version. These checks do not make a
terminal failed job recoverable under the current database boundary.

The configured dataset directory must be on persistent storage shared by the backend worker
across restarts. A malformed record with balanced JSON object boundaries is quarantined;
structurally broken JSON that prevents safe boundary recovery fails the file rather than guessing
where the next record begins.
Transient database/network failures retry a batch at most twice after the initial attempt. A
database batch ledger makes those retries idempotent, including progress counters and checkpoints.

## Data and publishing limits

- Historical FDA SRS observations may remain in private staging. Prototype imports and cross-dataset
  reconciliation do not use them.
- PubChem/CIR annotations are also private staging, and CIR reuse conditions have not been
  verified. Do not publish the text or promote it to the shared ingredient-reference tables until
  the applicable reuse terms have been confirmed.
- CID and UNII values remain namespaced source observations. No automatic CARE ingredient,
  alias, identifier approval, product version, or product-ingredient association is created.
- The source archive is not copied into PostgreSQL or modified by the worker. Retain the original
  files separately with their checksums and source metadata.

The current implementation is a local, backend-mounted-file workflow. It does not provide
Supabase Storage upload, multi-host shared object storage, direct CIR publication, or an approval
screen for linking staged observations to canonical ingredient candidates. Those require
additional operational and identity-review work before user-facing enrichment.
