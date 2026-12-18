import type { IngredientReferenceImportAdapter } from './types.js';

export const cirImportAdapter: IngredientReferenceImportAdapter = {
  sourceCode: 'cir',
  allowedHosts: ['cir-safety.org', 'www.cir-safety.org'],
  supportedFields: [
    'sourceIdentifierType',
    'sourceIdentifier',
    'sourceName',
    'alternativeNames',
    'alternativeNameType',
    'description',
    'assessmentTitle',
    'assessmentConclusion',
    'assessmentLimitations',
    'supportingReferences',
    'sourceUrl',
    'publicationDate',
  ],
};
