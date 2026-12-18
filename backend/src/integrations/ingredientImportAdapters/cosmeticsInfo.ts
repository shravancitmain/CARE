import type { IngredientReferenceImportAdapter } from './types.js';

export const cosmeticsInfoImportAdapter: IngredientReferenceImportAdapter = {
  sourceCode: 'cosmetics_info',
  allowedHosts: ['cosmeticsinfo.org', 'www.cosmeticsinfo.org'],
  supportedFields: [
    'sourceIdentifierType',
    'sourceIdentifier',
    'sourceName',
    'alternativeNames',
    'alternativeNameType',
    'description',
    'functions',
    'supportingReferences',
    'sourceUrl',
    'publicationDate',
  ],
};
