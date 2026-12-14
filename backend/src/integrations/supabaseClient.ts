import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

export interface SupabaseConnectionResult {
  connected: boolean;
  authReachable: boolean;
  restReachable: boolean;
  schemaReady: boolean;
  message: string;
}

/**
 * Reads Supabase URL and publishable key from environment variables.
 */
export function getSupabaseConfig(): SupabaseConfig {
  const url = process.env.SUPABASE_URL?.trim();
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!url || !publishableKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY in environment variables.');
  }

  return { url, publishableKey };
}

/**
 * Creates a stateless Supabase client using only the publishable key
 * (and optional user JWT for RLS-enforced requests).
 */
export function createSupabaseClient(accessToken?: string): SupabaseClient {
  const { url, publishableKey } = getSupabaseConfig();

  return createClient(url, publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    ...(accessToken
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        }
      : {}),
  });
}

/**
 * Tests live connectivity to Supabase Auth and PostgREST without modifying any data or schema.
 */
export async function testSupabaseConnection(): Promise<SupabaseConnectionResult> {
  const { url, publishableKey } = getSupabaseConfig();
  const normalizedUrl = url.replace(/\/+$/, '');

  let authResponse: Response;
  try {
    authResponse = await fetch(`${normalizedUrl}/auth/v1/settings`, {
      headers: {
        apikey: publishableKey,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error contacting Supabase';
    return {
      connected: false,
      authReachable: false,
      restReachable: false,
      schemaReady: false,
      message: `Unable to reach Supabase: ${message}`,
    };
  }

  if (!authResponse.ok) {
    return {
      connected: false,
      authReachable: false,
      restReachable: false,
      schemaReady: false,
      message: `Supabase Auth returned HTTP ${authResponse.status}`,
    };
  }

  const client = createSupabaseClient();
  const { error } = await client.from('products').select('id').limit(1);

  if (!error) {
    return {
      connected: true,
      authReachable: true,
      restReachable: true,
      schemaReady: true,
      message: 'Connected to Supabase Auth and PostgREST; CARE schema tables are present.',
    };
  }

  const tableMissing =
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    error.message.toLowerCase().includes('could not find the table');

  if (tableMissing) {
    return {
      connected: true,
      authReachable: true,
      restReachable: true,
      schemaReady: false,
      message:
        'Connected to Supabase Auth and PostgREST, but CARE tables are not created yet (migration not yet executed).',
    };
  }

  if (error.code === '42501') {
    return {
      connected: true,
      authReachable: true,
      restReachable: true,
      schemaReady: true,
      message:
        'Connected to Supabase Auth and PostgREST; CARE tables are present and protected from unauthenticated access.',
    };
  }

  return {
    connected: true,
    authReachable: true,
    restReachable: true,
    schemaReady: false,
    message: `Connected to Supabase Auth; PostgREST responded with ${error.code ?? 'error'}: ${error.message}`,
  };
}
