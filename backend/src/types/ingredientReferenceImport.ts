import type { IngredientReferenceSourceCode } from './ingredientReference.js';

export type IngredientReferenceInputFormat = 'csv' | 'json' | 'manual';

export type IngredientReferenceMappedField =
  | 'sourceIdentifierType'
  | 'sourceIdentifier'
  | 'sourceName'
  | 'alternativeNames'
  | 'alternativeNameType'
  | 'description'
  | 'functions'
  | 'regulatoryReferences'
  | 'assessmentTitle'
  | 'assessmentConclusion'
  | 'assessmentLimitations'
  | 'supportingReferences'
  | 'sourceUrl'
  | 'publicationDate';

export type IngredientReferenceFieldMapping = Partial<
  Record<IngredientReferenceMappedField, string>
>;

export interface IngredientReferenceImportRequest {
  sourceCode: IngredientReferenceSourceCode;
  inputFormat: IngredientReferenceInputFormat;
  content: unknown;
  fieldMapping: IngredientReferenceFieldMapping;
  defaultSourceUrl?: string;
  originalFilename?: string;
  datasetVersion?: string;
}

export type IngredientReferenceMatchStatus =
  | 'exact_name'
  | 'alias_matched'
  | 'identifier_matched'
  | 'unknown'
  | 'ambiguous'
  | 'conflicting';

export interface IngredientReferenceImportError {
  row: number | null;
  field: string;
  code: string;
}

export interface IngredientReferenceNameInput {
  name: string;
  normalized_name: string;
  name_type: 'source_name' | 'inci' | 'synonym' | 'common_name' | 'historical_name' | 'translation' | 'other';
  language_code: string | null;
}

export interface NormalizedIngredientReferenceRecord {
  source_row_number: number;
  source_identifier_type: string | null;
  source_identifier: string | null;
  source_ingredient_name: string;
  ingredient_id: string | null;
  ingredient_match_status: IngredientReferenceMatchStatus;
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
  record_fingerprint: string;
  conflict_key: string | null;
  conflict_type: string | null;
  names: IngredientReferenceNameInput[];
}

export interface IngredientReferenceImportPreview {
  sourceCode: IngredientReferenceSourceCode;
  inputFormat: IngredientReferenceInputFormat;
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  conflictRows: number;
  rejectedRows: number;
  unknownIngredientRows: number;
  ambiguousIngredientRows: number;
  errors: IngredientReferenceImportError[];
  records: NormalizedIngredientReferenceRecord[];
  fileSha256: string | null;
}

export interface IngredientReferenceImportSummary {
  importId: string;
  status: 'completed' | 'completed_with_errors';
  totalRows: number;
  importedRows: number;
  duplicateRows: number;
  conflictRows: number;
  rejectedRows: number;
  errors: IngredientReferenceImportError[];
}
