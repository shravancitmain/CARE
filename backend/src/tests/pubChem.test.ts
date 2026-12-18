import assert from 'node:assert/strict';
import test from 'node:test';
import {
  lookupPubChemIngredient,
  parsePubChemResponse,
  type PubChemProperty,
} from '../integrations/pubChem.js';
import { toImportRecord } from '../services/pubChemReferenceService.js';

function propertiesResponse(name: string, cid: number) {
  return {
    PropertyTable: {
      Properties: [
        {
          CID: cid,
          Title: name,
          IUPACName: 'example compound',
          MolecularFormula: 'C1H2',
          InChIKey: `EXAMPLE-${cid}`,
        },
      ],
    },
  };
}

function viewResponse(cid: number, publicationDate?: string) {
  return {
    Record: {
      RecordType: 'CID',
      RecordNumber: cid,
      RecordTitle: 'Example compound',
      Reference: [
        {
          ReferenceNumber: 7,
          SourceName: 'Cosmetic Ingredient Review (CIR)',
          SourceID: 'cir-record-7',
          Name: 'Example ingredient',
          Description: 'CIR source description',
          URL: 'https://cir-reports.cir-safety.org/report',
          LicenseURL: 'https://cir-safety.org/terms-use',
          Citation: 'CIR Expert Panel, 2024',
        },
        {
          ReferenceNumber: 8,
          SourceName: 'PubChem',
          SourceID: 'pubchem',
          Name: 'PubChem',
          URL: 'https://pubchem.ncbi.nlm.nih.gov/',
        },
      ],
      Section: [
        {
          TOCHeading: 'CAS',
          Information: [
            {
              ReferenceNumber: 8,
              Value: { StringWithMarkup: [{ String: '56-81-5' }] },
            },
          ],
        },
        {
          TOCHeading: 'Molecular Formula',
          Information: [
            {
              ReferenceNumber: 8,
              Value: { StringWithMarkup: [{ String: 'C1H2' }] },
            },
          ],
        },
        {
          TOCHeading: 'Cosmetic Ingredient Review Finding(s)',
          Information: [
            {
              ReferenceNumber: 7,
              Name: 'CIR Finding(s)',
              Reference: ['International Journal of Toxicology 2(1):1-2, 2024'],
              ExtendedReference: [
                {
                  Citation: 'International Journal of Toxicology 2(1):1-2, 2024',
                  ...(publicationDate ? { PublicationDate: publicationDate } : {}),
                },
              ],
              Value: {
                StringWithMarkup: [
                  { String: 'CIR assessment summary text.' },
                ],
              },
            },
          ],
        },
      ],
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('PubChem parser preserves compound properties and only CIR-explicit annotations as CIR', () => {
  const properties = propertiesResponse('Glycerol', 753);
  const view = viewResponse(753);
  const result = parsePubChemResponse('glycerin', properties, view, '2026-12-15T00:00:00.000Z');

  assert.equal(result.status, 'found');
  assert.equal(result.cid, 753);
  assert.equal(result.title, 'Glycerol');
  assert.equal(result.properties[0].MolecularFormula, 'C1H2');
  assert.equal(result.sourceUrl, 'https://pubchem.ncbi.nlm.nih.gov/compound/753');
  assert.equal(result.retrievedAt, '2026-12-15T00:00:00.000Z');
  assert.equal(result.annotations.length, 3);
  assert.equal(result.cirAnnotations.length, 1);
  assert.equal(result.cirAnnotations[0].reference?.sourceName, 'Cosmetic Ingredient Review (CIR)');
  assert.equal(result.cirAnnotations[0].reference?.licenseUrl, 'https://cir-safety.org/terms-use');
  assert.deepEqual(result.cirAnnotations[0].text, ['CIR assessment summary text.']);
  assert.deepEqual(
    result.cirAnnotations[0].citations.map((item) => item.citation),
    [
      'International Journal of Toxicology 2(1):1-2, 2024',
      'CIR Expert Panel, 2024',
    ],
  );
  assert.equal(result.cirAnnotations[0].citations.every((item) => item.publicationDate === null), true);
  assert.equal(result.identifiers.length, 1);
  assert.equal(result.identifiers[0].type, 'CAS');
  assert.equal(result.identifiers[0].value, '56-81-5');
  assert.equal(result.identifiers[0].reference?.sourceName, 'PubChem');
  assert.deepEqual(result.rawResponse, { pugRest: properties, pugView: view });
});

test('PubChem reference import preserves nested citations without inventing publication dates', () => {
  const properties = propertiesResponse('Glycerol', 753);
  const view = viewResponse(753);
  const result = parsePubChemResponse('glycerin', properties, view);
  const record = toImportRecord(
    result,
    { ingredientId: 'ingredient-id', ingredientName: 'Glycerin' },
    1,
  );
  const references = record.supporting_references as Array<{
    citations: Array<{ citation: string; publicationDate: string | null }>;
    reference: { sourceName: string | null; url: string | null; licenseUrl: string | null };
  }>;
  const cirReference = references.find(
    (reference) => reference.reference.sourceName === 'Cosmetic Ingredient Review (CIR)',
  );

  assert.equal(record.assessment_title, 'CIR Finding(s)');
  assert.equal(record.assessment_conclusion, 'CIR assessment summary text.');
  assert.equal(record.publication_date, null);
  assert.deepEqual(
    (record.original_record as Record<string, unknown>).pugView,
    view,
  );
  assert.deepEqual(
    cirReference?.citations.map((citation) => citation.citation),
    [
      'International Journal of Toxicology 2(1):1-2, 2024',
      'CIR Expert Panel, 2024',
    ],
  );
  assert.equal(cirReference?.reference.url, 'https://cir-reports.cir-safety.org/report');
  assert.equal(cirReference?.reference.licenseUrl, 'https://cir-safety.org/terms-use');
});

test('PubChem reference import preserves an explicit nested publication date', () => {
  const result = parsePubChemResponse(
    'glycerin',
    propertiesResponse('Glycerol', 753),
    viewResponse(753, '2024-03-15'),
  );
  const record = toImportRecord(
    result,
    { ingredientId: 'ingredient-id', ingredientName: 'Glycerin' },
    1,
  );

  assert.equal(record.publication_date, '2024-03-15');
});

test('PubChem general CIR annotations do not populate assessment conclusions', () => {
  const properties = propertiesResponse('Glycerol', 753);
  const view = {
    Record: {
      RecordType: 'CID',
      RecordNumber: 753,
      RecordTitle: 'Glycerol',
      Reference: [
        {
          ReferenceNumber: 7,
          SourceName: 'Cosmetic Ingredient Review (CIR)',
          SourceID: 'cir-record-7',
          URL: 'https://cir-reports.cir-safety.org/report',
          LicenseURL: 'https://cir-safety.org/terms-use',
        },
      ],
      Section: [{
        TOCHeading: 'Use and Manufacturing',
        Information: [{
          ReferenceNumber: 7,
          Name: 'Cosmetics',
          Value: { StringWithMarkup: [{ String: 'General cosmetics information.' }] },
        }],
      }],
    },
  };
  const result = parsePubChemResponse('glycerin', properties, view);
  const record = toImportRecord(
    result,
    { ingredientId: 'ingredient-id', ingredientName: 'Glycerin' },
    1,
  );

  assert.equal(result.cirAnnotations.length, 1);
  assert.equal(record.assessment_title, null);
  assert.equal(record.assessment_conclusion, null);
  assert.equal(record.publication_date, null);
});

test('PubChem lookup uses PUG REST then PUG View and normalizes the queried ingredient name', async () => {
  const requests: string[] = [];
  const result = await lookupPubChemIngredient('  Glycerin! ', {
    minimumRequestIntervalMs: 0,
    fetchImpl: async (input, init) => {
      requests.push(String(input));
      assert.equal(new Headers(init?.headers).get('Accept'), 'application/json');
      assert.match(new Headers(init?.headers).get('User-Agent') ?? '', /^CARE\//);
      return requests.length === 1
        ? jsonResponse(propertiesResponse('Glycerol', 753))
        : jsonResponse(viewResponse(753));
    },
  });

  assert.equal(result.status, 'found');
  assert.equal(result.normalizedName, 'glycerin');
  assert.equal(requests.length, 5);
  assert.match(requests[0], /compound\/name\/glycerin\/property/);
  assert.ok(requests.slice(1).every((url) => /pug_view\/data\/compound\/753\/JSON/.test(url)));
  assert.ok(requests[1].includes('heading=Names+and+Identifiers'));
  assert.ok(requests[2].includes('heading=Chemical+and+Physical+Properties'));
  assert.ok(requests[3].includes('heading=Toxicity'));
  assert.ok(requests[4].includes('heading=Use+and+Manufacturing'));
  assert.equal(result.cirAnnotations.length, 4);
  assert.equal(result.identifiers[0].value, '56-81-5');
  assert.deepEqual(result.rawResponse.pugView, [
    { heading: 'Names and Identifiers', response: viewResponse(753) },
    { heading: 'Chemical and Physical Properties', response: viewResponse(753) },
    { heading: 'Toxicity', response: viewResponse(753) },
    { heading: 'Use and Manufacturing', response: viewResponse(753) },
  ]);
});

test('mocked PubChem integration resolves Niacinamide to CID 936', async () => {
  const requests: string[] = [];
  const result = await lookupPubChemIngredient('Niacinamide', {
    minimumRequestIntervalMs: 0,
    fetchImpl: async (input) => {
      requests.push(String(input));
      return requests.length === 1
        ? jsonResponse(propertiesResponse('Niacinamide', 936))
        : jsonResponse(viewResponse(936));
    },
  });

  assert.equal(result.status, 'found');
  assert.equal(result.cid, 936);
  assert.equal(result.title, 'Niacinamide');
  assert.equal(requests.length, 5);
  assert.match(requests[0], /\/name\/niacinamide\//);
  assert.ok(requests.slice(1).every((url) => url.includes('/936/')));
});

test('PubChem lookup handles no record, ambiguous matches and malformed payloads', async () => {
  const noRecord = await lookupPubChemIngredient('not a real compound', {
    minimumRequestIntervalMs: 0,
    fetchImpl: async () => new Response('not found', { status: 404 }),
  });
  assert.equal(noRecord.status, 'not_found');
  assert.equal(noRecord.cid, null);

  const ambiguous = await lookupPubChemIngredient('ambiguous', {
    minimumRequestIntervalMs: 0,
    fetchImpl: async () =>
      jsonResponse({
        PropertyTable: {
          Properties: [
            { CID: 1, Title: 'First' },
            { CID: 2, Title: 'Second' },
          ] satisfies PubChemProperty[],
        },
      }),
  });
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.properties.length, 2);

  await assert.rejects(
    lookupPubChemIngredient('malformed', {
      minimumRequestIntervalMs: 0,
      fetchImpl: async () => new Response('{bad json'),
    }),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'PUBCHEM_MALFORMED_RESPONSE',
  );
});

test('PubChem lookup retries transient errors and reports rate limits and timeouts', async () => {
  let transientCalls = 0;
  const recovered = await lookupPubChemIngredient('recovered', {
    minimumRequestIntervalMs: 0,
    fetchImpl: async () => {
      transientCalls += 1;
      if (transientCalls < 3) return new Response('temporarily unavailable', { status: 503 });
      return transientCalls === 3
        ? jsonResponse(propertiesResponse('Recovered', 10))
        : jsonResponse(viewResponse(10));
    },
  });
  assert.equal(recovered.status, 'found');
  assert.equal(transientCalls, 7);

  await assert.rejects(
    lookupPubChemIngredient('rate limited', {
      minimumRequestIntervalMs: 0,
      fetchImpl: async () =>
        new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '31' },
        }),
    }),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'PUBCHEM_RATE_LIMITED',
  );

  await assert.rejects(
    lookupPubChemIngredient('timeout', {
      timeoutMs: 1,
      minimumRequestIntervalMs: 0,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    }),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'PUBCHEM_TIMEOUT',
  );
});
