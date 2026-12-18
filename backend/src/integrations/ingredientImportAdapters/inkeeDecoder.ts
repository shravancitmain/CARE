import type { IngredientReferenceImportAdapter } from './types.js';

export const inkeeDecoderImportAdapter: IngredientReferenceImportAdapter = {
  sourceCode: 'inkee_decoder',
  allowedHosts: ['inkeedecoder.com', 'www.inkeedecoder.com'],
  supportedFields: [
    'sourceIdentifierType',
    'sourceIdentifier',
    'sourceName',
    'alternativeNames',
    'alternativeNameType',
    'description',
    'supportingReferences',
    'sourceUrl',
    'publicationDate',
  ],
};
