import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  createManualIngredientHandler,
  type ManualIngredientHandlerDependencies,
} from '../routes/catalogue.js';
import type { PubChemIngredientSummary } from '../types/ingredientReference.js';

const versionId = '123e4567-e89b-42d3-a456-426614174000';

function summary(
  overrides: Partial<PubChemIngredientSummary> = {},
): PubChemIngredientSummary {
  return {
    status: 'found',
    normalizedName: 'niacinamide',
    retrievedAt: '2026-12-16T00:00:00.000Z',
    cid: 936,
    title: 'Niacinamide',
    properties: [{ CID: 936, Title: 'Niacinamide' }],
    identifiers: [],
    annotations: [],
    cirAnnotations: [],
    sourceUrl: 'https://pubchem.ncbi.nlm.nih.gov/compound/936',
    ingredientId: 'canonical-niacinamide-id',
    ingredientName: 'Niacinamide',
    cacheHit: false,
    errorCode: null,
    ...overrides,
  };
}

function createRouteDependencies(
  lookupPubChemReferences: NonNullable<ManualIngredientHandlerDependencies['lookupPubChemReferences']>,
): ManualIngredientHandlerDependencies {
  const client = {
    rpc: async (name: string) => {
      assert.equal(name, 'add_manual_ingredient_record');
      return { data: 'saved-product-ingredient-id', error: null };
    },
    from(table: string) {
      const result =
        table === 'product_ingredients'
          ? { ingredient_id: 'canonical-niacinamide-id' }
          : { id: 'canonical-niacinamide-id', inci_name: 'Niacinamide' };
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle: async () => ({ data: result, error: null }),
      };
    },
  } as unknown as SupabaseClient;

  return {
    createAdminClient: () => client,
    lookupPubChemReferences,
  };
}

async function postManualIngredient(
  lookupPubChemReferences: NonNullable<ManualIngredientHandlerDependencies['lookupPubChemReferences']>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = express();
  app.use(express.json());
  app.post(
    '/catalogue/versions/:versionId/ingredients',
    (req, _res, next) => {
      (req as AuthenticatedRequest).auth = {
        user: { id: 'verified-contributor-id', email: null },
        accessToken: 'verified-test-token',
        supabase: {} as SupabaseClient,
      };
      next();
    },
    createManualIngredientHandler(createRouteDependencies(lookupPubChemReferences)),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/catalogue/versions/${versionId}/ingredients`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inci_name: 'Niacinamide',
          raw_ingredient_text: 'Niacinamide',
          position: 1,
        }),
      },
    );
    return {
      status: response.status,
      body: await response.json() as Record<string, unknown>,
    };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test('manual ingredient save triggers PubChem enrichment for its saved canonical ingredient', async () => {
  let lookupCalls = 0;
  const response = await postManualIngredient(async (_client, createdBy, ingredients) => {
    lookupCalls += 1;
    assert.equal(createdBy, 'verified-contributor-id');
    assert.deepEqual(ingredients, [{
      ingredientId: 'canonical-niacinamide-id',
      ingredientName: 'Niacinamide',
    }]);
    return [summary()];
  });
  const body = response.body as {
    productIngredientId: string;
    matchStatus: string;
    ingredientEnrichment: { status: string; cid: number | null };
  };

  assert.equal(response.status, 201);
  assert.equal(body.productIngredientId, 'saved-product-ingredient-id');
  assert.equal(body.matchStatus, 'manual_matched');
  assert.equal(body.ingredientEnrichment.status, 'found');
  assert.equal(body.ingredientEnrichment.cid, 936);
  assert.equal(lookupCalls, 1);
});

test('PubChem failure is reported separately without undoing a successful ingredient save', async () => {
  const response = await postManualIngredient(async () => {
    throw new Error('test timeout');
  });
  const body = response.body as {
    productIngredientId: string;
    ingredientEnrichment: { status: string; errorCode: string | null };
  };

  assert.equal(response.status, 201);
  assert.equal(body.productIngredientId, 'saved-product-ingredient-id');
  assert.equal(body.ingredientEnrichment.status, 'failed');
  assert.equal(body.ingredientEnrichment.errorCode, 'PUBCHEM_ENRICHMENT_FAILED');
});
