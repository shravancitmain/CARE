import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../app.js';
import { getSupabaseConfig } from '../integrations/supabaseClient.js';

test('GET /api/health returns service status ok', async () => {
  const app = createApp();
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);

    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      status: string;
      service: string;
      timestamp: string;
    };

    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'care-backend');
    assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

test('GET /api/unknown returns structured 404 error', async () => {
  const app = createApp();
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/unknown`);

    assert.equal(response.status, 404);
    const body = (await response.json()) as {
      error: { code: string; message: string };
    };

    assert.equal(body.error.code, 'NOT_FOUND');
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

test('getSupabaseConfig reads environment variables without hardcoding secrets', () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_PUBLISHABLE_KEY;

  try {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    assert.throws(() => getSupabaseConfig(), /Missing SUPABASE_URL/);

    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example_key';
    const config = getSupabaseConfig();
    assert.equal(config.url, 'https://example.supabase.co');
    assert.equal(config.publishableKey, 'sb_publishable_example_key');
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = prevKey;
  }
});
