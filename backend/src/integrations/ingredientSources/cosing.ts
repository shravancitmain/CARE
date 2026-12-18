import type { IngredientReferenceConnector } from '../../types/ingredientReference.js';

export const cosingConnector: IngredientReferenceConnector = {
  source: {
    code: 'cosing',
    name: 'European Commission CosIng',
    role: 'Cosmetic ingredient nomenclature and EU regulatory annex reference information.',
    officialUrl: 'https://ec.europa.eu/growth/tools-databases/cosing/',
    accessMethod:
      'Contributor-triggered import of official CSV exports for Annexes II–VI; no supported search API was verified.',
    status: 'official_bulk_import_available',
    automatedLookupAvailable: false,
    automatedImportAvailable: true,
    accessNotes:
      'These exports cover regulatory annexes, not the full CosIng inventory or ingredient functions. CosIng is informational and non-legally-binding; an annex reference is not a safety or product-approval conclusion.',
  },
};
