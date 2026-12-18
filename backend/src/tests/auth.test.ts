import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { createApp } from '../app.js';
import {
  createAuthMiddleware,
  extractBearerToken,
} from '../middleware/authMiddleware.js';

test('extractBearerToken parses valid Bearer tokens and rejects malformed headers', () => {
  assert.equal(extractBearerToken(undefined), null);
  assert.equal(extractBearerToken(''), null);
  assert.equal(extractBearerToken('Basic abc123'), null);
  assert.equal(extractBearerToken('Bearer'), null);
  assert.equal(extractBearerToken('Bearer token extra'), null);
  assert.equal(extractBearerToken('Bearer my-jwt-token'), 'my-jwt-token');
  assert.equal(extractBearerToken('bearer my-jwt-token'), 'my-jwt-token');
});

test('GET /api/auth/me returns 401 when Authorization header is missing', async () => {
  const app = createApp();
  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/me`);

    assert.equal(response.status, 401);
    const body = (await response.json()) as {
      error: { code: string; message: string };
    };
    assert.equal(body.error.code, 'UNAUTHORIZED');
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

test('createAuthMiddleware rejects invalid tokens and attaches verified user context', async () => {
  const app = express();
  const middleware = createAuthMiddleware(async (token) => {
    if (token !== 'valid-test-token') {
      return null;
    }
    return {
      user: { id: 'user-123', email: 'test@example.com' },
      accessToken: token,
      supabase: {} as never,
    };
  });

  app.get('/protected', middleware, (req, res) => {
    const authReq = req as unknown as { auth: { user: { id: string; email: string | null } } };
    res.json({ user: authReq.auth.user });
  });

  const server = app.listen(0);

  try {
    const address = server.address() as AddressInfo;

    const invalidRes = await fetch(`http://127.0.0.1:${address.port}/protected`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(invalidRes.status, 401);

    const validRes = await fetch(`http://127.0.0.1:${address.port}/protected`, {
      headers: { Authorization: 'Bearer valid-test-token' },
    });
    assert.equal(validRes.status, 200);
    const body = (await validRes.json()) as { user: { id: string; email: string } };
    assert.equal(body.user.id, 'user-123');
    assert.equal(body.user.email, 'test@example.com');
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});
