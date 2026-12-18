import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { enrichProductVersionIngredients } from '../services/ingredientEnrichmentService.js';

function createClient(
  originalIngredientText: string | null,
  existingIngredients: Array<{ id: string; position: number }> = [],
) {
  const insertedRows: Array<Record<string, unknown>> = [];
  const canonicalIngredients = [
    { id: 'glycerin-id', inci_name: 'Glycerin', normalized_name: 'glycerin' },
    { id: 'water-id', inci_name: 'Aqua', normalized_name: 'aqua' },
  ];

  const client = {
    from(table: string) {
      return {
        select() {
          return this;
        },
        in() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        insert(rows: Array<Record<string, unknown>>) {
          insertedRows.push(...rows);
          return Promise.resolve({ error: null });
        },
        then(
          resolve: (value: { data: unknown[]; error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) {
          const data =
            table === 'ingredients'
              ? canonicalIngredients
              : table === 'ingredient_aliases'
                ? []
                : table === 'evidence_records'
                  ? originalIngredientText === null
                    ? []
                    : [{
                        id: 'evidence-id',
                        product_version_id: 'version-id',
                        original_ingredient_text: originalIngredientText,
                      }]
                  : existingIngredients;
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    insertedRows,
  };
}

test('ingredient enrichment deterministically matches exact names and preserves source label text', async () => {
  const originalIngredientText = 'Glycerin, Aqua, Unlisted ingredient';
  const { client, insertedRows } = createClient(originalIngredientText);
  const result = await enrichProductVersionIngredients(
    client,
    'version-id',
    'user-id',
    originalIngredientText,
    false,
  );

  assert.equal(result.extractedCount, 3);
  assert.equal(result.matchedCount, 2);
  assert.equal(result.unmatchedCount, 1);
  assert.equal(result.insertedCount, 3);
  assert.equal(result.formulationAlreadyRecorded, false);
  assert.deepEqual(
    insertedRows.map((row) => ({
      ingredient_id: row.ingredient_id,
      position: row.position,
      raw_ingredient_text: row.raw_ingredient_text,
      match_status: row.match_status,
    })),
    [
      {
        ingredient_id: 'glycerin-id',
        position: 1,
        raw_ingredient_text: 'Glycerin',
        match_status: 'exact_inci',
      },
      {
        ingredient_id: 'water-id',
        position: 2,
        raw_ingredient_text: 'Aqua',
        match_status: 'exact_inci',
      },
      {
        ingredient_id: null,
        position: 3,
        raw_ingredient_text: 'Unlisted ingredient',
        match_status: 'unmatched',
      },
    ],
  );
});

test('ingredient enrichment never overwrites an existing product formulation', async () => {
  const existing = [{ id: 'existing-row', position: 1 }];
  const { client, insertedRows } = createClient('Glycerin, Aqua', existing);
  const result = await enrichProductVersionIngredients(
    client,
    'version-id',
    'user-id',
    'Glycerin, Aqua',
    false,
  );

  assert.equal(result.formulationAlreadyRecorded, true);
  assert.equal(result.insertedCount, 0);
  assert.deepEqual(insertedRows, []);
});

test('ingredient enrichment refuses to persist parsed rows without matching evidence', async () => {
  const { client, insertedRows } = createClient(null);

  await assert.rejects(
    enrichProductVersionIngredients(
      client,
      'version-id',
      'user-id',
      'Glycerin, Aqua',
      false,
    ),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'PRODUCT_INGREDIENT_EVIDENCE_REQUIRED',
  );
  assert.deepEqual(insertedRows, []);
});
