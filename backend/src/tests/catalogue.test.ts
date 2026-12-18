import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { createApp } from '../app.js';
import {
  isCatalogueIngredientEditor,
  requireCatalogueIngredientEditor,
} from '../middleware/catalogueContributorMiddleware.js';
import { createCatalogueEnrichmentRateLimiter } from '../middleware/catalogueEnrichmentRateLimitMiddleware.js';
import {
  createAuthMiddleware,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';
import { createIngredientIdentityRouter } from '../routes/ingredientIdentity.js';
import {
  mapBarcodeMatches,
  validateManualBarcodeInput,
  validateManualIngredientInput,
  validateManualProductInput,
  validateManualVersionInput,
} from '../services/catalogueService.js';

test('manual product validation preserves original ingredient text and assigns no verification claim', () => {
  const ingredientText = '  Aqua, Glycerin\nParfum  ';
  const input = validateManualProductInput({
    canonical_name: 'Daily Moisturiser',
    category: 'Skincare',
    original_ingredient_text: ingredientText,
  });

  assert.equal(input.original_ingredient_text, ingredientText);
  assert.equal(input.barcode, null);
});

test('manual product validation rejects invalid categories, URLs and incomplete barcode mappings', () => {
  assert.throws(
    () => validateManualProductInput({ canonical_name: 'Product', category: 'Other' }),
    /valid product category/,
  );
  assert.throws(
    () =>
      validateManualProductInput({
        canonical_name: 'Product',
        category: 'Skincare',
        barcode_type: 'EAN_13',
      }),
    /requires a barcode/,
  );
  assert.throws(
    () =>
      validateManualProductInput({
        canonical_name: 'Product',
        category: 'Skincare',
        source_url: 'javascript:alert(1)',
      }),
    /HTTP or HTTPS/,
  );
  assert.throws(
    () =>
      validateManualBarcodeInput({
        barcode: '12345',
        barcode_type: 'EAN_13',
      }),
    /13 digits/,
  );
  assert.throws(
    () =>
      validateManualVersionInput({
        barcode_type: 'UPC_A',
      }),
    /requires a barcode/,
  );
});

test('ingredient mappings keep label text exact and require an explicit confirmed name and position', () => {
  const rawText = '  Aqua (and) Glycerin  ';
  const ingredient = validateManualIngredientInput({
    inci_name: 'Aqua',
    raw_ingredient_text: rawText,
    position: 1,
    alias_name: 'Water',
    alias_type: 'common_name',
  });

  assert.equal(ingredient.raw_ingredient_text, rawText);
  assert.equal(ingredient.inci_name, 'Aqua');
  assert.throws(
    () =>
      validateManualIngredientInput({
        inci_name: 'Aqua',
        raw_ingredient_text: 'Aqua',
        position: 0,
      }),
    /positive whole number/,
  );
});

test('ingredient catalogue editing requires an explicit user allowlist', () => {
  assert.equal(isCatalogueIngredientEditor('user-1', undefined), false);
  assert.equal(isCatalogueIngredientEditor('user-1', ' '), false);
  assert.equal(isCatalogueIngredientEditor('user-1', 'user-2, user-1'), true);
  assert.equal(isCatalogueIngredientEditor('user-1', 'user-10'), false);
});

test('ingredient write middleware denies unlisted users and allows configured contributors', async () => {
  const previousAllowlist = process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
  const app = express();
  app.post(
    '/ingredients',
    (req, _res, next) => {
      (req as AuthenticatedRequest).auth = {
        user: { id: 'user-1', email: null },
        accessToken: 'verified-test-token',
        supabase: {} as never,
      };
      next();
    },
    requireCatalogueIngredientEditor,
    (_req, res) => res.sendStatus(204),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = 'user-2';
    const denied = await fetch(`http://127.0.0.1:${address.port}/ingredients`, {
      method: 'POST',
    });
    assert.equal(denied.status, 403);

    process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = 'user-1';
    const allowed = await fetch(`http://127.0.0.1:${address.port}/ingredients`, {
      method: 'POST',
    });
    assert.equal(allowed.status, 204);
  } finally {
    if (previousAllowlist === undefined) {
      delete process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
    } else {
      process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = previousAllowlist;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('unauthorized enrichment attempts are denied before the rate-limited privileged handler', async () => {
  const previousAllowlist = process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
  process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = 'contributor-id';
  let userId = 'unlisted-user';
  let handlerCalls = 0;
  const app = express();
  app.post(
    '/catalogue/versions/:versionId/enrich-ingredients',
    (req, _res, next) => {
      (req as AuthenticatedRequest).auth = {
        user: { id: userId, email: null },
        accessToken: 'verified-test-token',
        supabase: {} as never,
      };
      next();
    },
    requireCatalogueIngredientEditor,
    createCatalogueEnrichmentRateLimiter({
      maxRequests: 1,
      windowMs: 60_000,
      now: () => 1_000,
    }),
    (_req, res) => {
      handlerCalls += 1;
      res.sendStatus(204);
    },
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/catalogue/versions/version-id/enrich-ingredients`;
    const denied = await fetch(url, { method: 'POST' });
    assert.equal(denied.status, 403);
    assert.equal(handlerCalls, 0);

    userId = 'contributor-id';
    const allowed = await fetch(url, { method: 'POST' });
    assert.equal(allowed.status, 204);
    const limited = await fetch(url, { method: 'POST' });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('Retry-After'), '60');
    assert.equal(handlerCalls, 1);
  } finally {
    if (previousAllowlist === undefined) {
      delete process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
    } else {
      process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = previousAllowlist;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('barcode lookup preserves every product and version mapping', () => {
  const mappings = [
    {
      id: 'mapping-1',
      barcode: '12345678',
      barcode_type: 'EAN_8',
      product_id: 'product-1',
      product_version_id: 'version-1',
      is_primary: false,
    },
    {
      id: 'mapping-2',
      barcode: '12345678',
      barcode_type: 'EAN_8',
      product_id: 'product-1',
      product_version_id: 'version-2',
      is_primary: false,
    },
  ];
  const matches = mapBarcodeMatches(
    mappings,
    [{ id: 'product-1', canonical_name: 'Product' }],
    [{ id: 'version-1' }, { id: 'version-2' }],
  );

  assert.equal(matches.length, 2);
  assert.deepEqual(
    matches.map((match) => match.version?.id),
    ['version-1', 'version-2'],
  );
});

test('catalogue reads and writes require an authenticated user token', async () => {
  const server = createApp().listen(0);

  try {
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const readResponse = await fetch(`${baseUrl}/api/catalogue/products?q=cream`);
    const writeResponse = await fetch(`${baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canonical_name: 'Product', category: 'Skincare' }),
    });

    test('ingredient identity RPCs require a contributor and use the verified JWT identity', async () => {
      const previousAllowlist = process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
      process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = 'verified-contributor';
      const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
      const router = createIngredientIdentityRouter({
        authenticate: createAuthMiddleware(async (accessToken) => {
          if (accessToken !== 'valid-test-token' && accessToken !== 'ordinary-test-token') {
            return null;
          }
          const id =
            accessToken === 'valid-test-token' ? 'verified-contributor' : 'ordinary-user';
          return {
            user: { id, email: null },
            accessToken,
            supabase: {} as never,
          };
        }),
        createAdminClient: () => ({
          rpc: async (name: string, args: Record<string, unknown>) => {
            calls.push({ name, args });
            return { data: { status: 'approved' }, error: null };
          },
        }),
      });
      const app = express();
      app.use(express.json(), router);
      const server = app.listen(0);

      try {
        const address = server.address() as AddressInfo;
        const url = `http://127.0.0.1:${address.port}/catalogue/ingredient-identities/123e4567-e89b-42d3-a456-426614174000/approve`;
        const unauthenticated = await fetch(url, { method: 'POST' });
        assert.equal(unauthenticated.status, 401);

        const ordinary = await fetch(url, {
          method: 'POST',
          headers: { Authorization: 'Bearer ordinary-test-token' },
        });
        assert.equal(ordinary.status, 403);
        assert.equal(calls.length, 0);

        const contributor = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid-test-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reviewer_id: 'spoofed-user-id' }),
        });
        assert.equal(contributor.status, 200);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].name, 'approve_ingredient_identity_candidate');
        assert.equal(calls[0].args.p_reviewer_id, 'verified-contributor');
        assert.notEqual(calls[0].args.p_reviewer_id, 'spoofed-user-id');
      } finally {
        if (previousAllowlist === undefined) {
          delete process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
        } else {
          process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = previousAllowlist;
        }
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    });

    assert.equal(readResponse.status, 401);
    assert.equal(writeResponse.status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
