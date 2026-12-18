import type { IngredientReferenceSourceCode } from '../../types/ingredientReference.js';
import type { IngredientReferenceMappedField } from '../../types/ingredientReferenceImport.js';

export interface IngredientReferenceImportAdapter {
  sourceCode: IngredientReferenceSourceCode;
  allowedHosts: readonly string[];
  supportedFields: readonly IngredientReferenceMappedField[];
}
