import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Creates a backend-only client for shared catalogue writes.
 * Never return this client to callers or expose its key to the browser.
 */
export function createCatalogueAdminClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL?.trim();
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();

  if (!url || !secretKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY in backend environment.');
  }

  return createClient(url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
