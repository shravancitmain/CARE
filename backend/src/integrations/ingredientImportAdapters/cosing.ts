import type { IngredientReferenceImportAdapter } from './types.js';

export const cosingImportAdapter: IngredientReferenceImportAdapter = {
  sourceCode: 'cosing',
  allowedHosts: ['ec.europa.eu', 'api.tech.ec.europa.eu'],
  supportedFields: [
    'sourceIdentifierType',
    'sourceIdentifier',
    'sourceName',
    'alternativeNames',
    'alternativeNameType',
    'description',
    'functions',
    'regulatoryReferences',
    'supportingReferences',
    'sourceUrl',
    'publicationDate',
  ],
};
