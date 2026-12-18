import type { IngredientReferenceConnector } from '../../types/ingredientReference.js';

export const inkeeDecoderConnector: IngredientReferenceConnector = {
  source: {
    code: 'inkee_decoder',
    name: 'INKEEDecoder (formerly INCI Decoder)',
    role: 'Supplementary ingredient explanations and product ingredient-list references.',
    officialUrl: 'https://inkeedecoder.com/',
    accessMethod: 'Official website for manual reference; no supported API or reuse license was verified.',
    status: 'manual_import_required',
    automatedLookupAvailable: false,
    automatedImportAvailable: false,
    accessNotes:
      'The public robots policy allows some page crawling, but that is not permission to reuse the content. CARE does not scrape or import site data.',
  },
};
