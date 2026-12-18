import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { NextFunction, Response } from 'express';
import { createIntegrationsRouter } from '../routes/integrations.js';
import { createAuthMiddleware, type AuthenticatedRequest } from '../middleware/authMiddleware.js';

function authenticatedTestMiddleware(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): void {
  req.auth = {
    user: { id: 'test-user', email: null },
    accessToken: 'verified-test-token',
    supabase: {} as never,
  };
  next();
}

async function withServer(
  run: (baseUrl: string) => Promise<void>,
  middleware = authenticatedTestMiddleware,
): Promise<void> {
  const app = express();
  app.use('/api', createIntegrationsRouter({}, middleware));
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}/api`);
  } finally {
    server.close();
  }
}

test('ingredient reference directory distinguishes CosIng bulk imports from manual-only sources', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/integrations/ingredient-sources`);
    assert.equal(response.status, 200);
    const body = await response.json();

    assert.deepEqual(
      body.sources.map((source: { code: string }) => source.code).sort(),
      ['cir', 'cosing', 'cosmetics_info', 'inkee_decoder'],
    );
    assert.ok(
      body.sources.filter((source: { code: string }) => source.code !== 'cosing').every(
        (source: { status: string; automatedLookupAvailable: boolean; officialUrl: string }) =>
          source.status === 'manual_import_required' &&
          source.automatedLookupAvailable === false &&
          source.automatedImportAvailable === false &&
          source.officialUrl.startsWith('https://'),
      ),
    );
    const cosing = body.sources.find((source: { code: string }) => source.code === 'cosing');
    assert.equal(cosing.status, 'official_bulk_import_available');
    assert.equal(cosing.automatedLookupAvailable, false);
    assert.equal(cosing.automatedImportAvailable, true);
    assert.ok(
      body.sources.every(
        (source: { role: string }) => typeof source.role === 'string' && source.role.length > 20,
      ),
    );
  });
});

test('ingredient reference source lookup rejects unknown source identifiers', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/integrations/ingredient-sources/unknown`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, 'INGREDIENT_SOURCE_NOT_FOUND');
  });
});

test('ingredient reference directory requires an authenticated user', async () => {
  const authMiddleware = createAuthMiddleware(async () => null);
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/integrations/ingredient-sources`);
    assert.equal(response.status, 401);
  }, authMiddleware);
});
