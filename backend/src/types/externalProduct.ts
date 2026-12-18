import type { PubChemIngredientSummary } from './ingredientReference.js';

export type ExternalSourceCode = 'open_beauty_facts';

export type ExternalFieldState = 'absent' | 'empty' | 'malformed' | 'present';

export interface ExternalField<T> {
  state: ExternalFieldState;
  value: T | null;
  verification: 'unverified';
}

export interface ExternalSourceMetadata {
  code: string;
  name: string;
  baseUrl: string;
}

export interface ExternalSourceConnector {
  source: ExternalSourceMetadata;
  lookupByBarcode(
    barcode: string,
    options?: { timeoutMs?: number },
  ): Promise<ExternalProductResponse>;
  searchProducts?(
    query: string,
    options?: { timeoutMs?: number },
  ): Promise<ExternalProductSearchRecord[]>;
}

export interface ExternalProductSearchRecord {
  source: ExternalSourceMetadata;
  externalRecordId: string | null;
  barcode: string | null;
  productName: string | null;
  brand: string | null;
  ingredientText: string | null;
  quantity: string | null;
  packaging: string | null;
  categories: string[] | null;
  countries: string[] | null;
  sourceUrl: string;
  retrievedAt: string;
  rawResponse: unknown;
}

export interface ExternalProductDiscoveryConnector {
  source: ExternalSourceMetadata;
  access: 'public_api' | 'manufacturer_authorized';
  authorizationReference: string | null;
  searchProducts(
    query: string,
    options?: { timeoutMs?: number },
  ): Promise<ExternalProductSearchRecord[]>;
}

export interface ExternalProductDiscoveryCandidate extends ExternalProductSearchRecord {
  barcodeValid: boolean;
  matching: ProductMatchResult;
  sourceConflicts: ProductSourceConflict[];
  sourceConflictError: string | null;
}

export interface ExternalProductResponse {
  source: ExternalSourceMetadata;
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
  rawResponse: unknown;
}

export interface ExternalValidationIssue {
  field: string;
  state: ExternalFieldState;
  code: string;
}

export interface ExternalValidationResult {
  valid: boolean;
  barcodeValid: boolean;
  barcodeMatches: boolean | null;
  issues: ExternalValidationIssue[];
}

export interface ProductMatchCandidate {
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
}

export interface ProductMatchResult {
  candidates: ProductMatchCandidate[];
  ambiguous: boolean;
  duplicateProducts: boolean;
  possibleReformulations: boolean;
  conflictingBarcodeMappings: boolean;
}

export interface ProductSourceConflict {
  productId: string;
  productVersionId: string | null;
  field: 'product_name' | 'brand' | 'ingredient_text';
  existingSourceCode: string;
  existingSourceName: string;
  existingSourceUrl: string | null;
  existingRetrievedAt: string;
}

export interface NormalizedExternalIngredient {
  position: number;
  rawText: string;
  canonicalIngredientId: string | null;
  canonicalName: string | null;
  matchStatus: 'exact_inci' | 'alias_matched' | 'ambiguous' | 'unmatched';
  verification: 'unverified';
}

export interface ProductIngredientEnrichmentSummary {
  productVersionId: string;
  extractedCount: number;
  matchedCount: number;
  unmatchedCount: number;
  ambiguousCount: number;
  insertedCount: number;
  formulationAlreadyRecorded: boolean;
  pubChemReferences: PubChemIngredientSummary[];
}

export interface ExternalLookupResult {
  source: ExternalSourceMetadata;
  retrievalPath: 'n8n' | 'direct_open_beauty_facts' | 'direct_open_beauty_facts_fallback';
  fallbackReason: 'n8n_unavailable' | 'n8n_not_configured' | null;
  product: ExternalProductResponse;
  validation: ExternalValidationResult;
  matching: ProductMatchResult;
  sourceConflicts: ProductSourceConflict[];
  sourceConflictError: string | null;
  ingredients: NormalizedExternalIngredient[];
  ingredientReferences: PubChemIngredientSummary[];
  ingredientReferenceError: string | null;
  ingredientEnrichment: ProductIngredientEnrichmentSummary | null;
  ingredientEnrichmentError: string | null;
  evidenceStatus: 'Source-reported' | 'Conflicting' | 'Incomplete' | 'Needs review';
}
