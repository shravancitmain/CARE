import type { SupabaseClient } from '@supabase/supabase-js';
import { isValidBarcode } from './barcodeValidation.js';
import { matchExternalProduct } from './productMatching.js';
import { detectProductSourceConflicts } from './productSourceConflictService.js';
import type {
  ExternalField,
  ExternalProductDiscoveryCandidate,
  ExternalProductDiscoveryConnector,
  ExternalProductResponse,
} from '../types/externalProduct.js';

function externalField<T>(value: T | null): ExternalField<T> {
  return {
    state: value === null ? 'absent' : 'present',
    value,
    verification: 'unverified',
  };
}

function toExternalProduct(
  candidate: ExternalProductDiscoveryCandidate,
): ExternalProductResponse {
  return {
    source: candidate.source,
    requestedBarcode: candidate.barcode ?? '',
    retrievedAt: candidate.retrievedAt,
    productFound: true,
    externalRecordId: externalField(candidate.externalRecordId),
    returnedBarcode: externalField(candidate.barcode),
    productName: externalField(candidate.productName),
    brand: externalField(candidate.brand),
    ingredientText: externalField(candidate.ingredientText),
    quantity: externalField(candidate.quantity),
    packaging: externalField(candidate.packaging),
    categories: externalField(candidate.categories),
    countries: externalField(candidate.countries),
    sourceUrl: candidate.sourceUrl,
    rawResponse: candidate.rawResponse,
  };
}

export interface ExternalProductSearchSourceError {
  source: string;
  sourceName: string;
  errorCode: string;
}

export interface ExternalProductDiscoveryResult {
  candidates: ExternalProductDiscoveryCandidate[];
  sourceErrors: ExternalProductSearchSourceError[];
}

export async function searchExternalProductSources(
  client: SupabaseClient,
  query: string,
  connectors: ExternalProductDiscoveryConnector[],
): Promise<ExternalProductDiscoveryResult> {
  const candidates: ExternalProductDiscoveryCandidate[] = [];
  const sourceErrors: ExternalProductSearchSourceError[] = [];

  for (const connector of connectors) {
    if (
      connector.access === 'manufacturer_authorized' &&
      !connector.authorizationReference?.trim()
    ) {
      sourceErrors.push({
        source: connector.source.code,
        sourceName: connector.source.name,
        errorCode: 'MANUFACTURER_PERMISSION_NOT_VERIFIED',
      });
      continue;
    }

    let sourceCandidates;
    try {
      sourceCandidates = await connector.searchProducts(query);
    } catch (error) {
      sourceErrors.push({
        source: connector.source.code,
        sourceName: connector.source.name,
        errorCode:
          error && typeof error === 'object' && 'code' in error &&
          typeof error.code === 'string'
            ? error.code
            : 'SOURCE_SEARCH_FAILED',
      });
      continue;
    }

    for (const record of sourceCandidates.slice(0, 20)) {
      const candidate: ExternalProductDiscoveryCandidate = {
        ...record,
        barcodeValid: record.barcode !== null && isValidBarcode(record.barcode),
        matching: {
          candidates: [],
          ambiguous: false,
          duplicateProducts: false,
          possibleReformulations: false,
          conflictingBarcodeMappings: false,
        },
        sourceConflicts: [],
        sourceConflictError: null,
      };
      const external = toExternalProduct(candidate);
      candidate.matching = await matchExternalProduct(
        client,
        external,
        null,
        candidate.barcodeValid ? candidate.barcode : null,
      );
      try {
        candidate.sourceConflicts = await detectProductSourceConflicts(
          client,
          candidate.source,
          candidate.matching.candidates,
          {
            productName: candidate.productName,
            brand: candidate.brand,
            ingredientText: candidate.ingredientText,
          },
        );
      } catch (error) {
        candidate.sourceConflictError =
          error && typeof error === 'object' && 'code' in error &&
          typeof error.code === 'string'
            ? error.code
            : 'SOURCE_CONFLICT_CHECK_FAILED';
      }
      candidates.push(candidate);
    }
  }

  return { candidates, sourceErrors };
}
