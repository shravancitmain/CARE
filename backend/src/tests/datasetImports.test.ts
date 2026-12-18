import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type RequestHandler, type Response } from 'express';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import test from 'node:test';
import { createDatasetImportsRouter } from '../routes/datasetImports.js';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js';

const datasetDirectoryVariable = 'CARE_DATASET_IMPORT_DIRECTORY';

function setDatasetDirectory(value: string | undefined): () => void {
  const previous = process.env[datasetDirectoryVariable];
  if (value === undefined) {
    delete process.env[datasetDirectoryVariable];
  } else {
    process.env[datasetDirectoryVariable] = value;
  }
  return () => {
    if (previous === undefined) {
      delete process.env[datasetDirectoryVariable];
    } else {
      process.env[datasetDirectoryVariable] = previous;
    }
  };
}

function testAuthenticate(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): void {
  req.auth = {
    user: { id: 'f107f5af-e322-4e2d-97b8-2b186e56ba9c', email: null },
    accessToken: 'test-token',
    supabase: {} as SupabaseClient,
  };
  next();
}

async function requestJson(
  router: RequestHandler,
  route: string,
  method = 'GET',
  body?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = app.listen(0);
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}${route}`, {
      method,
      ...(body ? {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      } : {}),
    });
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

class MockQuery implements PromiseLike<{ data: Record<string, unknown>[]; error: null }> {
  private readonly filters: Array<{ column: string; value: unknown }> = [];
  private rowLimit = Number.POSITIVE_INFINITY;

  constructor(private readonly rows: Record<string, unknown>[]) {}

  select(_columns: string): this {
    return this;
  }

  eq(column: string, value: unknown): this {
    this.filters.push({ column, value });
    return this;
  }

  order(_column: string, _options: { ascending: boolean }): this {
    return this;
  }

  limit(value: number): this {
    this.rowLimit = value;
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
    return this.rows
      .filter((row) => this.filters.every(({ column, value }) => row[column] === value))
      .slice(0, this.rowLimit);
  }
}

test('dataset failure endpoint scopes results to the authenticated job owner', async () => {
  const ownerId = 'f107f5af-e322-4e2d-97b8-2b186e56ba9c';
  const anotherOwnerId = 'a107f5af-e322-4e2d-97b8-2b186e56ba9c';
  const ownJobId = 'c48054e6-3017-4e16-9c44-030132083202';
  const otherJobId = 'd48054e6-3017-4e16-9c44-030132083202';
  const tables: Record<string, Record<string, unknown>[]> = {
    ingredient_dataset_import_jobs: [
      { id: ownJobId, created_by: ownerId },
      { id: otherJobId, created_by: anotherOwnerId },
    ],
    ingredient_dataset_import_failures: [
      { job_id: ownJobId, source_row_number: 1, error_code: 'MALFORMED_RECORD' },
      { job_id: otherJobId, source_row_number: 2, error_code: 'MALFORMED_RECORD' },
    ],
  };
  const adminClient = {
    from: (table: string) => new MockQuery(tables[table] ?? []),
  } as unknown as SupabaseClient;
  const authenticate = (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): void => {
    req.auth = {
      user: { id: ownerId, email: null },
      accessToken: 'test-token',
      supabase: {} as SupabaseClient,
    };
    next();
  };
  const authorizeContributor = (
    _req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): void => next();
  const app = express();
  app.use(
    createDatasetImportsRouter({
      createAdminClient: () => adminClient,
      authenticate,
      authorizeContributor,
    }),
  );
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const jobsResponse = await fetch(
      `http://127.0.0.1:${address.port}/integrations/dataset-imports/jobs`,
    );
    assert.equal(jobsResponse.status, 200);
    assert.equal((await jobsResponse.json() as { jobs: unknown[] }).jobs.length, 1);

    const ownResponse = await fetch(
      `http://127.0.0.1:${address.port}/integrations/dataset-imports/jobs/${ownJobId}/failures`,
    );
    assert.equal(ownResponse.status, 200);
    assert.equal((await ownResponse.json() as { failures: unknown[] }).failures.length, 1);

    const otherResponse = await fetch(
      `http://127.0.0.1:${address.port}/integrations/dataset-imports/jobs/${otherJobId}/failures`,
    );
    assert.equal(otherResponse.status, 404);
    assert.deepEqual(await otherResponse.json(), {
      error: {
        code: 'DATASET_IMPORT_JOB_NOT_FOUND',
        message: 'The import job was not found.',
      },
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('dataset reconciliation denies non-contributors before the privileged RPC', async () => {
  let rpcCalls = 0;
  const adminClient = {
    rpc: async () => {
      rpcCalls += 1;
      return { data: {}, error: null };
    },
  } as unknown as SupabaseClient;
  const router = createDatasetImportsRouter({
    createAdminClient: () => adminClient,
    authenticate: testAuthenticate,
    authorizeContributor: (_req, res, _next) => {
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Contributor access required.' },
      });
    },
  });

  const response = await requestJson(
    router,
    '/integrations/dataset-imports/reconcile',
    'POST',
  );

  assert.equal(response.status, 403);
  assert.equal(rpcCalls, 0);
});

test('dataset reconciliation is disabled before admin client creation or RPC invocation', async () => {
  let adminClientCreationCalls = 0;
  let rpcCalls = 0;
  const adminClient = {
    rpc: async () => {
      rpcCalls += 1;
      return { data: {}, error: null };
    },
  } as unknown as SupabaseClient;
  const router = createDatasetImportsRouter({
    createAdminClient: () => {
      adminClientCreationCalls += 1;
      return adminClient;
    },
    authenticate: testAuthenticate,
    authorizeContributor: (_req, _res, next) => next(),
  });

  const response = await requestJson(
    router,
    '/integrations/dataset-imports/reconcile',
    'POST',
    {},
  );

  assert.equal(response.status, 409);
  assert.equal(adminClientCreationCalls, 0);
  assert.equal(rpcCalls, 0);
  assert.deepEqual(response.body, {
    error: {
      code: 'DATASET_RECONCILIATION_DISABLED',
      message: 'Dataset identifier reconciliation is unavailable in this prototype.',
    },
  });
});

test('dataset reconciliation remains disabled when admin client configuration is invalid', async () => {
  let adminClientCreationCalls = 0;
  const router = createDatasetImportsRouter({
    createAdminClient: () => {
      adminClientCreationCalls += 1;
      throw new Error('SUPABASE_SECRET_KEY=do-not-log user@example.com');
    },
    authenticate: testAuthenticate,
    authorizeContributor: (_req, _res, next) => next(),
  });

  const response = await requestJson(
    router,
    '/integrations/dataset-imports/reconcile',
    'POST',
    {},
  );

  assert.equal(response.status, 409);
  assert.deepEqual(response.body, {
    error: {
      code: 'DATASET_RECONCILIATION_DISABLED',
      message: 'Dataset identifier reconciliation is unavailable in this prototype.',
    },
  });
  assert.equal(adminClientCreationCalls, 0);
});

test('dataset routes read directory configuration after router creation', async () => {
  const restoreDirectory = setDatasetDirectory(undefined);
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-routes-'));
  const fileName = 'other-unii-0001-of-0001.json';
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const adminClient = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return { data: 'c48054e6-3017-4e16-9c44-030132083202', error: null };
    },
  } as unknown as SupabaseClient;

  try {
    await writeFile(path.join(directory, fileName), '{"meta":{},"results":[]}');
    const router = createDatasetImportsRouter({
      createAdminClient: () => adminClient,
      authenticate: testAuthenticate,
      authorizeContributor: (_req, _res, next) => next(),
    });

    process.env[datasetDirectoryVariable] = directory;

    const datasetsResponse = await requestJson(
      router,
      '/integrations/dataset-imports/datasets',
    );
    assert.equal(datasetsResponse.status, 200);
    const datasets = datasetsResponse.body.datasets as Array<{
      code: string;
      ready: boolean;
    }>;
    assert.equal(datasets.find((dataset) => dataset.code === 'fda_srs'), undefined);
    assert.equal(datasets.find((dataset) => dataset.code === 'fda_unii')?.ready, true);

    const jobResponse = await requestJson(
      router,
      '/integrations/dataset-imports/jobs',
      'POST',
      { datasetCode: 'fda_unii' },
    );
    assert.equal(jobResponse.status, 202);
    assert.equal(jobResponse.body.jobId, 'c48054e6-3017-4e16-9c44-030132083202');
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'create_ingredient_dataset_import_job');
  } finally {
    restoreDirectory();
    await rm(directory, { recursive: true, force: true });
  }
});

test('dataset listing and job creation reject missing or whitespace-only directory configuration', async () => {
  for (const value of [undefined, ' \t ']) {
    const restoreDirectory = setDatasetDirectory(value);
    try {
      const router = createDatasetImportsRouter({
        authenticate: testAuthenticate,
        authorizeContributor: (_req, _res, next) => next(),
      });
      for (const [route, method, body] of [
        ['/integrations/dataset-imports/datasets', 'GET', undefined],
        ['/integrations/dataset-imports/jobs', 'POST', { datasetCode: 'fda_unii' }],
      ] as const) {
        const response = await requestJson(router, route, method, body);
        assert.equal(response.status, 503);
        assert.deepEqual(response.body, {
          error: {
            code: 'DATASET_IMPORT_DIRECTORY_NOT_CONFIGURED',
            message: 'The backend dataset import directory is not configured.',
          },
        });
      }
    } finally {
      restoreDirectory();
    }
  }
});

test('dataset listing and job creation still deny non-contributors', async () => {
  const restoreDirectory = setDatasetDirectory('configured-but-not-disclosed');
  try {
    const router = createDatasetImportsRouter({
      authenticate: testAuthenticate,
      authorizeContributor: (_req, res) => {
        res.status(403).json({
          error: {
            code: 'FORBIDDEN',
            message: 'Ingredient catalogue editing is restricted to approved contributors.',
          },
        });
      },
    });
    for (const [route, method, body] of [
      ['/integrations/dataset-imports/datasets', 'GET', undefined],
      ['/integrations/dataset-imports/jobs', 'POST', { datasetCode: 'fda_srs' }],
    ] as const) {
      const response = await requestJson(router, route, method, body);
      assert.equal(response.status, 403);
      assert.equal(
        (response.body.error as { code: string }).code,
        'FORBIDDEN',
      );
    }
  } finally {
    restoreDirectory();
  }
});

test('FDA SRS recovery is rejected without calling the recovery RPC', async () => {
  const jobId = 'c48054e6-3017-4e16-9c44-030132083202';
  const ownerId = 'f107f5af-e322-4e2d-97b8-2b186e56ba9c';
  let rpcCalls = 0;
  const adminClient = {
    from: (table: string) => new MockQuery(
      table === 'ingredient_dataset_import_jobs'
        ? [{ id: jobId, created_by: ownerId, dataset_code: 'fda_srs', status: 'failed' }]
        : [],
    ),
    rpc: async () => {
      rpcCalls += 1;
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  const app = express();
  app.use(createDatasetImportsRouter({
    createAdminClient: () => adminClient,
    authenticate: testAuthenticate,
    authorizeContributor: (_req, _res, next) => next(),
  }));
  const response = await requestJson(
    app,
    `/integrations/dataset-imports/jobs/${jobId}/recover`,
    'POST',
    {},
  );
  assert.equal(response.status, 409);
  assert.deepEqual(response.body, {
    error: {
      code: 'DATASET_SRS_ACTION_DISABLED',
      message: 'FDA SRS recovery is unavailable in this prototype.',
    },
  });
  assert.equal(rpcCalls, 0);
});

test('failed UNII and CIR recovery rejects missing source metadata without an RPC transition', async () => {
  const ownerId = 'f107f5af-e322-4e2d-97b8-2b186e56ba9c';
  let rpcCalls = 0;
  for (const datasetCode of ['fda_unii', 'pubchem_cir'] as const) {
    const jobId = datasetCode === 'fda_unii'
      ? 'c48054e6-3017-4e16-9c44-030132083203'
      : 'c48054e6-3017-4e16-9c44-030132083204';
    const adminClient = {
      from: (table: string) => new MockQuery(
        table === 'ingredient_dataset_import_jobs'
          ? [{ id: jobId, created_by: ownerId, dataset_code: datasetCode, status: 'failed' }]
          : [],
      ),
      rpc: async () => {
        rpcCalls += 1;
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;
    const app = express();
    app.use(createDatasetImportsRouter({
      createAdminClient: () => adminClient,
      authenticate: testAuthenticate,
      authorizeContributor: (_req, _res, next) => next(),
    }));

    const response = await requestJson(
      app,
      `/integrations/dataset-imports/jobs/${jobId}/recover`,
      'POST',
      {},
    );
    assert.equal(response.status, 409);
    assert.equal(rpcCalls, 0);
  }
});

test('failed FDA SRS recovery is disabled before checksum verification', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-srs-recover-mismatch-'));
  const jobId = 'c48054e6-3017-4e16-9c44-030132083202';
  const ownerId = 'f107f5af-e322-4e2d-97b8-2b186e56ba9c';
  const fileName = 'other-substance-0001-of-0001.json';
  const contents = '{"meta":{},"results":[]}';
  const jobs = [{
    id: jobId,
    created_by: ownerId,
    dataset_code: 'fda_srs',
    status: 'failed',
  }];
  const files = [{
    id: 'a48054e6-3017-4e16-9c44-030132083202',
    job_id: jobId,
    file_name: fileName,
    relative_path: fileName,
    byte_length: Buffer.byteLength(contents),
    sha256: '0'.repeat(64),
  }];
  let rpcCalls = 0;
  const adminClient = {
    from: (table: string) => new MockQuery(
      table === 'ingredient_dataset_import_jobs' ? jobs : files,
    ),
    rpc: async () => {
      rpcCalls += 1;
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  try {
    await writeFile(path.join(directory, fileName), contents);
    const app = express();
    app.use(createDatasetImportsRouter({
      createAdminClient: () => adminClient,
      directory,
      authenticate: testAuthenticate,
      authorizeContributor: (_req, _res, next) => next(),
    }));
    const response = await requestJson(
      app,
      `/integrations/dataset-imports/jobs/${jobId}/recover`,
      'POST',
      {},
    );
    assert.equal(response.status, 409);
    assert.equal((response.body.error as { code: string }).code, 'DATASET_SRS_ACTION_DISABLED');
    assert.equal(rpcCalls, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('FDA SRS import requests are rejected before database or directory access', async () => {
  let adminClientCreated = false;
  const restoreDirectory = setDatasetDirectory(undefined);
  try {
    const app = express();
    app.use(createDatasetImportsRouter({
      createAdminClient: () => {
        adminClientCreated = true;
        throw new Error('Database access must not occur');
      },
      authenticate: testAuthenticate,
      authorizeContributor: (_req, _res, next) => next(),
    }));
    const response = await requestJson(
      app,
      '/integrations/dataset-imports/jobs',
      'POST',
      { datasetCode: 'fda_srs' },
    );
    assert.equal(response.status, 409);
    assert.deepEqual(response.body, {
      error: {
        code: 'DATASET_SRS_UNAVAILABLE',
        message: 'FDA SRS imports are unavailable in this prototype.',
      },
    });
    assert.equal(adminClientCreated, false);
  } finally {
    restoreDirectory();
  }
});

test('historical FDA SRS jobs remain readable but cannot be controlled', async () => {
  const ownerId = 'f107f5af-e322-4e2d-97b8-2b186e56ba9c';
  const jobId = 'c48054e6-3017-4e16-9c44-030132083202';
  let rpcCalls = 0;
  const adminClient = {
    from: (table: string) => new MockQuery(
      table === 'ingredient_dataset_import_jobs'
        ? [{ id: jobId, created_by: ownerId, dataset_code: 'fda_srs', status: 'completed_with_errors' }]
        : [],
    ),
    rpc: async () => {
      rpcCalls += 1;
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  const app = express();
  app.use(createDatasetImportsRouter({
    createAdminClient: () => adminClient,
    authenticate: testAuthenticate,
    authorizeContributor: (_req, _res, next) => next(),
  }));

  const jobsResponse = await requestJson(app, '/integrations/dataset-imports/jobs');
  assert.equal(jobsResponse.status, 200);
  assert.equal((jobsResponse.body.jobs as unknown[]).length, 1);

  const controlResponse = await requestJson(
    app,
    `/integrations/dataset-imports/jobs/${jobId}/cancel`,
    'POST',
    {},
  );
  assert.equal(controlResponse.status, 409);
  assert.equal((controlResponse.body.error as { code: string }).code, 'DATASET_SRS_ACTION_DISABLED');
  assert.equal(rpcCalls, 0);
});

test('failed FDA SRS recovery hides jobs owned by another user', async () => {
  const jobId = 'c48054e6-3017-4e16-9c44-030132083202';
  const jobs = [{
    id: jobId,
    created_by: 'a107f5af-e322-4e2d-97b8-2b186e56ba9c',
    dataset_code: 'fda_srs',
    status: 'failed',
  }];
  const adminClient = {
    from: (table: string) => new MockQuery(
      table === 'ingredient_dataset_import_jobs' ? jobs : [],
    ),
    rpc: async () => {
      throw new Error('RPC must not be called for a non-owner');
    },
  } as unknown as SupabaseClient;
  const app = express();
  app.use(createDatasetImportsRouter({
    createAdminClient: () => adminClient,
    directory: 'unused',
    authenticate: testAuthenticate,
    authorizeContributor: (_req, _res, next) => next(),
  }));
  const response = await requestJson(
    app,
    `/integrations/dataset-imports/jobs/${jobId}/recover`,
    'POST',
    {},
  );
  assert.equal(response.status, 404);
  assert.equal((response.body.error as { code: string }).code, 'DATASET_IMPORT_JOB_NOT_FOUND');
});

test('failed FDA SRS recovery is denied to non-contributors before database access', async () => {
  let adminClientCreated = false;
  const app = express();
  app.use(createDatasetImportsRouter({
    createAdminClient: () => {
      adminClientCreated = true;
      throw new Error('Database access must not occur for non-contributors');
    },
    directory: 'unused',
    authenticate: testAuthenticate,
    authorizeContributor: (_req, res) => {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Ingredient catalogue editing is restricted to approved contributors.',
        },
      });
    },
  }));
  const response = await requestJson(
    app,
    '/integrations/dataset-imports/jobs/c48054e6-3017-4e16-9c44-030132083202/recover',
    'POST',
    {},
  );
  assert.equal(response.status, 403);
  assert.equal(adminClientCreated, false);
});
