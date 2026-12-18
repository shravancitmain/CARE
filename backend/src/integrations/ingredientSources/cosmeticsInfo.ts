import type { IngredientReferenceConnector } from '../../types/ingredientReference.js';

export const cosmeticsInfoConnector: IngredientReferenceConnector = {
  source: {
    code: 'cosmetics_info',
    name: 'CosmeticsInfo',
    role: 'Ingredient descriptions, functions, and published supporting information.',
    officialUrl: 'https://www.cosmeticsinfo.org/',
    accessMethod: 'Official website for manual reference; no supported API or licensed data feed was verified.',
    status: 'manual_import_required',
    automatedLookupAvailable: false,
    automatedImportAvailable: false,
    accessNotes:
      'The robots policy does not establish permission to reuse site content. CARE does not scrape or import content without an authorized access method.',
  },
};
