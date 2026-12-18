import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IngredientReferenceCard } from '../src/components/IngredientReferenceCard';
import type { IngredientReferenceRecord } from '../src/services/catalogueApi';

test('ingredient reference card renders PubChem chemistry, CIR findings and citations separately', () => {
  const reference: IngredientReferenceRecord = {
    id: 'reference-id',
    source_ingredient_name: 'Niacinamide',
    source_url: 'https://pubchem.ncbi.nlm.nih.gov/compound/936',
    source_description: null,
    source_functions: [],
    regulatory_references: [],
    supporting_references: [],
    assessment_title: 'CIR Finding(s)',
    assessment_conclusion: 'Stored CIR assessment conclusion.',
    assessment_limitations: 'Assessment limitations.',
    publication_date: '2024-01-01',
    retrieved_at: '2026-12-16T00:00:00.000Z',
    verification_status: 'unverified',
    review_status: 'pending',
    source: { code: 'pubchem', name: 'PubChem', source_type: 'reference' },
    pubChem: {
      status: 'found',
      normalizedName: 'niacinamide',
      retrievedAt: '2026-12-16T00:00:00.000Z',
      cid: 936,
      title: 'Niacinamide',
      properties: [{
        CID: 936,
        IUPACName: 'pyridine-3-carboxamide',
        MolecularFormula: 'C6H6N2O',
      }],
      identifiers: [],
      annotations: [{
        heading: 'Cosmetic Ingredient Review Finding(s)',
        description: null,
        sectionUrl: null,
        name: 'CIR Finding(s)',
        text: ['CIR annotation text for testing.'],
        citations: [{ citation: 'CIR Expert Panel, 2024', publicationDate: '2024-01-01' }],
        reference: {
          referenceNumber: 7,
          sourceName: 'Cosmetic Ingredient Review (CIR)',
          sourceId: 'cir-record',
          name: 'CIR report',
          description: null,
          url: 'https://cir-reports.cir-safety.org/report',
          licenseUrl: 'https://cir-safety.org/terms-use',
          citation: 'CIR Expert Panel, 2024',
          publicationDate: '2024-01-01',
        },
      }],
      cirAnnotations: [{
        heading: 'Cosmetic Ingredient Review Finding(s)',
        description: null,
        sectionUrl: null,
        name: 'CIR Finding(s)',
        text: ['CIR annotation text for testing.'],
        citations: [{ citation: 'CIR Expert Panel, 2024', publicationDate: '2024-01-01' }],
        reference: {
          referenceNumber: 7,
          sourceName: 'Cosmetic Ingredient Review (CIR)',
          sourceId: 'cir-record',
          name: 'CIR report',
          description: null,
          url: 'https://cir-reports.cir-safety.org/report',
          licenseUrl: 'https://cir-safety.org/terms-use',
          citation: 'CIR Expert Panel, 2024',
          publicationDate: '2024-01-01',
        },
      }],
      sourceUrl: 'https://pubchem.ncbi.nlm.nih.gov/compound/936',
    },
  };

  const markup = renderToStaticMarkup(createElement(IngredientReferenceCard, { reference }));

  assert.match(markup, /CID 936/);
  assert.match(markup, /C6H6N2O/);
  assert.match(markup, /CIR annotation text for testing\./);
  assert.match(markup, /Stored CIR assessment conclusion\./);
  assert.match(markup, /CIR Expert Panel, 2024/);
  assert.match(markup, /https:\/\/cir-reports\.cir-safety\.org\/report/);
  assert.match(markup, /ingredient-level/);
  assert.match(markup, /individual safety/);
});
