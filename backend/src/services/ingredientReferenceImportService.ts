import type { SupabaseClient } from '@supabase/supabase-js';
import {
  combineOfficialCosIngImports,
  fetchOfficialCosIngExports,
  type CosIngOfficialImportPreview,
} from '../integrations/cosingOfficialImport.js';
import { getIngredientReferenceImportAdapter } from '../integrations/ingredientImportAdapters/index.js';
import type {
  IngredientReferenceImportPreview,
  IngredientReferenceImportRequest,
  IngredientReferenceImportSummary,
} from '../types/ingredientReferenceImport.js';
import { matchIngredientReferenceImport } from './ingredientReferenceMatcher.js';
import {
  parseIngredientReferenceImport,
  validateIngredientReferenceImportRequest,
} from './ingredientReferenceImportParser.js';

export async function previewOfficialCosIngIngredientImport(
  userClient: SupabaseClient,
  fetchExports: typeof fetchOfficialCosIngExports = fetchOfficialCosIngExports,
): Promise<CosIngOfficialImportPreview> {
  const files = await fetchExports();
  const result = combineOfficialCosIngImports(files);
  const preview = await matchIngredientReferenceImport(userClient, result.preview);
  return { ...result, preview };
}

export async function previewIngredientReferenceImport(
  userClient: SupabaseClient,
  value: unknown,
): Promise<{
  request: IngredientReferenceImportRequest;
  preview: IngredientReferenceImportPreview;
}> {
  const request = validateIngredientReferenceImportRequest(value);
  getIngredientReferenceImportAdapter(request.sourceCode);
  const parsed = parseIngredientReferenceImport(request);
  const preview = await matchIngredientReferenceImport(userClient, parsed);
  return { request, preview };
}

export async function persistIngredientReferenceImport(
  adminClient: SupabaseClient,
  createdBy: string,
  request: IngredientReferenceImportRequest,
  preview: IngredientReferenceImportPreview,
): Promise<IngredientReferenceImportSummary> {
  const { data: source, error: sourceError } = await adminClient
    .from('data_sources')
    .select('id')
    .eq('code', preview.sourceCode)
    .maybeSingle();
  if (sourceError) throw sourceError;
  if (!source || typeof source.id !== 'string') {
    throw new Error('Ingredient reference source registry is unavailable.');
  }

  const { data, error } = await adminClient.rpc('persist_ingredient_reference_import', {
    p_import: {
      data_source_id: source.id,
      created_by: createdBy,
      input_format: request.inputFormat,
      original_filename: request.originalFilename ?? null,
      dataset_version: request.datasetVersion ?? null,
      file_sha256: preview.fileSha256,
      total_rows: preview.totalRows,
      duplicate_rows: preview.duplicateRows,
      rejected_rows: preview.rejectedRows,
      error_report: preview.errors,
    },
    p_records: preview.records,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Ingredient reference import returned an invalid summary.');
  }

  const result = data as Record<string, unknown>;
  if (
    typeof result.import_id !== 'string' ||
    (result.status !== 'completed' && result.status !== 'completed_with_errors') ||
    typeof result.total_rows !== 'number' ||
    typeof result.imported_rows !== 'number' ||
    typeof result.duplicate_rows !== 'number' ||
    typeof result.conflict_rows !== 'number' ||
    typeof result.rejected_rows !== 'number'
  ) {
    throw new Error('Ingredient reference import returned an incomplete summary.');
  }
  return {
    importId: result.import_id,
    status: result.status,
    totalRows: result.total_rows,
    importedRows: result.imported_rows,
    duplicateRows: result.duplicate_rows,
    conflictRows: result.conflict_rows,
    rejectedRows: result.rejected_rows,
    errors: preview.errors,
  };
}
