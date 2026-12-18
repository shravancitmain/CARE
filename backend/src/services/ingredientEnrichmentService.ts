import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  NormalizedExternalIngredient,
  ProductIngredientEnrichmentSummary,
} from '../types/externalProduct.js';
import { normalizeExternalIngredients } from './ingredientNormalization.js';
import {
  lookupAndPersistPubChemReferences,
} from './pubChemReferenceService.js';

interface ExistingProductIngredient {
  id: string;
  position: number;
}

export class ProductIngredientEvidenceRequiredError extends Error {
  readonly code = 'PRODUCT_INGREDIENT_EVIDENCE_REQUIRED';

  constructor() {
    super('A matching source evidence record is required before ingredient enrichment.');
    this.name = 'ProductIngredientEvidenceRequiredError';
  }
}

function matchedPubChemInputs(ingredients: NormalizedExternalIngredient[]) {
  const mapped = new Map<string, { ingredientId: string; ingredientName: string }>();
  for (const ingredient of ingredients) {
    if (!ingredient.canonicalIngredientId || !ingredient.canonicalName) continue;
    mapped.set(ingredient.canonicalIngredientId, {
      ingredientId: ingredient.canonicalIngredientId,
      ingredientName: ingredient.canonicalName,
    });
  }
  return [...mapped.values()];
}

export async function enrichProductVersionIngredients(
  adminClient: SupabaseClient,
  productVersionId: string,
  createdBy: string,
  originalIngredientText: string | null,
  lookupReferences = true,
): Promise<ProductIngredientEnrichmentSummary> {
  const ingredients = await normalizeExternalIngredients(adminClient, originalIngredientText);
  if (ingredients.length) {
    const { data: evidenceData, error: evidenceError } = await adminClient
      .from('evidence_records')
      .select('id')
      .eq('product_version_id', productVersionId)
      .eq('original_ingredient_text', originalIngredientText)
      .limit(1);
    if (evidenceError) throw evidenceError;
    if (!evidenceData?.length) throw new ProductIngredientEvidenceRequiredError();
  }

  const { data: existingData, error: existingError } = await adminClient
    .from('product_ingredients')
    .select('id, position')
    .eq('product_version_id', productVersionId)
    .order('position');
  if (existingError) throw existingError;
  const existing = (existingData ?? []) as ExistingProductIngredient[];
  const rowsToInsert = existing.length
    ? []
    : ingredients.map((ingredient) => ({
      product_version_id: productVersionId,
      ingredient_id: ingredient.canonicalIngredientId,
      position: ingredient.position,
      raw_ingredient_text: ingredient.rawText,
      match_status: ingredient.matchStatus,
    }));

  let insertedCount = 0;
  if (rowsToInsert.length) {
    const { error: insertError } = await adminClient
      .from('product_ingredients')
      .insert(rowsToInsert);
    if (insertError && insertError.code !== '23505') throw insertError;
    if (!insertError) insertedCount = rowsToInsert.length;
  }

  const pubChemReferences = lookupReferences
    ? await lookupAndPersistPubChemReferences(
        adminClient,
        createdBy,
        matchedPubChemInputs(ingredients),
      )
    : [];
  return {
    productVersionId,
    extractedCount: ingredients.length,
    matchedCount: ingredients.filter((ingredient) => ingredient.canonicalIngredientId).length,
    unmatchedCount: ingredients.filter((ingredient) => ingredient.matchStatus === 'unmatched').length,
    ambiguousCount: ingredients.filter((ingredient) => ingredient.matchStatus === 'ambiguous').length,
    insertedCount,
    formulationAlreadyRecorded: existing.length > 0,
    pubChemReferences,
  };
}
