import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express, { type RequestHandler } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dispatchLookupToN8n, N8nDispatchError } from '../integrations/n8nClient.js';
import {
  ExternalSourceError,
  fetchOpenBeautyFactsProduct,
  normalizeOpenBeautyFactsResponse,
  searchOpenBeautyFactsProducts,
} from '../integrations/openBeautyFacts.js';
import { isValidBarcode } from '../services/barcodeValidation.js';
import { createIntegrationsRouter, processExternalResponse } from '../routes/integrations.js';
import {
  buildExternalLookupResult,
  findExactBarcodeVersionMatch,
  persistExternalLookupResult,
} from '../services/externalProductService.js';
import {
  normalizeIngredientTokens,
  splitIngredientText,
} from '../services/ingredientNormalization.js';
import { matchExternalProduct } from '../services/productMatching.js';
import { validateExternalProduct } from '../services/externalValidation.js';
import {
  createAuthMiddleware,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';

const KNOWN_BARCODE = '3337875923880';

function validRawResponse(barcode = KNOWN_BARCODE) {
  return {
    status: 'success',
    code: barcode,
    result: { id: 'product_found' },
    errors: [],
    warnings: [],
    product: {
      code: barcode,
      product_name: 'Daily Care Cream',
      brands: 'Example Brand',
      quantity: '100 ml',
      packaging: 'Tube',
      categories_tags: ['en:face-creams', 'en:moisturizers'],
      countries_tags: ['en:france'],
      ingredients_text: 'Aqua, Glycerin (and) botanical extract, Unknown Name',
    },
  };
}

class FakeQuery implements PromiseLike<{ data: unknown[]; error: null }> {
  private readonly filters: Array<(row: Record<string, unknown>) => boolean> = [];

  constructor(
    private readonly rows: Record<string, unknown>[],
  ) {}

  select(): this {
    return this;
  }

  update(): this {
    return this;
  }

  eq(column: string, value: unknown): this {
    this.filters.push((row) => row[column] === value);
    return this;
  }

  in(column: string, values: unknown[]): this {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }

  ilike(column: string, value: string): this {
    const expected = value.replace(/\\/g, '').toLocaleLowerCase();
    this.filters.push((row) => String(row[column] ?? '').toLocaleLowerCase() === expected);
    return this;
  }

  order(): this {
    return this;
  }

  async maybeSingle(): Promise<{ data: unknown | null; error: null }> {
    return { data: this.filtered()[0] ?? null, error: null };
  }

  then<TResult1 = { data: unknown[]; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve({ data: this.filtered(), error: null }).then(onfulfilled, onrejected);
  }

  private filtered(): Record<string, unknown>[] {
    return this.rows.filter((row) => this.filters.every((filter) => filter(row)));
  }
}

function fakeReadClient(
  tables: Record<string, Record<string, unknown>[]>,
): SupabaseClient {
  return {
    from: (table: string) => new FakeQuery(tables[table] ?? []),
  } as unknown as SupabaseClient;
}

function createProcessingAdminClient(options: {
  versions: Array<{ id: string; original_ingredient_text: string | null }>;
  barcodeVersionIds: string[];
  failEvidence?: boolean;
  ingredients?: Array<{ id: string; inci_name: string; normalized_name: string }>;
}) {
  const events: string[] = [];
  const tables: Record<string, Array<Record<string, unknown>>> = {
    product_barcodes: options.barcodeVersionIds.map((versionId) => ({
      product_id: 'product-id',
      product_version_id: versionId,
      barcode: KNOWN_BARCODE,
    })),
    products: [{
      id: 'product-id',
      canonical_name: 'Daily Care Cream',
      brand: 'Example Brand',
    }],
    product_versions: options.versions.map((version) => ({
      ...version,
      product_id: 'product-id',
      version_label: version.id,
      market_region: 'EU',
      net_content: '100 ml',
    })),
    evidence_records: [],
    data_sources: [],
    ingredients: options.ingredients ?? [],
    ingredient_aliases: [],
    product_ingredients: [],
    external_data_jobs: [],
  };

  class RecordingQuery implements PromiseLike<{ data: unknown[]; error: null }> {
    private readonly filters: Array<(row: Record<string, unknown>) => boolean> = [];

    constructor(private readonly table: string) {}

    select(): this {
      return this;
    }

    update(): this {
      return this;
    }

    eq(column: string, value: unknown): this {
      if (this.table === 'data_sources' && column === 'code' && value === 'pubchem') {
        events.push('pubchem-source-read');
      }
      this.filters.push((row) => row[column] === value);
      return this;
    }

    in(column: string, values: unknown[]): this {
      this.filters.push((row) => values.includes(row[column]));
      return this;
    }

    ilike(column: string, value: string): this {
      const expected = value.replace(/\\/g, '').toLocaleLowerCase();
      this.filters.push((row) => String(row[column] ?? '').toLocaleLowerCase() === expected);
      return this;
    }

    order(): this {
      return this;
    }

    limit(): this {
      return this;
    }

    maybeSingle(): Promise<{ data: unknown | null; error: null }> {
      return Promise.resolve({ data: this.filtered()[0] ?? null, error: null });
    }

    insert(rows: Array<Record<string, unknown>>): Promise<{ error: null }> {
      if (this.table === 'product_ingredients') events.push('ingredient-insert');
      tables[this.table].push(...rows);
      return Promise.resolve({ error: null });
    }

    then<TResult1 = { data: unknown[]; error: null }, TResult2 = never>(
      onfulfilled?: ((value: { data: unknown[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      if (this.table === 'external_data_jobs') events.push('result-update');
      return Promise.resolve({ data: this.filtered(), error: null }).then(onfulfilled, onrejected);
    }

    private filtered(): Record<string, unknown>[] {
      return (tables[this.table] ?? []).filter((row) =>
        this.filters.every((filter) => filter(row)),
      );
    }
  }

  const client = {
    from: (table: string) => new RecordingQuery(table),
    rpc: async (_name: string, args: Record<string, unknown>) => {
      events.push('evidence-persist');
      if (options.failEvidence) {
        return { data: null, error: { code: 'DATABASE_WRITE_FAILED' } };
      }
      const evidence = args.p_evidence as Record<string, unknown>;
      tables.evidence_records.push({
        id: 'evidence-id',
        ...evidence,
      });
      return {
        data: [{ evidence_id: 'evidence-id', job_status: 'needs_review', was_duplicate: false }],
        error: null,
      };
    },
  } as unknown as SupabaseClient;

  return { client, events, tables };
}

async function withCatalogueContributorAllowlist<T>(
  userIds: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
  process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = userIds;
  try {
    return await operation();
  } finally {
    if (previous === undefined) delete process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
    else process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = previous;
  }
}

function asCatalogueContributor(operation: () => Promise<void>): () => Promise<void> {
  return () => withCatalogueContributorAllowlist('user-id', operation);
}

test('Open Beauty Facts v3.6 normalization preserves raw response and field presence states', () => {
  const raw = validRawResponse();
  const product = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, raw);

  assert.equal(product.source.code, 'open_beauty_facts');
  assert.equal(product.productName.value, 'Daily Care Cream');
  assert.equal(product.brand.value, 'Example Brand');
  assert.equal(product.quantity.value, '100 ml');
  assert.equal(product.returnedBarcode.value, KNOWN_BARCODE);
  assert.equal(product.categories.value?.[0], 'en:face-creams');
  assert.equal(product.countries.value?.[0], 'en:france');
  assert.equal(product.rawResponse, raw);
  assert.equal(product.productName.verification, 'unverified');

  const sparse = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, {
    status: 'success',
    product: { code: KNOWN_BARCODE, product_name: '', ingredients_text: 7 },
  });

  test('Open Beauty Facts search uses the documented search endpoint and preserves source candidates', async () => {
    let requestUrl = '';
    let requestHeaders = new Headers();
    const rawProduct = {
      code: KNOWN_BARCODE,
      product_name: 'Daily Care Cream',
      brands: 'Example Brand',
      quantity: '100 ml',
      categories_tags: ['en:face-creams'],
      countries_tags: ['en:france'],
    };
    const candidates = await searchOpenBeautyFactsProducts('  Daily Care  ', {
      contactEmail: 'care@example.org',
      minimumRequestIntervalMs: 0,
      fetchImpl: async (input, init) => {
        requestUrl = String(input);
        requestHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify({ count: 1, products: [rawProduct] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const url = new URL(requestUrl);
    assert.equal(url.pathname, '/cgi/search.pl');
    assert.equal(url.searchParams.get('search_terms'), 'Daily Care');
    assert.equal(url.searchParams.get('action'), 'process');
    assert.equal(url.searchParams.get('json'), '1');
    assert.equal(url.searchParams.get('page_size'), '20');
    assert.ok(url.searchParams.get('fields')?.includes('ingredients_text'));
    assert.equal(requestHeaders.get('User-Agent'), 'CARE/0.1.0 (care@example.org)');
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].barcode, KNOWN_BARCODE);
    assert.equal(candidates[0].productName, 'Daily Care Cream');
    assert.equal(candidates[0].ingredientText, null);
    assert.equal(candidates[0].sourceUrl, `https://world.openbeautyfacts.org/product/${KNOWN_BARCODE}`);
    assert.deepEqual(candidates[0].rawResponse, rawProduct);
  });

  test('Open Beauty Facts search bounds input and explicitly handles malformed and transient responses', async () => {
    let requestCount = 0;
    await assert.rejects(
      searchOpenBeautyFactsProducts('a', {
        contactEmail: 'care@example.org',
        minimumRequestIntervalMs: 0,
        fetchImpl: async () => {
          requestCount += 1;
          return new Response('{}');
        },
      }),
      (error: unknown) =>
        error instanceof ExternalSourceError && error.code === 'SOURCE_REJECTED',
    );
    assert.equal(requestCount, 0);

    await assert.rejects(
      searchOpenBeautyFactsProducts('cream', {
        contactEmail: 'care@example.org',
        minimumRequestIntervalMs: 0,
        fetchImpl: async () => new Response('{bad json'),
      }),
      (error: unknown) =>
        error instanceof ExternalSourceError && error.code === 'MALFORMED_RESPONSE',
    );

    let attempts = 0;
    const retried = await searchOpenBeautyFactsProducts('cream', {
      contactEmail: 'care@example.org',
      minimumRequestIntervalMs: 0,
      fetchImpl: async () => {
        attempts += 1;
        if (attempts === 1) return new Response('unavailable', { status: 503 });
        return new Response(JSON.stringify({ products: [] }), { status: 200 });
      },
    });
    assert.deepEqual(retried, []);
    assert.equal(attempts, 2);
  });
  assert.equal(sparse.productName.state, 'empty');
  assert.equal(sparse.ingredientText.state, 'malformed');
  assert.equal(sparse.categories.state, 'absent');

  const missing = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, {
    status: 'success',
    product: { code: KNOWN_BARCODE },
  });
  assert.equal(missing.productName.state, 'absent');
  assert.equal(missing.ingredientText.state, 'absent');

  const rawIngredientText = '  Aqua, Glycerin  ';
  const preserved = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, {
    status: 'success',
    product: { code: KNOWN_BARCODE, ingredients_text: rawIngredientText },
  });
  assert.equal(preserved.ingredientText.value, rawIngredientText);
});

test('barcode validation rejects invalid checksums before making an external request', async () => {
  assert.equal(isValidBarcode(KNOWN_BARCODE), true);
  assert.equal(isValidBarcode('04252614'), true);
  assert.equal(isValidBarcode('3337875923881'), false);

  await assert.rejects(
    fetchOpenBeautyFactsProduct('3337875923881', {
      fetchImpl: async () => {
        assert.fail('invalid barcodes must not trigger a network request');
      },
    }),
    (error: unknown) => error instanceof ExternalSourceError && error.code === 'INVALID_BARCODE',
  );
});

test('Open Beauty Facts v3.6 connector sends identifying headers and requests only CARE fields', async () => {
  let observedUrl = '';
  let observedUserAgent = '';
  const foundResult = await fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
    contactEmail: 'care-team@example.invalid',
    minimumRequestIntervalMs: 0,
    fetchImpl: async (input, init) => {
      observedUrl = String(input);
      observedUserAgent = new Headers(init?.headers).get('User-Agent') ?? '';
      return new Response(JSON.stringify(validRawResponse()), { status: 200 });
    },
  });

  const requestUrl = new URL(observedUrl);
  assert.match(requestUrl.pathname, /\/api\/v3\.6\/product\/\d+\.json$/);
  assert.equal(
    requestUrl.searchParams.get('fields'),
    'code,product_name,brands,ingredients_text,quantity,packaging,categories_tags,countries_tags',
  );
  assert.match(observedUserAgent, /^CARE\/0\.1\.0 \(care-team@example\.invalid\)$/);
  assert.equal(foundResult.productFound, true);
  assert.equal(foundResult.productName.value, 'Daily Care Cream');
  assert.equal(foundResult.returnedBarcode.value, KNOWN_BARCODE);
});

test('Open Beauty Facts requires a configured contact email and handles not-found responses', async () => {
  await assert.rejects(
    fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
      contactEmail: '',
      minimumRequestIntervalMs: 0,
      fetchImpl: async () => {
        assert.fail('missing contact email must not trigger a network request');
      },
    }),
    (error: unknown) =>
      error instanceof ExternalSourceError && error.code === 'SOURCE_CONFIGURATION',
  );

  const notFound = await fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
    contactEmail: 'care-team@example.invalid',
    minimumRequestIntervalMs: 0,
    fetchImpl: async () => new Response('not found', { status: 404 }),
  });
  assert.equal(notFound.productFound, false);
  assert.equal(notFound.sourceUrl, `https://world.openbeautyfacts.org/product/${KNOWN_BARCODE}`);
  assert.deepEqual(notFound.rawResponse, { httpStatus: 404, body: 'not found' });
});

test('Open Beauty Facts v3.6 handles products without ingredient text and rejects malformed payloads', async () => {
  const responseWithoutIngredients = {
    ...validRawResponse(),
    product: { code: KNOWN_BARCODE, product_name: 'Daily Care Cream' },
  };
  const product = await fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
    contactEmail: 'care-team@example.invalid',
    minimumRequestIntervalMs: 0,
    fetchImpl: async () => new Response(JSON.stringify(responseWithoutIngredients), { status: 200 }),
  });
  assert.equal(product.productFound, true);
  assert.equal(product.ingredientText.state, 'absent');
  assert.equal(product.productName.value, 'Daily Care Cream');

  await assert.rejects(
    fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
      contactEmail: 'care-team@example.invalid',
      minimumRequestIntervalMs: 0,
      fetchImpl: async () => new Response(JSON.stringify({ status: 'success' }), { status: 200 }),
    }),
    (error: unknown) =>
      error instanceof ExternalSourceError && error.code === 'MALFORMED_RESPONSE',
  );
  await assert.rejects(
    fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
      contactEmail: 'care-team@example.invalid',
      minimumRequestIntervalMs: 0,
      fetchImpl: async () => new Response('{not json', { status: 200 }),
    }),
    (error: unknown) =>
      error instanceof ExternalSourceError && error.code === 'MALFORMED_RESPONSE',
  );
});

test('Open Beauty Facts connector reports request timeouts', async () => {
  await assert.rejects(
    fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
      contactEmail: 'care-team@example.invalid',
      minimumRequestIntervalMs: 0,
      timeoutMs: 1,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    }),
    (error: unknown) => error instanceof ExternalSourceError && error.code === 'SOURCE_TIMEOUT',
  );
});

test('Open Beauty Facts connector captures retry timing from rate-limit responses', async () => {
  await assert.rejects(
    fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
      contactEmail: 'care-team@example.invalid',
      minimumRequestIntervalMs: 0,
      fetchImpl: async () => new Response('rate limited', {
        status: 429,
        headers: { 'Retry-After': '2' },
      }),
    }),
    (error: unknown) =>
      error instanceof ExternalSourceError &&
      error.code === 'SOURCE_RATE_LIMITED' &&
      error.retryAfterMs !== undefined &&
      error.retryAfterMs > 0,
  );
});

test('Open Beauty Facts rate-limits concurrent requests and bounds response sizes', async () => {
  let activeRequests = 0;
  let maximumActiveRequests = 0;
  const request = () =>
    fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
      contactEmail: 'care-team@example.invalid',
      minimumRequestIntervalMs: 0,
      fetchImpl: async () => {
        activeRequests += 1;
        maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
        await new Promise((resolve) => setTimeout(resolve, 2));
        activeRequests -= 1;
        return new Response(JSON.stringify(validRawResponse()), { status: 200 });
      },
    });

  await Promise.all([request(), request(), request()]);
  assert.equal(maximumActiveRequests, 1);

  await assert.rejects(
    fetchOpenBeautyFactsProduct(KNOWN_BARCODE, {
      contactEmail: 'care-team@example.invalid',
      minimumRequestIntervalMs: 0,
      fetchImpl: async () =>
        new Response('x'.repeat(512_001), { status: 200 }),
    }),
    (error: unknown) =>
      error instanceof ExternalSourceError && error.code === 'RESPONSE_TOO_LARGE',
  );
});

test('malformed Open Beauty Facts responses and returned barcode conflicts are explicit', () => {
  assert.throws(
    () => normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, { status: 1 }),
    (error: unknown) => error instanceof ExternalSourceError && error.code === 'MALFORMED_RESPONSE',
  );
  assert.throws(
    () => normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, { status: 'success', product: 'not-an-object' }),
    (error: unknown) => error instanceof ExternalSourceError && error.code === 'MALFORMED_RESPONSE',
  );

  const mismatched = normalizeOpenBeautyFactsResponse(
    KNOWN_BARCODE,
    validRawResponse('4006381333931'),
  );
  const validation = validateExternalProduct(KNOWN_BARCODE, mismatched);
  assert.equal(validation.barcodeMatches, false);
  assert.ok(validation.issues.some((issue) => issue.code === 'BARCODE_MISMATCH'));
});

test('missing source fields and unknown barcodes remain incomplete and unverified', async () => {
  const client = fakeReadClient({});
  const missingName = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, {
    status: 'success',
    product: { code: KNOWN_BARCODE },
  });
  const missingNameValidation = validateExternalProduct(KNOWN_BARCODE, missingName);
  assert.equal(missingNameValidation.valid, false);
  assert.ok(missingNameValidation.issues.some((issue) => issue.code === 'PRODUCT_NAME_UNAVAILABLE'));

  const notFound = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, {
    status: 'failure',
    result: { id: 'product_not_found' },
  });
  const result = await buildExternalLookupResult(
    client,
    notFound,
    'direct_open_beauty_facts',
    'n8n_not_configured',
  );
  assert.equal(result.product.productFound, false);
  assert.equal(result.evidenceStatus, 'Incomplete');
});

test('external lookup persists v3.6 ingredient text, source provenance and unverified status', async () => {
  const raw = validRawResponse();
  const product = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, raw);
  const result = await buildExternalLookupResult(
    fakeReadClient({}),
    product,
    'direct_open_beauty_facts',
    'n8n_not_configured',
  );
  let persistedEvidence: Record<string, unknown> | null = null;
  const adminClient = {
    rpc: async (_name: string, args: Record<string, unknown>) => {
      persistedEvidence = args.p_evidence as Record<string, unknown>;
      return {
        data: [{ evidence_id: 'evidence-id', job_status: 'needs_review', was_duplicate: false }],
        error: null,
      };
    },
  } as unknown as SupabaseClient;

  await persistExternalLookupResult(
    adminClient,
    {
      id: 'job-id',
      request_id: 'request-id',
      barcode: KNOWN_BARCODE,
      source: 'open_beauty_facts',
    },
    result,
  );

  assert.equal(persistedEvidence?.original_ingredient_text, raw.product.ingredients_text);
  assert.deepEqual(persistedEvidence?.raw_payload, raw);
  assert.equal(
    persistedEvidence?.source_url,
    `https://world.openbeautyfacts.org/product/${KNOWN_BARCODE}`,
  );
  assert.equal(persistedEvidence?.evidence_status, 'Source-reported');
  assert.equal(persistedEvidence?.retrieved_at, result.product.retrievedAt);
  assert.equal(result.ingredients.every((ingredient) => ingredient.verification === 'unverified'), true);
});

test('authorized contributor enrichment requires a verified formulation match and saved evidence', async () => {
  await withCatalogueContributorAllowlist('user-id', async () => {
    const ingredientText = validRawResponse().product.ingredients_text;
    const { client, events, tables } = createProcessingAdminClient({
      versions: [{ id: 'version-id', original_ingredient_text: ingredientText }],
      barcodeVersionIds: ['version-id'],
    });

    const processed = await processExternalResponse(
      client,
      {
        id: 'job-id',
        request_id: 'request-id',
        user_id: 'user-id',
        barcode: KNOWN_BARCODE,
        source: 'open_beauty_facts',
        status: 'processing',
        attempt_count: 1,
        result_payload: null,
        retrieval_path: 'direct_open_beauty_facts',
      },
      validRawResponse(),
      '2026-12-15T00:00:00.000Z',
      'direct_open_beauty_facts',
      null,
    );

    assert.equal(findExactBarcodeVersionMatch(processed.result)?.versionId, 'version-id');
    assert.equal(processed.result.ingredientEnrichmentError, null);
    assert.equal(tables.product_ingredients.length, 3);
    assert.deepEqual(
      events.slice(0, 3),
      ['evidence-persist', 'ingredient-insert', 'result-update'],
    );
    assert.equal(tables.evidence_records[0].original_ingredient_text, ingredientText);
    assert.deepEqual(tables.evidence_records[0].raw_payload, validRawResponse());
  });
});

test(
  'external formulation mismatches are preserved for review without inserting ingredient rows',
  asCatalogueContributor(async () => {
    const { client, events, tables } = createProcessingAdminClient({
      versions: [{ id: 'version-id', original_ingredient_text: 'Aqua, Glycerin' }],
      barcodeVersionIds: ['version-id'],
    });

    const processed = await processExternalResponse(
      client,
      {
        id: 'job-id',
        request_id: 'request-id',
        user_id: 'user-id',
        barcode: KNOWN_BARCODE,
        source: 'open_beauty_facts',
        status: 'processing',
        attempt_count: 1,
        result_payload: null,
        retrieval_path: 'direct_open_beauty_facts',
      },
      validRawResponse(),
      '2026-12-15T00:00:00.000Z',
      'direct_open_beauty_facts',
      null,
    );

    assert.equal(processed.result.ingredientEnrichmentError, 'FORMULATION_MISMATCH_REQUIRES_REVIEW');
    assert.equal(processed.result.evidenceStatus, 'Needs review');
    assert.equal(tables.product_ingredients.length, 0);
    assert.equal(tables.evidence_records.length, 1);
    assert.equal(tables.evidence_records[0].product_version_id, 'version-id');
    assert.deepEqual(events, ['evidence-persist', 'result-update']);
  }),
);

test(
  'external enrichment is blocked when the stored formulation is absent',
  asCatalogueContributor(async () => {
    const { client, tables } = createProcessingAdminClient({
      versions: [{ id: 'version-id', original_ingredient_text: null }],
      barcodeVersionIds: ['version-id'],
    });

    const processed = await processExternalResponse(
      client,
      {
        id: 'job-id',
        request_id: 'request-id',
        user_id: 'user-id',
        barcode: KNOWN_BARCODE,
        source: 'open_beauty_facts',
        status: 'processing',
        attempt_count: 1,
        result_payload: null,
        retrieval_path: 'direct_open_beauty_facts',
      },
      validRawResponse(),
      '2026-12-15T00:00:00.000Z',
      'direct_open_beauty_facts',
      null,
    );

    assert.equal(processed.result.ingredientEnrichmentError, 'FORMULATION_MATCH_NOT_VERIFIED_REQUIRES_REVIEW');
    assert.equal(processed.result.evidenceStatus, 'Needs review');
    assert.equal(tables.product_ingredients.length, 0);
    assert.equal(tables.evidence_records.length, 1);
  }),
);

test(
  'ambiguous exact version mappings preserve evidence but do not enrich a formulation',
  asCatalogueContributor(async () => {
    const ingredientText = validRawResponse().product.ingredients_text;
    const { client, tables } = createProcessingAdminClient({
      versions: [
        { id: 'version-a', original_ingredient_text: ingredientText },
        { id: 'version-b', original_ingredient_text: ingredientText },
      ],
      barcodeVersionIds: ['version-a', 'version-b'],
    });

    const processed = await processExternalResponse(
      client,
      {
        id: 'job-id',
        request_id: 'request-id',
        user_id: 'user-id',
        barcode: KNOWN_BARCODE,
        source: 'open_beauty_facts',
        status: 'processing',
        attempt_count: 1,
        result_payload: null,
        retrieval_path: 'direct_open_beauty_facts',
      },
      validRawResponse(),
      '2026-12-15T00:00:00.000Z',
      'direct_open_beauty_facts',
      null,
    );

    assert.equal(processed.result.matching.ambiguous, true);
    assert.equal(processed.result.ingredientEnrichmentError, 'EXACT_VERSION_MATCH_REQUIRED');
    assert.equal(tables.product_ingredients.length, 0);
    assert.equal(tables.evidence_records.length, 1);
    assert.equal(tables.evidence_records[0].product_version_id, null);
  }),
);

test('failed external evidence persistence prevents ingredient enrichment', async () => {
  await withCatalogueContributorAllowlist('user-id', async () => {
    const ingredientText = validRawResponse().product.ingredients_text;
    const { client, events, tables } = createProcessingAdminClient({
      versions: [{ id: 'version-id', original_ingredient_text: ingredientText }],
      barcodeVersionIds: ['version-id'],
      failEvidence: true,
    });

    await assert.rejects(
      processExternalResponse(
        client,
        {
          id: 'job-id',
          request_id: 'request-id',
          user_id: 'user-id',
          barcode: KNOWN_BARCODE,
          source: 'open_beauty_facts',
          status: 'processing',
          attempt_count: 1,
          result_payload: null,
          retrieval_path: 'direct_open_beauty_facts',
        },
        validRawResponse(),
        '2026-12-15T00:00:00.000Z',
        'direct_open_beauty_facts',
        null,
      ),
    );

    assert.deepEqual(events, ['evidence-persist']);
    assert.equal(tables.product_ingredients.length, 0);
  });
});

test('product matching returns every exact barcode mapping and detects conflicts and reformulations', async () => {
  const client = fakeReadClient({
    product_barcodes: [
      { product_id: 'p1', product_version_id: 'v1', barcode: KNOWN_BARCODE },
      { product_id: 'p1', product_version_id: 'v2', barcode: KNOWN_BARCODE },
      { product_id: 'p2', product_version_id: 'v3', barcode: KNOWN_BARCODE },
    ],
    products: [
      { id: 'p1', canonical_name: 'Daily Care Cream', brand: 'Example Brand' },
      { id: 'p2', canonical_name: 'Daily Care Cream', brand: 'Example Brand' },
    ],
    product_versions: [
      { id: 'v1', product_id: 'p1', version_label: 'Original', market_region: 'EU', net_content: '100 ml' },
      { id: 'v2', product_id: 'p1', version_label: 'Reformulated', market_region: 'EU', net_content: '100 ml' },
      { id: 'v4', product_id: 'p1', version_label: 'Unmapped variant', market_region: 'CA', net_content: '200 ml' },
      { id: 'v3', product_id: 'p2', version_label: 'Original', market_region: 'US', net_content: '100 ml' },
    ],
  });
  const external = normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, validRawResponse());
  const result = await matchExternalProduct(client, external, true);

  assert.equal(result.candidates.length, 4);
  assert.equal(
    result.candidates.find((candidate) => candidate.versionId === 'v4')?.exactBarcode,
    false,
  );
  assert.equal(result.ambiguous, true);
  assert.equal(result.duplicateProducts, true);
  assert.equal(result.possibleReformulations, true);
  assert.equal(result.conflictingBarcodeMappings, true);
});

test('ingredient matching is ordered, conservative, exact, and keeps unknown names unresolved', () => {
  assert.deepEqual(
    splitIngredientText('Aqua, Glycerin (and, water),\nParfum'),
    ['Aqua', 'Glycerin (and, water)', 'Parfum'],
  );

  const result = normalizeIngredientTokens(
    ['Aqua', 'Water', 'Unknown'],
    {
      ingredients: [{ id: 'i1', inci_name: 'Aqua', normalized_name: 'aqua' }],
      aliases: [{ ingredient_id: 'i1', alias_name: 'Water', normalized_alias: 'water' }],
    },
  );
  assert.deepEqual(
    result.map((item) => [item.position, item.matchStatus, item.canonicalIngredientId]),
    [
      [1, 'exact_inci', 'i1'],
      [2, 'alias_matched', 'i1'],
      [3, 'unmatched', null],
    ],
  );
  assert.equal(result[1].verification, 'unverified');
});

test('n8n retries transient failures and never returns its authentication secret', async () => {
  let calls = 0;
  const secret = 'do-not-return-this-secret';
  await assert.rejects(
    dispatchLookupToN8n(
      {
        requestId: '4cdb73ea-287e-4e49-8ba3-8219eb488d38',
        source: 'open_beauty_facts',
        barcode: KNOWN_BARCODE,
        timestamp: new Date().toISOString(),
      },
      {
        webhookUrl: 'https://n8n.example.test/webhook',
        webhookSecret: secret,
        maxAttempts: 3,
        fetchImpl: async (_input, init) => {
          calls += 1;
          assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${secret}`);
          return new Response('unavailable', { status: 503 });
        },
        sleep: async () => {},
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof N8nDispatchError);
      assert.equal(error.code, 'N8N_UNAVAILABLE');
      assert.equal(error.attempts, 3);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
  assert.equal(calls, 3);
});

test('n8n callbacks require the callback secret, validate payloads, and are idempotent', async () => {
  const previousSecret = process.env.N8N_CALLBACK_SECRET;
  process.env.N8N_CALLBACK_SECRET = 'callback-secret-test';
  const completedRequests = new Set<string>();
  let evidenceWrites = 0;
  const adminClient = {
    from: (table: string) =>
      new FakeQuery(
        table === 'external_data_jobs'
          ? [
              {
                id: 'e1521164-991b-4ce8-84c6-5576e44cba81',
                request_id: '4cdb73ea-287e-4e49-8ba3-8219eb488d38',
                user_id: 'test-user',
                barcode: KNOWN_BARCODE,
                source: 'open_beauty_facts',
                status: 'processing',
                attempt_count: 1,
                result_payload: null,
                retrieval_path: 'n8n',
              },
            ]
          : [],
      ),
    rpc: async (_name: string, args: Record<string, unknown>) => {
      const requestId = args.p_request_id as string;
      const duplicate = completedRequests.has(requestId);
      if (!duplicate) {
        completedRequests.add(requestId);
        evidenceWrites += 1;
      }
      return {
        data: {
          evidence_id: 'a5f8ee21-f073-4ce8-aa76-05c2034f0aef',
          job_status: 'needs_review',
          was_duplicate: duplicate,
        },
        error: null,
      };
    },
  } as unknown as SupabaseClient;
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter({
      createAdminClient: () => adminClient,
    }),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/api/integrations/n8n/callback`;
    const unauthorized = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthorized.status, 401);

    const invalid = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CARE-Callback-Secret': 'callback-secret-test',
      },
      body: JSON.stringify({ requestId: 'not-a-uuid' }),
    });
    assert.equal(invalid.status, 400);

    const callback = {
      requestId: '4cdb73ea-287e-4e49-8ba3-8219eb488d38',
      source: 'open_beauty_facts',
      barcode: KNOWN_BARCODE,
      retrievedAt: new Date().toISOString(),
      rawResponse: validRawResponse(),
    };
    const headers = {
      'Content-Type': 'application/json',
      'X-CARE-Callback-Secret': 'callback-secret-test',
    };
    const first = await fetch(url, { method: 'POST', headers, body: JSON.stringify(callback) });
    const second = await fetch(url, { method: 'POST', headers, body: JSON.stringify(callback) });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal((await first.json()).duplicate, false);
    assert.equal((await second.json()).duplicate, true);
    assert.equal(evidenceWrites, 1);
  } finally {
    server.close();
    if (previousSecret === undefined) delete process.env.N8N_CALLBACK_SECRET;
    else process.env.N8N_CALLBACK_SECRET = previousSecret;
  }
});

test('ordinary authenticated product lookup remains available without privileged ingredient writes', async () => {
  const previous = {
    callbackSecret: process.env.N8N_CALLBACK_SECRET,
    nodeEnv: process.env.NODE_ENV,
    contributorIds: process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS,
  };
  process.env.N8N_CALLBACK_SECRET = 'callback-secret-test';
  process.env.NODE_ENV = 'development';
  process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = 'approved-contributor';

  const userClient = {
    from: () => {
      let insertValues: Record<string, unknown> | null = null;
      return {
        insert(values: Record<string, unknown>) {
          insertValues = values;
          return this;
        },
        select() {
          return this;
        },
        async single() {
          return {
            data: {
              id: 'e1521164-991b-4ce8-84c6-5576e44cba81',
              ...insertValues,
              status: 'pending',
              attempt_count: 0,
              result_payload: null,
              retrieval_path: null,
            },
            error: null,
          };
        },
      };
    },
  } as unknown as SupabaseClient;
  const ingredientText = 'Glycerin, Aqua';
  const externalResponse = validRawResponse();
  externalResponse.product.ingredients_text = ingredientText;
  const { client: adminClient, events, tables } = createProcessingAdminClient({
    versions: [{ id: 'version-id', original_ingredient_text: ingredientText }],
    barcodeVersionIds: ['version-id'],
    ingredients: [{ id: 'glycerin-id', inci_name: 'Glycerin', normalized_name: 'glycerin' }],
  });
  let sourceCalls = 0;
  const retryWaits: number[] = [];
  const testAuth: RequestHandler = createAuthMiddleware(async (token) => {
    const userId =
      token === 'ordinary-test-token'
        ? 'test-user'
        : token === 'contributor-test-token'
          ? 'approved-contributor'
          : null;
    return userId
      ? {
          user: { id: userId, email: null },
          accessToken: token,
          supabase: userClient,
        }
      : null;
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter(
      {
        createAdminClient: () => adminClient,
        dispatchN8n: async () => {
          throw new N8nDispatchError('N8N_UNAVAILABLE', 'n8n unavailable', true, 3);
        },
        fetchOpenBeautyFacts: async () => {
          sourceCalls += 1;
          if (sourceCalls === 1) {
            throw new ExternalSourceError(
              'SOURCE_UNAVAILABLE',
              'Open Beauty Facts is unavailable right now.',
            );
          }
          if (sourceCalls === 2) {
            throw new ExternalSourceError(
              'SOURCE_RATE_LIMITED',
              'Open Beauty Facts rate limit was reached.',
              undefined,
              250,
            );
          }
          return normalizeOpenBeautyFactsResponse(KNOWN_BARCODE, externalResponse);
        },
        n8nConfig: {
          webhookUrl: 'https://n8n.example.test/webhook',
          webhookSecret: 'webhook-secret-test',
        },
        sleep: async (milliseconds) => {
          retryWaits.push(milliseconds);
        },
      },
      testAuth,
    ),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/integrations/product-lookup`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ordinary-test-token',
        },
        body: JSON.stringify({ barcode: KNOWN_BARCODE, source: 'open_beauty_facts' }),
      },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.retrievalPath, 'direct_open_beauty_facts_fallback');
    assert.equal(body.fallbackReason, 'n8n_unavailable');
    assert.equal(body.result.ingredientEnrichmentError, 'CATALOGUE_CONTRIBUTOR_REVIEW_REQUIRED');
    assert.equal(body.result.evidenceStatus, 'Needs review');
    assert.equal(body.result.ingredientReferences.length, 0);
    assert.equal(tables.evidence_records.length, 1);
    assert.equal(tables.product_ingredients.length, 0);
    assert.equal(events.includes('pubchem-source-read'), false);
    assert.equal(sourceCalls, 3);
    assert.deepEqual(retryWaits, [1000, 250]);

    const contributorResponse = await fetch(
      `http://127.0.0.1:${address.port}/api/integrations/product-lookup`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer contributor-test-token',
        },
        body: JSON.stringify({ barcode: KNOWN_BARCODE, source: 'open_beauty_facts' }),
      },
    );
    assert.equal(contributorResponse.status, 200);
    const contributorBody = await contributorResponse.json();
    assert.equal(contributorBody.result.ingredientEnrichmentError, null);
    assert.equal(contributorBody.result.ingredientEnrichment.insertedCount, 2);
    assert.equal(tables.product_ingredients.length, 2);
    assert.equal(tables.evidence_records.length, 2);
    assert.equal(events.includes('pubchem-source-read'), true);
    assert.ok(
      events.lastIndexOf('evidence-persist') < events.lastIndexOf('ingredient-insert'),
    );
    assert.equal(sourceCalls, 4);
  } finally {
    server.close();
    if (previous.callbackSecret === undefined) delete process.env.N8N_CALLBACK_SECRET;
    else process.env.N8N_CALLBACK_SECRET = previous.callbackSecret;
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.contributorIds === undefined) delete process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS;
    else process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS = previous.contributorIds;
  }
});

test('product lookup rejects missing and invalid authentication before creating a job', async () => {
  let verifierCalls = 0;
  let adminClientCalls = 0;
  const authMiddleware = createAuthMiddleware(async () => {
    verifierCalls += 1;
    return null;
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter(
      {
        createAdminClient: () => {
          adminClientCalls += 1;
          throw new Error('Admin client must not be requested for rejected authentication.');
        },
      },
      authMiddleware,
    ),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/api/integrations/product-lookup`;
    const body = JSON.stringify({ barcode: KNOWN_BARCODE, source: 'open_beauty_facts' });

    const missing = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    const invalid = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid-test-token',
      },
      body,
    });

    assert.equal(missing.status, 401);
    assert.equal(invalid.status, 401);
    assert.equal(verifierCalls, 1);
    assert.equal(adminClientCalls, 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('product lookup rate limits authenticated users before creating additional jobs', async () => {
  let adminClientCalls = 0;
  const authMiddleware = createAuthMiddleware(async (token) =>
    token === 'rate-limit-test-token'
      ? {
          user: { id: 'product-lookup-rate-limit-test-user', email: null },
          accessToken: token,
          supabase: {} as SupabaseClient,
        }
      : null,
  );
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter(
      {
        createAdminClient: () => {
          adminClientCalls += 1;
          throw new Error('Invalid barcode requests must not create lookup jobs.');
        },
      },
      authMiddleware,
    ),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/api/integrations/product-lookup`;
    const request = () =>
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer rate-limit-test-token',
        },
        body: JSON.stringify({ barcode: '123', source: 'open_beauty_facts' }),
      });

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await request();
      assert.equal(response.status, 400);
    }

    const limited = await request();
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error.code, 'PRODUCT_LOOKUP_RATE_LIMITED');
    assert.ok(Number(limited.headers.get('Retry-After')) > 0);
    assert.equal(adminClientCalls, 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('a user cannot retrieve another user lookup job', async () => {
  const userClient = {
    from: () => new FakeQuery([]),
  } as unknown as SupabaseClient;
  const testAuth: RequestHandler = (req, _res, next) => {
    (req as AuthenticatedRequest).auth = {
      user: { id: 'user-a', email: null },
      accessToken: 'verified-test-token',
      supabase: userClient,
    };
    next();
  };
  const app = express();
  app.use('/api', createIntegrationsRouter({}, testAuth));
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/integrations/jobs/e1521164-991b-4ce8-84c6-5576e44cba81`,
    );
    assert.equal(response.status, 404);
  } finally {
    server.close();
  }
});

test('callback database failures return a safe error response', async () => {
  const previousSecret = process.env.N8N_CALLBACK_SECRET;
  process.env.N8N_CALLBACK_SECRET = 'callback-secret-test';
  const adminClient = {
    from: (table: string) =>
      new FakeQuery(
        table === 'external_data_jobs'
          ? [
              {
                id: 'e1521164-991b-4ce8-84c6-5576e44cba81',
                request_id: '4cdb73ea-287e-4e49-8ba3-8219eb488d38',
                user_id: 'test-user',
                barcode: KNOWN_BARCODE,
                source: 'open_beauty_facts',
                status: 'processing',
                attempt_count: 1,
                result_payload: null,
                retrieval_path: 'n8n',
              },
            ]
          : [],
      ),
    rpc: async () => ({
      data: null,
      error: { message: 'private database diagnostic' },
    }),
  } as unknown as SupabaseClient;
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createIntegrationsRouter({
      createAdminClient: () => adminClient,
    }),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/integrations/n8n/callback`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CARE-Callback-Secret': 'callback-secret-test',
        },
        body: JSON.stringify({
          requestId: '4cdb73ea-287e-4e49-8ba3-8219eb488d38',
          source: 'open_beauty_facts',
          barcode: KNOWN_BARCODE,
          retrievedAt: new Date().toISOString(),
          rawResponse: validRawResponse(),
        }),
      },
    );
    assert.equal(response.status, 500);
    const body = await response.json();
    assert.equal(JSON.stringify(body).includes('private database diagnostic'), false);
  } finally {
    server.close();
    if (previousSecret === undefined) delete process.env.N8N_CALLBACK_SECRET;
    else process.env.N8N_CALLBACK_SECRET = previousSecret;
  }
});
