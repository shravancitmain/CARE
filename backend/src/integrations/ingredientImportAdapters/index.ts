import type { IngredientReferenceSourceCode } from '../../types/ingredientReference.js';
import type { IngredientReferenceImportAdapter } from './types.js';
import { cirImportAdapter } from './cir.js';
import { cosmeticsInfoImportAdapter } from './cosmeticsInfo.js';
import { cosingImportAdapter } from './cosing.js';
import { inkeeDecoderImportAdapter } from './inkeeDecoder.js';

const adapters: IngredientReferenceImportAdapter[] = [
  cosingImportAdapter,
  cirImportAdapter,
  cosmeticsInfoImportAdapter,
  inkeeDecoderImportAdapter,
];

export function getIngredientReferenceImportAdapter(
  sourceCode: IngredientReferenceSourceCode,
): IngredientReferenceImportAdapter {
  const adapter = adapters.find((item) => item.sourceCode === sourceCode);
  if (!adapter) throw new Error('Unsupported ingredient reference source.');
  return adapter;
}

export function listIngredientReferenceImportAdapters(): IngredientReferenceImportAdapter[] {
  return [...adapters];
}
