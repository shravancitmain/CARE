import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import express, { type RequestHandler } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAuthorizedManufacturerConnector } from '../integrations/productDiscovery.js';
import { createIntegrationsRouter } from '../routes/integrations.js';
import { searchExternalProductSources } from '../services/externalProductDiscoveryService.js';
import { detectProductSourceConflicts } from '../services/productSourceConflictService.js';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js';
import type {
  ExternalSourceMetadata,
  ProductMatchCandidate,
} from '../types/externalProduct.js';

const source: ExternalSourceMetadata = {
  code: 'manufacturer_example',
  name: 'Example Manufacturer',
  baseUrl: 'https://manufacturer.example',
};

function createCatalogueClient() {
  const product = {
    id: 'product-id',
    canonical_name: 'Daily Care Cream',
    brand: 'Example Brand',
  };
  const client = {
    from(table: string) {
      return {
        select() {
          return this;
        },
        ilike() {
          return this;
        },
        in() {
          return this;
        },
        order() {
          return this;
        },
        then(
          resolve: (value: { data: unknown[]; error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) {
          const data = table === 'products' ? [product] : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
    },
  };
  return client as unknown as SupabaseClient;
}

test('manufacturer discovery connectors require an explicit permission reference', () => {
  assert.throws(
    () => createAuthorizedManufacturerConnector(source, async () => [], '  '),
    /permission reference is required/,
  );
  const connector = createAuthorizedManufacturerConnector(
    source,
    async () => [],
    'permission-review-2026-01',
  );
  assert.equal(connector.access, 'manufacturer_authorized');
  assert.equal(connector.authorizationReference, 'permission-review-2026-01');
});

test('product discovery matching uses exact catalogue names and does not require a barcode', async () => {
  const connector = createAuthorizedManufacturerConnector(
    source,
    async () => [
      {
        source,
        externalRecordId: 'external-1',
        barcode: null,
        productName: 'Daily Care Cream',
        brand: 'Example Brand',
        ingredientText: null,
        quantity: null,
        packaging: null,
        categories: null,
        countries: null,
        sourceUrl: 'https://manufacturer.example/products/cream',
        retrievedAt: '2026-12-15T00:00:00.000Z',
        rawResponse: { product_id: 'external-1' },
      },
    ],
    'permission-review-2026-01',
  );

  const result = await searchExternalProductSources(
    createCatalogueClient(),
    'Daily Care Cream',
    [connector],
  );

  assert.equal(result.sourceErrors.length, 0);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].barcodeValid, false);
  assert.equal(result.candidates[0].matching.candidates[0].exactName, true);
  assert.equal(result.candidates[0].matching.candidates[0].brandConsistent, true);
});

test('product discovery fails closed when manufacturer permission metadata is missing', async () => {
  let searchCalls = 0;
  const result = await searchExternalProductSources(createCatalogueClient(), 'cream', [
    {
      source,
      access: 'manufacturer_authorized',
      authorizationReference: null,
      searchProducts: async () => {
        searchCalls += 1;
        return [];
      },
    },
  ]);

  assert.equal(searchCalls, 0);
  assert.equal(result.candidates.length, 0);
  assert.equal(result.sourceErrors[0].errorCode, 'MANUFACTURER_PERMISSION_NOT_VERIFIED');
});

test('source conflict detection compares matching product versions across registered sources', async () => {
  const evidence = [
    {
      product_id: 'product-id',
      product_version_id: 'version-id',
      data_source_id: 'source-id',
      original_product_name: 'Daily Care Cream',
      original_brand: 'Old Brand',
      original_ingredient_text: 'Aqua, Glycerin',
      source_url: 'https://old-source.example/product',
      retrieved_at: '2026-12-14T00:00:00.000Z',
    },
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
        order() {
          return this;
        },
        limit() {
          return this;
        },
        then(
          resolve: (value: { data: unknown[]; error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) {
          const data =
            table === 'evidence_records'
              ? evidence
              : [{ id: 'source-id', code: 'open_beauty_facts', name: 'Open Beauty Facts' }];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
    },
  } as unknown as SupabaseClient;
  const productCandidate: ProductMatchCandidate = {
    productId: 'product-id',
    productName: 'Daily Care Cream',
    brand: 'Old Brand',
    versionId: 'version-id',
    versionLabel: 'Current',
    marketRegion: null,
    netContent: null,
    exactBarcode: true,
    exactName: true,
    brandConsistent: false,
    marketRegionMatches: null,
    quantityMatches: null,
    ingredientTextMatches: false,
  };

  const conflicts = await detectProductSourceConflicts(
    client,
    source,
    [productCandidate],
    {
      productName: 'Daily Care Cream',
      brand: 'New Brand',
      ingredientText: 'Aqua, Panthenol',
    },
  );

  assert.deepEqual(
    conflicts.map((conflict) => conflict.field).sort(),
    ['brand', 'ingredient_text'],
  );
  assert.equal(conflicts[0].existingSourceName, 'Open Beauty Facts');
});

test('authenticated product-search endpoint returns source discovery results', async () => {
  let receivedQuery = '';
  const connector = createAuthorizedManufacturerConnector(
    source,
    async (query) => {
      receivedQuery = query;
      return [];
    },
    'permission-review-2026-01',
  );
  const testAuth: RequestHandler = (req, _res, next) => {
    (req as AuthenticatedRequest).auth = {
      user: { id: 'user-id', email: null },
      accessToken: 'verified-test-token',
      supabase: {} as SupabaseClient,
    };
    next();
  };
  const app = express();
  app.use('/api', createIntegrationsRouter({ productSearchConnectors: [connector] }, testAuth));
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/integrations/product-search?q=${encodeURIComponent('  Daily Care  ')}`,
    );
    assert.equal(response.status, 200);
    assert.equal(receivedQuery, 'Daily Care');
    assert.deepEqual(await response.json(), { candidates: [], sourceErrors: [] });
  } finally {
    server.close();
  }
});
