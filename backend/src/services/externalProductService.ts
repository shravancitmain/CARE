import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeExternalIngredients } from './ingredientNormalization.js';
import { matchExternalProduct } from './productMatching.js';
import { validateExternalProduct } from './externalValidation.js';
import type {
  ExternalLookupResult,
  ExternalProductResponse,
  ExternalSourceCode,
} from '../types/externalProduct.js';
import { lookupAndPersistPubChemReferences } from './pubChemReferenceService.js';
import { detectProductSourceConflicts } from './productSourceConflictService.js';

export interface ExternalJob {
  id: string;
  request_id: string;
  barcode: string;
  source: ExternalSourceCode;
}

export interface CompleteExternalJobResult {
  evidenceId: string | null;
  status: string;
  duplicate: boolean;
}

export interface ExactBarcodeVersionMatch {
  productId: string;
  versionId: string | null;
  candidate: ExternalLookupResult['matching']['candidates'][number] | null;
}

function resultPayload(result: ExternalLookupResult) {
  const { rawResponse: _rawResponse, ...product } = result.product;
  return {
    source: result.source,
    retrievalPath: result.retrievalPath,
    fallbackReason: result.fallbackReason,
    product,
    validation: result.validation,
    matching: result.matching,
    sourceConflicts: result.sourceConflicts,
    sourceConflictError: result.sourceConflictError,
    ingredients: result.ingredients,
    ingredientReferences: result.ingredientReferences,
    ingredientReferenceError: result.ingredientReferenceError,
    ingredientEnrichment: result.ingredientEnrichment,
    ingredientEnrichmentError: result.ingredientEnrichmentError,
    evidenceStatus: result.evidenceStatus,
  };
}

export function findExactBarcodeVersionMatch(
  result: ExternalLookupResult,
): ExactBarcodeVersionMatch | null {
  if (result.validation.barcodeMatches !== true) return null;
  const candidates = result.matching.candidates.filter((candidate) => candidate.exactBarcode);
  const productIds = [...new Set(candidates.map((candidate) => candidate.productId))];
  if (productIds.length !== 1) return null;

  const productId = productIds[0];
  const versionIds = [
    ...new Set(
      candidates
        .filter((candidate) => candidate.productId === productId)
        .map((candidate) => candidate.versionId)
        .filter((versionId): versionId is string => versionId !== null),
    ),
  ];
  const hasUnversionedMatch = candidates.some(
    (candidate) => candidate.productId === productId && candidate.versionId === null,
  );
  const versionId = versionIds.length === 1 && !hasUnversionedMatch ? versionIds[0] : null;

  return {
    productId,
    versionId,
    candidate: versionId
      ? candidates.find(
          (candidate) => candidate.productId === productId && candidate.versionId === versionId,
        ) ?? null
      : null,
  };
}

export async function buildExternalLookupResult(
  client: SupabaseClient,
  product: ExternalProductResponse,
  retrievalPath: ExternalLookupResult['retrievalPath'],
  fallbackReason: ExternalLookupResult['fallbackReason'],
  createdBy?: string,
): Promise<ExternalLookupResult> {
  const validation = validateExternalProduct(product.requestedBarcode, product);
  const matching = await matchExternalProduct(
    client,
    product,
    validation.barcodeMatches,
  );
  let sourceConflicts: ExternalLookupResult['sourceConflicts'] = [];
  let sourceConflictError: string | null = null;
  try {
    sourceConflicts = await detectProductSourceConflicts(
      client,
      product.source,
      matching.candidates,
      {
        productName: product.productName.state === 'present' ? product.productName.value : null,
        brand: product.brand.state === 'present' ? product.brand.value : null,
        ingredientText:
          product.ingredientText.state === 'present' ? product.ingredientText.value : null,
      },
    );
  } catch (error) {
    sourceConflictError =
      error && typeof error === 'object' && 'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : 'SOURCE_CONFLICT_CHECK_FAILED';
  }
  const ingredients = await normalizeExternalIngredients(
    client,
    product.ingredientText.state === 'present' ? product.ingredientText.value : null,
  );
  const pubChemIngredients = [
    ...new Map(
      ingredients
        .filter(
          (ingredient) => ingredient.canonicalIngredientId && ingredient.canonicalName,
        )
        .map((ingredient) => [
          ingredient.canonicalIngredientId!,
          {
            ingredientId: ingredient.canonicalIngredientId!,
            ingredientName: ingredient.canonicalName!,
          },
        ]),
    ).values(),
  ];
  let ingredientReferences: ExternalLookupResult['ingredientReferences'] = [];
  let ingredientReferenceError: string | null = null;
  if (createdBy && pubChemIngredients.length) {
    try {
      ingredientReferences = await lookupAndPersistPubChemReferences(
        client,
        createdBy,
        pubChemIngredients,
      );
    } catch (error) {
      ingredientReferenceError =
        error && typeof error === 'object' && 'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : 'PUBCHEM_REFERENCE_PERSIST_FAILED';
    }
  }

  let evidenceStatus: ExternalLookupResult['evidenceStatus'] = 'Source-reported';
  if (
    sourceConflicts.length ||
    validation.barcodeMatches === false ||
    matching.conflictingBarcodeMappings ||
    matching.duplicateProducts
  ) {
    evidenceStatus = 'Conflicting';
  } else if (
    !product.productFound ||
    product.productName.state !== 'present' ||
    !validation.valid
  ) {
    evidenceStatus = 'Incomplete';
  } else if (
    sourceConflictError ||
    validation.issues.some((issue) => issue.state === 'malformed') ||
    matching.ambiguous ||
    matching.possibleReformulations
  ) {
    evidenceStatus = 'Needs review';
  }

  return {
    source: product.source,
    retrievalPath,
    fallbackReason,
    product,
    validation,
    matching,
    sourceConflicts,
    sourceConflictError,
    ingredients,
    ingredientReferences,
    ingredientReferenceError,
    ingredientEnrichment: null,
    ingredientEnrichmentError: null,
    evidenceStatus,
  };
}

export async function persistExternalLookupResult(
  adminClient: SupabaseClient,
  job: ExternalJob,
  result: ExternalLookupResult,
): Promise<CompleteExternalJobResult> {
  const exactMatch = findExactBarcodeVersionMatch(result);
  const conflictNotes = [
    ...result.sourceConflicts.map(
      (conflict) => `SOURCE_CONFLICT:${conflict.field}:${conflict.existingSourceCode}`,
    ),
    ...(result.sourceConflictError ? [result.sourceConflictError] : []),
    ...result.validation.issues.map((issue) => issue.code),
    ...(result.matching.conflictingBarcodeMappings ? ['CATALOGUE_MAPPING_CONFLICT'] : []),
    ...(result.matching.duplicateProducts ? ['DUPLICATE_CATALOGUE_PRODUCTS'] : []),
    ...(result.matching.possibleReformulations ? ['POSSIBLE_REFORMULATIONS'] : []),
  ];
  const evidence = {
    product_id: exactMatch?.productId ?? null,
    product_version_id: exactMatch?.versionId ?? null,
    barcode: job.barcode,
    external_record_id:
      result.product.externalRecordId.state === 'present'
        ? result.product.externalRecordId.value
        : null,
    source_url: result.product.sourceUrl,
    original_product_name:
      result.product.productName.state === 'present' ? result.product.productName.value : null,
    original_brand: result.product.brand.state === 'present' ? result.product.brand.value : null,
    original_category:
      result.product.categories.state === 'present'
        ? result.product.categories.value?.join(', ')
        : null,
    original_ingredient_text:
      result.product.ingredientText.state === 'present'
        ? result.product.ingredientText.value
        : null,
    original_variant_info: [
      result.product.quantity.state === 'present' ? result.product.quantity.value : null,
      result.product.packaging.state === 'present' ? result.product.packaging.value : null,
      result.product.countries.state === 'present' ? result.product.countries.value?.join(', ') : null,
    ]
      .filter(Boolean)
      .join(' | ') || null,
    raw_payload: result.product.rawResponse,
    evidence_status: result.evidenceStatus,
    conflict_notes: conflictNotes.length ? conflictNotes.join(', ') : null,
    retrieved_at: result.product.retrievedAt,
  };
  const payload = resultPayload(result);
  const { data, error } = await adminClient.rpc('complete_external_data_job', {
    p_request_id: job.request_id,
    p_evidence: evidence,
    p_result_payload: payload,
    p_job_status: result.product.productFound ? 'needs_review' : 'completed',
    p_retrieval_path: result.retrievalPath,
  });
  if (error) throw error;

  const returned = Array.isArray(data) ? data[0] : data;
  if (!returned || typeof returned !== 'object') {
    throw new Error('External data job completion returned an invalid result.');
  }
  const record = returned as Record<string, unknown>;
  return {
    evidenceId: typeof record.evidence_id === 'string' ? record.evidence_id : null,
    status: typeof record.job_status === 'string' ? record.job_status : 'completed',
    duplicate: record.was_duplicate === true,
  };
}

export async function updateExternalLookupResultPayload(
  adminClient: SupabaseClient,
  job: ExternalJob,
  result: ExternalLookupResult,
): Promise<void> {
  const { error } = await adminClient
    .from('external_data_jobs')
    .update({ result_payload: resultPayload(result) })
    .eq('request_id', job.request_id)
    .in('status', ['completed', 'needs_review']);
  if (error) throw error;
}

export function toExternalLookupPayload(result: ExternalLookupResult) {
  return resultPayload(result);
}
