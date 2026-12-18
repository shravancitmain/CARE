import type { PubChemLookupResult } from '../integrations/pubChem.js';

export type IngredientReferenceSourceCode =
  | 'cosing'
  | 'cir'
  | 'cosmetics_info'
  | 'inkee_decoder';

export interface IngredientReferenceSource {
  code: IngredientReferenceSourceCode;
  name: string;
  role: string;
  officialUrl: string;
  accessMethod: string;
  status: 'manual_import_required' | 'official_bulk_import_available';
  automatedLookupAvailable: false;
  automatedImportAvailable: boolean;
  accessNotes: string;
}

export interface IngredientReferenceConnector {
  source: IngredientReferenceSource;
}

export interface PubChemIngredientSummary extends Omit<PubChemLookupResult, 'rawResponse'> {
  ingredientId: string;
  ingredientName: string;
  cacheHit: boolean;
  errorCode: string | null;
}
