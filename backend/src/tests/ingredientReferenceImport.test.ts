import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { NextFunction, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createIntegrationsRouter } from '../routes/integrations.js';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  IngredientReferenceImportInputError,
  parseIngredientReferenceImport,
} from '../services/ingredientReferenceImportParser.js';
import { previewIngredientReferenceImport } from '../services/ingredientReferenceImportService.js';
import { matchIngredientReferenceImport } from '../services/ingredientReferenceMatcher.js';
import { isCatalogueIngredientEditor } from '../middleware/catalogueContributorMiddleware.js';

const sourceUrl = 'https://ec.europa.eu/growth/tools-databases/cosing/';

interface MockQueryResult {
  data: Record<string, unknown>[];
  error: null;
}

class MockImportQuery implements PromiseLike<MockQueryResult> {
  private readonly filters: Array<{ column: string; value: unknown; isList: boolean }> = [];

  constructor(
    private readonly rows: Record<string, unknown>[],
  ) {}

  select(_columns: string): this {
    return this;
  }

  in(column: string, values: string[]): this {
    this.filters.push({ column, value: values, isList: true });
    return this;
  }

  eq(column: string, value: string): this {
    this.filters.push({ column, value, isList: false });
    return this;
  }

  maybeSingle(): Promise<{ data: Record<string, unknown> | null; error: null }> {
    return Promise.resolve({ data: this.filtered()[0] ?? null, error: null });
  }

  then<TResult1 = MockQueryResult, TResult2 = never>(
    onfulfilled?: ((value: MockQueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve({ data: this.filtered(), error: null }).then(onfulfilled, onrejected);
  }

  private filtered(): Record<string, unknown>[] {
    return this.rows.filter((row) =>
      this.filters.every(({ column, value, isList }) =>
        isList ? (value as unknown[]).includes(row[column]) : row[column] === value,
      ),
    );
  }
}

function createMockReferenceClient(
  tables: Record<string, Record<string, unknown>[]>,
): SupabaseClient {
  return {
    from: (table: string) => new MockImportQuery(tables[table] ?? []),
  } as unknown as SupabaseClient;
}

test('manual reference import preserves source provenance and leaves absent fields empty', () => {
  const preview = parseIngredientReferenceImport({
    sourceCode: 'cosing',
    inputFormat: 'manual',
    content: {
      name: 'Glycerin',
      page: sourceUrl,
      note: 'Source-reported description',
    },
    fieldMapping: {
      sourceName: 'name',
      sourceUrl: 'page',
      description: 'note',
    },
  });

  assert.equal(preview.validRows, 1);
  assert.equal(preview.records[0].source_ingredient_name, 'Glycerin');
  assert.equal(preview.records[0].source_url, sourceUrl);
  assert.equal(preview.records[0].source_description, 'Source-reported description');
  assert.equal(preview.records[0].source_functions.length, 0);
  assert.equal(preview.records[0].assessment_conclusion, null);
  assert.deepEqual(preview.records[0].original_record, {
    name: 'Glycerin',
    page: sourceUrl,
    note: 'Source-reported description',
  });
  assert.equal(preview.records[0].ingredient_id, null);
  assert.equal(preview.records[0].ingredient_match_status, 'unknown');
  assert.ok(Number.isFinite(Date.parse(preview.records[0].retrieved_at)));
});

test('preview prepares a dry-run result using only read queries', async () => {
  const { preview } = await previewIngredientReferenceImport(
    createMockReferenceClient({
      data_sources: [{ id: 'source-id', code: 'cosing' }],
    }),
    {
      sourceCode: 'cosing',
      inputFormat: 'manual',
      content: { name: 'Unlisted Ingredient' },
      fieldMapping: { sourceName: 'name' },
      defaultSourceUrl: sourceUrl,
    },
  );

  assert.equal(preview.validRows, 1);
  assert.equal(preview.records[0].ingredient_match_status, 'unknown');
  assert.equal(preview.records[0].ingredient_id, null);
});

test('CSV import retains valid rows and reports invalid rows without fabricating data', () => {
  const preview = parseIngredientReferenceImport({
    sourceCode: 'cosing',
    inputFormat: 'csv',
    content: `name,url\nGlycerin,${sourceUrl}\n,${sourceUrl}\n`,
    fieldMapping: { sourceName: 'name', sourceUrl: 'url' },
  });

  assert.equal(preview.totalRows, 2);
  assert.equal(preview.validRows, 1);
  assert.equal(preview.rejectedRows, 1);
  assert.equal(preview.errors[0].code, 'REQUIRED_FIELD_MISSING');
  assert.equal(preview.records[0].source_description, null);
});

test('repeat rows are deduplicated deterministically within a preview', () => {
  const record = { name: 'Glycerin', page: sourceUrl };
  const preview = parseIngredientReferenceImport({
    sourceCode: 'cosing',
    inputFormat: 'json',
    content: [record, record],
    fieldMapping: { sourceName: 'name', sourceUrl: 'page' },
  });

  assert.equal(preview.totalRows, 2);
  assert.equal(preview.validRows, 1);
  assert.equal(preview.duplicateRows, 1);
  assert.equal(preview.records.length, 1);
});

test('source URLs must use HTTPS and an approved host for the selected source', () => {
  const sourceRecords = [
    { sourceCode: 'cosing', sourceUrl: 'https://ec.europa.eu/growth/tools-databases/cosing/' },
    { sourceCode: 'cir', sourceUrl: 'https://www.cir-safety.org/' },
    { sourceCode: 'cosmetics_info', sourceUrl: 'https://www.cosmeticsinfo.org/' },
    { sourceCode: 'inkee_decoder', sourceUrl: 'https://inkeedecoder.com/' },
  ];

  for (const { sourceCode, sourceUrl: officialUrl } of sourceRecords) {
    const preview = parseIngredientReferenceImport({
      sourceCode,
      inputFormat: 'manual',
      content: { name: 'Source record' },
      fieldMapping: { sourceName: 'name' },
      defaultSourceUrl: officialUrl,
    });
    assert.equal(preview.records[0].source_url, officialUrl);
  }

  for (const invalidUrl of [
    'http://ec.europa.eu/growth/tools-databases/cosing/',
    'https://example.org/claimed-cosing-record',
    'https://www.cir-safety.org@attacker.example/record',
  ]) {
    assert.throws(
      () =>
        parseIngredientReferenceImport({
          sourceCode: 'cosing',
          inputFormat: 'manual',
          content: { name: 'Source record' },
          fieldMapping: { sourceName: 'name' },
          defaultSourceUrl: invalidUrl,
        }),
      (error: unknown) =>
        error instanceof IngredientReferenceImportInputError &&
        error.code === 'SOURCE_URL_INVALID',
    );
  }
});

test('fingerprints include source URL and mapped observation but exclude retrieval time', async () => {
  const request = {
    sourceCode: 'cosing',
    inputFormat: 'manual',
    content: { name: 'Glycerin', description: 'Source statement' },
    fieldMapping: { sourceName: 'name', description: 'description' },
  };
  const firstUrl = 'https://ec.europa.eu/growth/tools-databases/cosing/record/1';
  const secondUrl = 'https://ec.europa.eu/growth/tools-databases/cosing/record/2';
  const first = parseIngredientReferenceImport({
    ...request,
    defaultSourceUrl: firstUrl,
  }).records[0];
  await new Promise((resolve) => setTimeout(resolve, 5));
  const repeated = parseIngredientReferenceImport({
    ...request,
    defaultSourceUrl: firstUrl,
  }).records[0];
  const changedSourceUrl = parseIngredientReferenceImport({
    ...request,
    defaultSourceUrl: secondUrl,
  }).records[0];
  const changedMappedValue = parseIngredientReferenceImport({
    ...request,
    content: { name: 'Glycerin', description: 'Changed source statement' },
    defaultSourceUrl: firstUrl,
  }).records[0];

  assert.equal(first.record_fingerprint, repeated.record_fingerprint);
  assert.equal(first.retrieved_at === repeated.retrieved_at, false);
  assert.notEqual(first.record_fingerprint, changedSourceUrl.record_fingerprint);
  assert.notEqual(first.record_fingerprint, changedMappedValue.record_fingerprint);
});

test('matcher keeps unknown names unresolved and reports alias and source-identifier conflicts', async () => {
  const parsed = parseIngredientReferenceImport({
    sourceCode: 'cosing',
    inputFormat: 'json',
    content: [
      { name: 'Glycerin', idType: 'cas', id: 'existing-id', note: 'new observation' },
      { name: 'Other Name', idType: 'cas', id: 'repeated-id', note: 'first observation' },
      { name: 'Other Name', idType: 'cas', id: 'repeated-id', note: 'second observation' },
      { name: 'Ambiguous Alias' },
      { name: 'Unlisted Name' },
    ],
    fieldMapping: {
      sourceName: 'name',
      sourceUrl: 'url',
      sourceIdentifierType: 'idType',
      sourceIdentifier: 'id',
      description: 'note',
    },
    defaultSourceUrl: sourceUrl,
  });
  const preview = await matchIngredientReferenceImport(
    createMockReferenceClient({
      data_sources: [{ id: 'source-id', code: 'cosing' }],
      ingredients: [
        {
          id: 'ingredient-1',
          inci_name: 'Glycerin',
          normalized_name: 'glycerin',
          cas_number: 'existing-id',
          ec_number: null,
        },
      ],
      ingredient_aliases: [
        { ingredient_id: 'ingredient-1', normalized_alias: 'ambiguous alias' },
        { ingredient_id: 'ingredient-2', normalized_alias: 'ambiguous alias' },
      ],
      ingredient_reference_records: [
        {
          data_source_id: 'source-id',
          record_fingerprint: 'previous-fingerprint',
          source_identifier_type: 'cas',
          source_identifier: 'existing-id',
        },
      ],
    }),
    parsed,
  );

  assert.equal(preview.records.length, 5);
  assert.equal(preview.records[0].ingredient_match_status, 'conflicting');
  assert.equal(preview.records[0].ingredient_id, 'ingredient-1');
  assert.equal(preview.records[1].ingredient_match_status, 'conflicting');
  assert.equal(preview.records[2].ingredient_match_status, 'conflicting');
  assert.equal(preview.records[3].ingredient_match_status, 'conflicting');
  assert.equal(preview.records[3].ingredient_id, null);
  assert.equal(preview.records[4].ingredient_match_status, 'unknown');
  assert.equal(preview.records[4].ingredient_id, null);
  assert.equal(preview.conflictRows, 4);
  assert.equal(preview.unknownIngredientRows, 3);
});

test('matcher treats a previously imported fingerprint as a duplicate on repeat import', async () => {
  const parsed = parseIngredientReferenceImport({
    sourceCode: 'cosing',
    inputFormat: 'manual',
    content: { name: 'Glycerin' },
    fieldMapping: { sourceName: 'name' },
    defaultSourceUrl: sourceUrl,
  });
  const preview = await matchIngredientReferenceImport(
    createMockReferenceClient({
      data_sources: [{ id: 'source-id', code: 'cosing' }],
      ingredient_reference_records: [
        {
          data_source_id: 'source-id',
          record_fingerprint: parsed.records[0].record_fingerprint,
          source_identifier_type: null,
          source_identifier: null,
        },
      ],
    }),
    parsed,
  );

  assert.equal(preview.records.length, 0);
  assert.equal(preview.validRows, 0);
  assert.equal(preview.duplicateRows, 1);
});

test('invalid format, source-specific fields, and malformed CSV are rejected', () => {
  assert.throws(
    () =>
      parseIngredientReferenceImport({
        sourceCode: 'cosing',
        inputFormat: 'manual',
        content: { name: 'Glycerin' },
        fieldMapping: { sourceName: 'name', assessmentConclusion: 'assessment' },
      }),
    (error: unknown) =>
      error instanceof IngredientReferenceImportInputError &&
      error.code === 'FIELD_NOT_SUPPORTED_BY_SOURCE',
  );
  assert.throws(
    () =>
      parseIngredientReferenceImport({
        sourceCode: 'cosing',
        inputFormat: 'csv',
        content: 'name,url\n"Glycerin,https://example.org',
        fieldMapping: { sourceName: 'name', sourceUrl: 'url' },
      }),
    (error: unknown) =>
      error instanceof IngredientReferenceImportInputError &&
      error.code === 'UNTERMINATED_CSV_QUOTE',
  );
});

test('contributor allowlist denies empty or non-matching IDs and accepts only exact configured IDs', () => {
  assert.equal(isCatalogueIngredientEditor('user-a', ''), false);
  assert.equal(isCatalogueIngredientEditor('user-a', 'user-b,user-c'), false);
  assert.equal(isCatalogueIngredientEditor('user-a', ' user-b, user-a '), true);
});

test('ingredient reference import route denies non-contributors before import processing', async () => {
  const previousAllowlist = process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
  process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = '';
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter(
      {},
      (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
        req.auth = {
          user: { id: 'test-user', email: null },
          accessToken: 'verified-test-token',
          supabase: {} as never,
        };
        next();
      },
    ),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/integrations/ingredient-reference-imports/preview`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'FORBIDDEN');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previousAllowlist === undefined) {
      delete process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
    } else {
      process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = previousAllowlist;
    }
  }
});
