import type { IngredientReferenceConnector } from '../../types/ingredientReference.js';

export const cirConnector: IngredientReferenceConnector = {
  source: {
    code: 'cir',
    name: 'Cosmetic Ingredient Review (CIR)',
    role: 'Published scientific safety assessments, conclusions, limitations, and supporting references.',
    officialUrl: 'https://www.cir-safety.org/',
    accessMethod: 'Official website for manual reference; no supported API or data feed was verified.',
    status: 'manual_import_required',
    automatedLookupAvailable: false,
    automatedImportAvailable: false,
    accessNotes:
      'The site robots policy sets a crawl delay and disallows its search paths. CARE does not automate requests or reproduce assessment text.',
  },
};
