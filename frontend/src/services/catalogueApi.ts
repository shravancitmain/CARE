import { supabase } from '../integrations/supabaseClient';
import type { CareCategory } from '../types/care';

export interface CatalogueProduct {
  id: string;
  canonical_name: string;
  brand: string | null;
  category: CareCategory;
  image_url: string | null;
  verification_status: string;
}

export interface BarcodeMatch {
  id: string;
  barcode: string;
  barcode_type: string | null;
  product_id: string;
  product_version_id: string | null;
  is_primary: boolean;
  product: CatalogueProduct | null;
  version: {
    id: string;
    product_id: string;
    version_label: string | null;
    market_region: string | null;
    net_content: string | null;
    verification_status: string;
  } | null;
}

export interface ManualProductInput {
  canonical_name: string;
  brand: string;
  category: CareCategory;
  barcode: string;
  barcode_type: string;
  version_label: string;
  market_region: string;
  net_content: string;
  original_ingredient_text: string;
  ingredient_text_language: string;
  source_url: string;
}

export interface ManualVersionInput {
  barcode: string;
  barcode_type: string;
  version_label: string;
  market_region: string;
  net_content: string;
  original_ingredient_text: string;
  ingredient_text_language: string;
  source_url: string;
}

export interface ManualBarcodeInput {
  barcode: string;
  barcode_type: string;
  product_version_id: string;
  source_url: string;
}

export interface ManualIngredientInput {
  inci_name: string;
  cas_number: string;
  ec_number: string;
  raw_ingredient_text: string;
  position: number;
  alias_name: string;
  language_code: string;
  alias_type: string;
  source_url: string;
}

export interface CatalogueProductDetails {
  product: CatalogueProduct;
  versions: Array<{
    id: string;
    version_label: string | null;
    market_region: string | null;
    net_content: string | null;
    original_ingredient_text: string | null;
    ingredient_text_language: string | null;
    verification_status: string;
    is_current: boolean;
    ingredients: Array<{
      id: string;
      position: number;
      raw_ingredient_text: string;
      match_status: string;
      ingredient: {
        inci_name: string;
        cas_number: string | null;
        ec_number: string | null;
        description: string | null;
      } | null;
      aliases: Array<{
        alias_name: string;
        language_code: string | null;
        alias_type: string;
      }>;
      references: IngredientReferenceRecord[];
    }>;
  }>;
  evidence: Array<{
    id: string;
    barcode: string | null;
    source_url: string | null;
    original_product_name: string | null;
    original_ingredient_text: string | null;
    evidence_status: string;
    conflict_notes: string | null;
    retrieved_at: string;
    source: {
      name: string;
      source_type: string;
    } | null;
  }>;
  barcodes: Array<{
    id: string;
    barcode: string;
    barcode_type: string | null;
    product_version_id: string | null;
    is_primary: boolean;
  }>;
}

export interface PubChemAnnotation {
  heading: string;
  description: string | null;
  sectionUrl: string | null;
  name: string | null;
  text: string[];
  citations: Array<{ citation: string; publicationDate: string | null }>;
  reference: {
    referenceNumber: number;
    sourceName: string | null;
    sourceId: string | null;
    name: string | null;
    description: string | null;
    url: string | null;
    licenseUrl: string | null;
    citation: string | null;
    publicationDate: string | null;
  } | null;
}

export interface ManualIngredientEnrichment {
  status: 'found' | 'not_found' | 'ambiguous' | 'failed' | 'unavailable';
  cid: number | null;
  cacheHit: boolean | null;
  sourceUrl: string | null;
  errorCode: string | null;
}

export interface IngredientReferenceRecord {
  id: string;
  source_ingredient_name: string;
  source_url: string;
  source_description: string | null;
  source_functions: string[];
  regulatory_references: unknown[];
  supporting_references: unknown[];
  assessment_title: string | null;
  assessment_conclusion: string | null;
  assessment_limitations: string | null;
  publication_date: string | null;
  retrieved_at: string;
  verification_status: string;
  review_status: string;
  source: { code: string; name: string; source_type: string } | null;
  pubChem: {
    status: 'found' | 'not_found' | 'ambiguous';
    normalizedName: string;
    retrievedAt: string;
    cid: number | null;
    title: string | null;
    properties: Array<{
      CID: number;
      Title?: string;
      IUPACName?: string;
      MolecularFormula?: string;
      InChIKey?: string;
    }>;
    identifiers: Array<{
      type: 'CAS' | 'EC';
      value: string;
      reference: PubChemAnnotation['reference'];
    }>;
    annotations: PubChemAnnotation[];
    cirAnnotations: PubChemAnnotation[];
    sourceUrl: string | null;
  } | null;
}

export interface PubChemIngredientSummary {
  status: 'found' | 'not_found' | 'ambiguous';
  normalizedName: string;
  retrievedAt: string;
  cid: number | null;
  title: string | null;
  properties: Array<{
    CID: number;
    Title?: string;
    IUPACName?: string;
    MolecularFormula?: string;
    InChIKey?: string;
  }>;
  identifiers: Array<{
    type: 'CAS' | 'EC';
    value: string;
    reference: PubChemAnnotation['reference'];
  }>;
  annotations: PubChemAnnotation[];
  cirAnnotations: PubChemAnnotation[];
  sourceUrl: string | null;
  ingredientId: string;
  ingredientName: string;
  cacheHit: boolean;
  errorCode: string | null;
}

export interface ExternalField<T> {
  state: 'absent' | 'empty' | 'malformed' | 'present';
  value: T | null;
  verification: 'unverified';
}

export interface ExternalLookupResult {
  source: { code: string; name: string; baseUrl: string };
  retrievalPath: 'n8n' | 'direct_open_beauty_facts' | 'direct_open_beauty_facts_fallback';
  fallbackReason: 'n8n_unavailable' | 'n8n_not_configured' | null;
  product: {
    requestedBarcode: string;
    retrievedAt: string;
    productFound: boolean;
    externalRecordId: ExternalField<string>;
    returnedBarcode: ExternalField<string>;
    productName: ExternalField<string>;
    brand: ExternalField<string>;
    ingredientText: ExternalField<string>;
    quantity: ExternalField<string>;
    packaging: ExternalField<string>;
    categories: ExternalField<string[]>;
    countries: ExternalField<string[]>;
    sourceUrl: string;
  };
  validation: {
    valid: boolean;
    barcodeValid: boolean;
    barcodeMatches: boolean | null;
    issues: Array<{ field: string; state: string; code: string }>;
  };
  matching: {
    candidates: Array<{
      productId: string;
      productName: string;
      brand: string | null;
      versionId: string | null;
      versionLabel: string | null;
      marketRegion: string | null;
      netContent: string | null;
      exactBarcode: boolean;
      exactName: boolean;
      brandConsistent: boolean | null;
      marketRegionMatches: boolean | null;
      quantityMatches: boolean | null;
      ingredientTextMatches: boolean | null;
    }>;
    ambiguous: boolean;
    duplicateProducts: boolean;
    possibleReformulations: boolean;
    conflictingBarcodeMappings: boolean;
  };
  sourceConflicts: Array<{
    productId: string;
    productVersionId: string | null;
    field: 'product_name' | 'brand' | 'ingredient_text';
    existingSourceCode: string;
    existingSourceName: string;
    existingSourceUrl: string | null;
    existingRetrievedAt: string;
  }>;
  sourceConflictError: string | null;
  ingredients: Array<{
    position: number;
    rawText: string;
    canonicalIngredientId: string | null;
    canonicalName: string | null;
    matchStatus: 'exact_inci' | 'alias_matched' | 'ambiguous' | 'unmatched';
    verification: 'unverified';
  }>;
  ingredientReferences: PubChemIngredientSummary[];
  ingredientReferenceError: string | null;
  ingredientEnrichment: {
    productVersionId: string;
    extractedCount: number;
    matchedCount: number;
    unmatchedCount: number;
    ambiguousCount: number;
    insertedCount: number;
    formulationAlreadyRecorded: boolean;
    pubChemReferences: PubChemIngredientSummary[];
  } | null;
  ingredientEnrichmentError: string | null;
  evidenceStatus: 'Source-reported' | 'Conflicting' | 'Incomplete' | 'Needs review';
}

export interface ExternalProductDiscoveryCandidate {
  source: { code: string; name: string; baseUrl: string };
  externalRecordId: string | null;
  barcode: string | null;
  barcodeValid: boolean;
  productName: string | null;
  brand: string | null;
  ingredientText: string | null;
  quantity: string | null;
  packaging: string | null;
  categories: string[] | null;
  countries: string[] | null;
  sourceUrl: string;
  retrievedAt: string;
  matching: ExternalLookupResult['matching'];
  sourceConflicts: ExternalLookupResult['sourceConflicts'];
  sourceConflictError: string | null;
}

export interface ExternalProductSearchSourceError {
  source: string;
  sourceName: string;
  errorCode: string;
}

export interface ExternalProductSearchResult {
  candidates: ExternalProductDiscoveryCandidate[];
  sourceErrors: ExternalProductSearchSourceError[];
}

export interface ExternalLookupJob {
  id: string;
  request_id: string;
  barcode: string;
  source: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'needs_review';
  attempt_count: number;
  error_code: string | null;
  error_message: string | null;
  result_reference: string | null;
  result_payload: ExternalLookupResult | null;
  retrieval_path: ExternalLookupResult['retrievalPath'] | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface IngredientReferenceSource {
  code: string;
  name: string;
  role: string;
  officialUrl: string;
  accessMethod: string;
  status: 'manual_import_required' | 'official_bulk_import_available';
  automatedLookupAvailable: false;
  automatedImportAvailable: boolean;
  accessNotes: string;
}

export interface OfficialCosIngImportPreview {
  preview: IngredientReferenceImportPreview;
  datasetVersion: string;
  sourceFiles: Array<{
    annex: 'II' | 'III' | 'IV' | 'V' | 'VI';
    url: string;
    sha256: string;
    byteLength: number;
    lastUpdated: string | null;
    fileMetadata: string;
  }>;
}

export interface IngredientReferenceImportRequest {
  sourceCode: string;
  inputFormat: 'csv' | 'json';
  content: string;
  fieldMapping: {
    sourceName: string;
    sourceUrl?: string;
    sourceIdentifierType?: string;
    sourceIdentifier?: string;
    alternativeNames?: string;
    description?: string;
  };
  defaultSourceUrl: string;
  originalFilename: string;
}

export interface IngredientReferenceImportRecord {
  source_row_number: number;
  source_identifier_type: string | null;
  source_identifier: string | null;
  source_ingredient_name: string;
  ingredient_id: string | null;
  ingredient_match_status:
    | 'exact_name'
    | 'alias_matched'
    | 'identifier_matched'
    | 'unknown'
    | 'ambiguous'
    | 'conflicting';
  source_description: string | null;
  source_functions: string[];
  regulatory_references: unknown[];
  assessment_title: string | null;
  assessment_conclusion: string | null;
  assessment_limitations: string | null;
  supporting_references: unknown[];
  source_url: string;
  publication_date: string | null;
  retrieved_at: string;
  original_record: Record<string, unknown>;
}

export interface IngredientReferenceImportPreview {
  sourceCode: string;
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  conflictRows: number;
  rejectedRows: number;
  unknownIngredientRows: number;
  ambiguousIngredientRows: number;
  fileSha256: string | null;
  errors: Array<{ row: number | null; field: string; code: string }>;
  records: IngredientReferenceImportRecord[];
}

export class CatalogueApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string | null,
  ) {
    super(message);
    this.name = 'CatalogueApiError';
  }
}

async function requestCatalogue<T>(path: string, init?: RequestInit): Promise<T> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error(error.message);
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new Error('You must be signed in to access the product catalogue.');

  const response = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | { error?: { code?: string; message?: string } }
      | null;
    throw new CatalogueApiError(
      body?.error?.message ?? `Catalogue request failed (HTTP ${response.status}).`,
      response.status,
      body?.error?.code ?? null,
    );
  }

  return (await response.json()) as T;
}

export async function startExternalProductLookup(barcode: string): Promise<{
  jobId: string;
  requestId: string;
  status: ExternalLookupJob['status'];
  retrievalPath: ExternalLookupResult['retrievalPath'];
  fallbackReason: ExternalLookupResult['fallbackReason'];
  result?: ExternalLookupResult;
}> {
  return requestCatalogue('/api/integrations/product-lookup', {
    method: 'POST',
    body: JSON.stringify({ barcode, source: 'open_beauty_facts' }),
  });
}

export async function searchExternalProductSources(
  query: string,
): Promise<ExternalProductSearchResult> {
  return requestCatalogue(
    `/api/integrations/product-search?q=${encodeURIComponent(query)}`,
  );
}

export async function fetchExternalLookupJob(jobId: string): Promise<ExternalLookupJob> {
  const result = await requestCatalogue<{ job: ExternalLookupJob }>(
    `/api/integrations/jobs/${encodeURIComponent(jobId)}`,
  );
  return result.job;
}

export async function fetchIngredientReferenceSources(): Promise<IngredientReferenceSource[]> {
  const result = await requestCatalogue<{ sources: IngredientReferenceSource[] }>(
    '/api/integrations/ingredient-sources',
  );
  return result.sources;
}

export async function previewIngredientReferenceImport(
  request: IngredientReferenceImportRequest,
): Promise<IngredientReferenceImportPreview> {
  const result = await requestCatalogue<{ preview: IngredientReferenceImportPreview }>(
    '/api/integrations/ingredient-reference-imports/preview',
    {
      method: 'POST',
      body: JSON.stringify(request),
    },
  );
  return result.preview;
}

export async function previewOfficialCosIngImport(): Promise<OfficialCosIngImportPreview> {
  return requestCatalogue<OfficialCosIngImportPreview>(
    '/api/integrations/ingredient-reference-imports/cosing-official/preview',
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function importOfficialCosIngImport(fileSha256: string): Promise<{
  summary: {
    importId: string;
    status: 'completed' | 'completed_with_errors';
    totalRows: number;
    importedRows: number;
    duplicateRows: number;
    conflictRows: number;
    rejectedRows: number;
  };
  datasetVersion: string;
}> {
  return requestCatalogue(
    '/api/integrations/ingredient-reference-imports/cosing-official',
    {
      method: 'POST',
      body: JSON.stringify({ fileSha256 }),
    },
  );
}

export async function searchCatalogueProducts(query: string): Promise<CatalogueProduct[]> {
  const result = await requestCatalogue<{ products: CatalogueProduct[] }>(
    `/api/catalogue/products?q=${encodeURIComponent(query)}`,
  );
  return result.products;
}

export async function lookupCatalogueBarcode(barcode: string): Promise<BarcodeMatch[]> {
  const result = await requestCatalogue<{ matches: BarcodeMatch[] }>(
    `/api/catalogue/barcodes/${encodeURIComponent(barcode)}`,
  );
  return result.matches;
}

export async function fetchCatalogueProduct(productId: string): Promise<CatalogueProductDetails> {
  return requestCatalogue<CatalogueProductDetails>(
    `/api/catalogue/products/${encodeURIComponent(productId)}`,
  );
}

export async function createManualCatalogueProduct(
  product: ManualProductInput,
): Promise<{
  productId: string;
  verificationStatus: string;
  ingredientEnrichment: ExternalLookupResult['ingredientEnrichment'];
  ingredientEnrichmentError: string | null;
}> {
  return requestCatalogue('/api/catalogue/products', {
    method: 'POST',
    body: JSON.stringify(product),
  });
}

export async function enrichCatalogueVersionIngredients(
  versionId: string,
): Promise<{
  enrichment: NonNullable<ExternalLookupResult['ingredientEnrichment']>;
}> {
  return requestCatalogue(
    `/api/catalogue/versions/${encodeURIComponent(versionId)}/enrich-ingredients`,
    { method: 'POST' },
  );
}

export async function canEnrichCatalogueIngredients(): Promise<boolean> {
  const result = await requestCatalogue<{ allowed: boolean }>(
    '/api/catalogue/ingredient-enrichment-access',
  );
  return result.allowed;
}

export async function createManualCatalogueVersion(
  productId: string,
  version: ManualVersionInput,
): Promise<{ versionId: string; verificationStatus: string }> {
  return requestCatalogue(`/api/catalogue/products/${encodeURIComponent(productId)}/versions`, {
    method: 'POST',
    body: JSON.stringify(version),
  });
}

export async function addManualCatalogueBarcode(
  productId: string,
  mapping: ManualBarcodeInput,
): Promise<{ barcodeMappingId: string; verificationStatus: string }> {
  return requestCatalogue(`/api/catalogue/products/${encodeURIComponent(productId)}/barcodes`, {
    method: 'POST',
    body: JSON.stringify({
      ...mapping,
      product_version_id: mapping.product_version_id || null,
    }),
  });
}

export async function addManualIngredientRecord(
  versionId: string,
  ingredient: ManualIngredientInput,
): Promise<{
  productIngredientId: string;
  matchStatus: string;
  ingredientEnrichment: ManualIngredientEnrichment;
}> {
  return requestCatalogue(
    `/api/catalogue/versions/${encodeURIComponent(versionId)}/ingredients`,
    {
      method: 'POST',
      body: JSON.stringify(ingredient),
    },
  );
}

export type DatasetImportCode = 'fda_srs' | 'fda_unii' | 'pubchem_cir';

export interface DatasetImportDataset {
  code: DatasetImportCode;
  name: string;
  description: string;
  files: Array<{ fileName: string; byteLength: number; sourceUrl: string }>;
  ready: boolean;
  note: string;
}

export interface DatasetImportJob {
  id: string;
  dataset_code: DatasetImportCode;
  dataset_version: string | null;
  status: 'queued' | 'processing' | 'paused' | 'completed' | 'completed_with_errors' | 'failed' | 'cancelled';
  total_records: number;
  processed_records: number;
  imported_records: number;
  duplicate_records: number;
  conflict_records: number;
  failed_records: number;
  retry_count: number;
  checkpoint: Record<string, unknown>;
  error_summary: unknown[];
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  last_heartbeat_at: string | null;
}

export interface DatasetImportFailure {
  source_file_id: string | null;
  source_row_number: number | null;
  source_record_key: string | null;
  error_code: string;
  details: Record<string, unknown>;
  created_at: string;
}

export async function fetchDatasetImportDatasets(): Promise<DatasetImportDataset[]> {
  const result = await requestCatalogue<{ datasets: DatasetImportDataset[] }>(
    '/api/integrations/dataset-imports/datasets',
  );
  return result.datasets;
}

export async function fetchDatasetImportJobs(): Promise<DatasetImportJob[]> {
  const result = await requestCatalogue<{ jobs: DatasetImportJob[] }>(
    '/api/integrations/dataset-imports/jobs',
  );
  return result.jobs;
}

export async function createDatasetImportJob(
  datasetCode: DatasetImportCode,
): Promise<string> {
  const result = await requestCatalogue<{ jobId: string }>(
    '/api/integrations/dataset-imports/jobs',
    { method: 'POST', body: JSON.stringify({ datasetCode }) },
  );
  return result.jobId;
}

export async function controlDatasetImportJob(
  jobId: string,
  action: 'pause' | 'resume' | 'cancel',
): Promise<void> {
  await requestCatalogue(
    `/api/integrations/dataset-imports/jobs/${encodeURIComponent(jobId)}/${action}`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function recoverDatasetImportJob(jobId: string): Promise<void> {
  await requestCatalogue(
    `/api/integrations/dataset-imports/jobs/${encodeURIComponent(jobId)}/recover`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function fetchDatasetImportFailures(
  jobId: string,
): Promise<DatasetImportFailure[]> {
  const result = await requestCatalogue<{ failures: DatasetImportFailure[] }>(
    `/api/integrations/dataset-imports/jobs/${encodeURIComponent(jobId)}/failures`,
  );
  return result.failures;
}
