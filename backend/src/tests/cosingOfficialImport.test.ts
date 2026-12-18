import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { NextFunction, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  combineOfficialCosIngImports,
  fetchOfficialCosIngExports,
  parseOfficialCosIngAnnex,
} from '../integrations/cosingOfficialImport.js';
import { createIntegrationsRouter } from '../routes/integrations.js';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { matchIngredientReferenceImport } from '../services/ingredientReferenceMatcher.js';
import type { FetchedCosIngAnnex } from '../integrations/cosingOfficialImport.js';
import { parseIngredientReferenceImport } from '../services/ingredientReferenceImportParser.js';

const csv = [
  'File creation date: 15/12/2026',
  'ANNEX III · Last update: 13/11/2026',
  '',
  'Reference Number,Chemical name / INN,Name of Common Ingredients Glossary,CAS No,EC No,SCCS opinions,Update Date,Maximum concentration',
  '1,GLYCERIN,Glycerin,56-81-5,200-289-5,,13/11/2026,',
].join('\n');

class MockQuery implements PromiseLike<{ data: Record<string, unknown>[]; error: null }> {
  private readonly filters: Array<{ column: string; value: unknown }> = [];

  constructor(
    private readonly rows: Record<string, unknown>[],
    private readonly onIn?: (column: string, values: string[]) => void,
  ) {}

  select(_columns: string): this {
    return this;
  }

  in(column: string, values: string[]): this {
    this.filters.push({ column, value: values });
    this.onIn?.(column, values);
    return this;
  }

  eq(column: string, value: string): this {
    this.filters.push({ column, value });
    return this;
  }

  maybeSingle(): Promise<{ data: Record<string, unknown> | null; error: null }> {
    return Promise.resolve({ data: this.filtered()[0] ?? null, error: null });
  }

  then<TResult1 = { data: Record<string, unknown>[]; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: Record<string, unknown>[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve({ data: this.filtered(), error: null }).then(onfulfilled, onrejected);
  }

  private filtered(): Record<string, unknown>[] {
    return this.rows.filter((row) =>
      this.filters.every(({ column, value }) =>
        Array.isArray(value) ? value.includes(row[column]) : row[column] === value,
      ),
    );
  }
}

function createMatchClient(
  onIn?: (column: string, values: string[]) => void,
): SupabaseClient {
  const tables: Record<string, Record<string, unknown>[]> = {
    data_sources: [{ id: 'cosing-source-id', code: 'cosing' }],
    ingredients: [
      {
        id: 'glycerin-id',
        inci_name: 'Glycerin',
        normalized_name: 'glycerin',
        cas_number: '56-81-5',
        ec_number: '200-289-5',
      },
    ],
    ingredient_aliases: [],
    ingredient_reference_records: [],
  };
  return {
    from: (table: string) => new MockQuery(tables[table] ?? [], onIn),
  } as unknown as SupabaseClient;
}

function makeExport(annex: FetchedCosIngAnnex['annex']): FetchedCosIngAnnex {
  const url = `https://api.tech.ec.europa.eu/cosing20/1.0/api/annexes/${annex}/export-csv`;
  return {
    annex,
    url,
    csv: csv.replace('ANNEX III', `ANNEX ${annex}`),
    sha256: `${annex.toLowerCase()}${'0'.repeat(62)}`,
    byteLength: Buffer.byteLength(csv),
    lastUpdated: '13/11/2026',
    fileMetadata: 'File creation date · Last update: 13/11/2026',
  };
}

test('CosIng annex parser preserves regulatory references and does not invent functions or publication dates', () => {
  const result = parseOfficialCosIngAnnex(makeExport('III'));
  const record = result.preview.records[0];
  const regulatory = record.regulatory_references[0] as Record<string, unknown>;

  assert.equal(record.source_ingredient_name, 'Glycerin');
  assert.equal(record.source_url, 'https://api.tech.ec.europa.eu/cosing20/1.0/api/annexes/III/export-csv');
  assert.equal(record.publication_date, null);
  assert.deepEqual(record.source_functions, []);
  assert.equal(regulatory.jurisdiction, 'EU');
  assert.equal(regulatory.annex, 'Annex III');
  assert.equal(regulatory.sourceUpdateDate, '13/11/2026');
  assert.equal(record.original_record['Chemical name / INN'], 'GLYCERIN');
  assert.equal(result.lastUpdated, '13/11/2026');
});

test('CosIng name and identifier matching remain deterministic while multi-subject rows stay unresolved', async () => {
  const single = parseOfficialCosIngAnnex(makeExport('III')).preview;
  const matched = await matchIngredientReferenceImport(createMatchClient(), single);
  assert.equal(matched.records[0].ingredient_id, 'glycerin-id');
  assert.equal(matched.records[0].ingredient_match_status, 'exact_name');

  const multipleSubjects = csv.replace('Glycerin,56-81-5', 'Glycerin / Niacinamide,56-81-5');
  const ambiguous = parseOfficialCosIngAnnex({
    ...makeExport('III'),
    csv: multipleSubjects,
  }).preview;
  const unresolved = await matchIngredientReferenceImport(createMatchClient(), ambiguous);
  assert.equal(unresolved.records[0].ingredient_id, null);
  assert.equal(unresolved.records[0].ingredient_match_status, 'ambiguous');
});

test('matcher skips long non-matchable CosIng chemical names', async () => {
  const chemicalName = 'C'.repeat(1_000);
  const parsed = parseOfficialCosIngAnnex({
    ...makeExport('II'),
    csv: [
      'File creation date: 15/12/2026',
      'ANNEX II · Last update: 13/11/2026',
      'Reference Number,Chemical name / INN,Name of Common Ingredients Glossary,CAS No,EC No',
      `7,${chemicalName},,56-81-5,200-289-5`,
    ].join('\n'),
  }).preview;
  const nameQueries: string[][] = [];
  await matchIngredientReferenceImport(
    createMatchClient((column, values) => {
      if (column === 'normalized_name') nameQueries.push(values);
    }),
    parsed,
  );
  assert.equal(nameQueries.flat().includes(chemicalName.toLowerCase()), false);
});

test('matcher limits PostgREST IN filters by encoded query size', async () => {
  const content = Array.from({ length: 100 }, (_, index) => ({
    name: `${'ingredient'.repeat(10)}-${index}`,
  }));
  const parsed = parseIngredientReferenceImport({
    sourceCode: 'cosing',
    inputFormat: 'json',
    content,
    fieldMapping: { sourceName: 'name' },
    defaultSourceUrl: 'https://ec.europa.eu/growth/tools-databases/cosing/',
  });
  const observed: Array<{ column: string; values: string[] }> = [];
  await matchIngredientReferenceImport(
    createMatchClient((column, values) => observed.push({ column, values })),
    parsed,
  );
  const nameQueries = observed.filter((query) => query.column === 'normalized_name');
  assert.ok(nameQueries.length > 1);
  for (const { values } of nameQueries) {
    const encodedBytes =
      encodeURIComponent('in.(').length +
      values.reduce(
        (total, value, index) =>
          total +
          (index ? encodeURIComponent(',').length : 0) +
          encodeURIComponent(`"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).length,
        0,
      ) +
      encodeURIComponent(')').length;
    assert.ok(encodedBytes <= 4_000);
  }
});

test('official CosIng import combines exactly Annexes II through VI and fingerprints source files', () => {
  const result = combineOfficialCosIngImports(
    ['II', 'III', 'IV', 'V', 'VI'].map((annex) =>
      makeExport(annex as FetchedCosIngAnnex['annex']),
    ),
  );
  assert.equal(result.sourceFiles.length, 5);
  assert.equal(result.preview.records.length, 5);
  assert.match(result.preview.fileSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.match(result.datasetVersion, /III:File creation date:.*Last update: 13\/11\/2026/);
  assert.throws(
    () => combineOfficialCosIngImports([makeExport('III')]),
    /All five official CosIng annexes are required/,
  );
});

test('official CosIng downloads are sequential, bounded, and retry transient server errors', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    calls += 1;
    assert.equal(init?.redirect, 'error');
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const annex = url.match(/annexes\/([IVX]+)\/export-csv/)?.[1] ?? '';
    if (calls === 1) return new Response('', { status: 503 });
    return new Response(csv.replace('ANNEX III', `ANNEX ${annex}`), { status: 200 });
  };
  const files = await fetchOfficialCosIngExports(fetchImpl, async () => undefined);
  assert.equal(calls, 6);
  assert.deepEqual(files.map((file) => file.annex), ['II', 'III', 'IV', 'V', 'VI']);
});

test('official CosIng import endpoint rejects non-contributors before retrieving source data', async () => {
  let fetchCount = 0;
  const authMiddleware = (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ) => {
    req.auth = {
      user: { id: `ordinary-user-${randomUUID()}`, email: null },
      accessToken: 'verified-test-token',
      supabase: {} as SupabaseClient,
    };
    next();
  };
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter(
      {
        fetchCosIngExports: async () => {
          fetchCount += 1;
          return [];
        },
      },
      authMiddleware,
    ),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/integrations/ingredient-reference-imports/cosing-official/preview`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    );
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'FORBIDDEN');
    assert.equal(fetchCount, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('authorized CosIng preview imports only the re-fetched matching dataset through the atomic RPC', async () => {
  const contributorId = `contributor-${randomUUID()}`;
  const previousAllowlist = process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
  process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = contributorId;
  const matchClient = createMatchClient();
  let rpcCalls = 0;
  const adminClient = {
    from: (table: string) =>
      new MockQuery(
        table === 'data_sources' ? [{ id: 'cosing-source-id', code: 'cosing' }] : [],
      ),
    rpc: async () => {
      rpcCalls += 1;
      return {
        data: {
          import_id: 'import-id',
          status: 'completed',
          total_rows: 5,
          imported_rows: 5,
          duplicate_rows: 0,
          conflict_rows: 0,
          rejected_rows: 0,
        },
        error: null,
      };
    },
  } as unknown as SupabaseClient;
  const authMiddleware = (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ) => {
    req.auth = {
      user: { id: contributorId, email: null },
      accessToken: 'verified-test-token',
      supabase: matchClient,
    };
    next();
  };
  const files = ['II', 'III', 'IV', 'V', 'VI'].map((annex) =>
    makeExport(annex as FetchedCosIngAnnex['annex']),
  );
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter(
      {
        createAdminClient: () => adminClient,
        fetchCosIngExports: async () => files,
      },
      authMiddleware,
    ),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}/api/integrations/ingredient-reference-imports/cosing-official`;
    const previewResponse = await fetch(`${baseUrl}/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(previewResponse.status, 200);
    const { preview } = await previewResponse.json();
    assert.equal(rpcCalls, 0);
    const importResponse = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileSha256: preview.fileSha256 }),
    });
    assert.equal(importResponse.status, 201);
    assert.equal(rpcCalls, 1);
    assert.equal((await importResponse.json()).summary.importedRows, 5);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previousAllowlist === undefined) {
      delete process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
    } else {
      process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = previousAllowlist;
    }
  }
});
