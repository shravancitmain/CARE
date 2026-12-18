import { supabase } from '../integrations/supabaseClient';
import type { CareCategory } from '../types/care';
import {
  validateShelfProductUpdate,
  type ShelfProductUpdate,
} from './shelfValidation';

export type { ShelfProductUpdate, ShelfStatus } from './shelfValidation';

export interface UserShelfProduct {
  id: string;
  product_version_id: string | null;
  status: string;
  custom_nickname: string | null;
  purchased_at: string | null;
  opened_at: string | null;
  expires_at: string | null;
  period_after_opening_months: number | null;
  notes: string | null;
  created_at: string;
  product: {
    id: string;
    canonical_name: string;
    brand: string | null;
    category: CareCategory;
    image_url: string | null;
    verification_status: string;
  } | null;
}

/**
 * Loads the currently authenticated user's shelf records using their active Supabase JWT.
 * Row Level Security ensures only rows owned by `auth.uid()` are returned.
 */
export async function fetchMyShelfProducts(): Promise<UserShelfProduct[]> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) {
    throw new Error(sessionError.message);
  }
  if (!sessionData.session) {
    throw new Error('You must be signed in to view your shelf.');
  }

  const { data, error } = await supabase
    .from('user_products')
    .select(
      'id, product_version_id, status, custom_nickname, purchased_at, opened_at, expires_at, period_after_opening_months, notes, created_at, product:products(id, canonical_name, brand, category, image_url, verification_status)',
    )
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as unknown as Array<{
    id: string;
    product_version_id: string | null;
    status: string;
    custom_nickname: string | null;
    purchased_at: string | null;
    opened_at: string | null;
    expires_at: string | null;
    period_after_opening_months: number | null;
    notes: string | null;
    created_at: string;
    product: UserShelfProduct['product'] | Array<NonNullable<UserShelfProduct['product']>>;
  }>).map((row) => ({
    ...row,
    product: Array.isArray(row.product) ? (row.product[0] ?? null) : row.product,
  }));
}

/**
 * Adds a catalogue product to the signed-in user's shelf using their JWT and RLS.
 */
export async function addProductToShelf(
  productId: string,
  productVersionId: string | null,
): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw new Error(sessionError.message);
  const user = sessionData.session?.user;
  if (!user) throw new Error('You must be signed in to add a product to your shelf.');

  const { error } = await supabase.from('user_products').insert({
    user_id: user.id,
    product_id: productId,
    product_version_id: productVersionId,
  });
  if (error) throw new Error(error.message);
}

export async function updateShelfProduct(
  shelfItemId: string,
  update: ShelfProductUpdate,
): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  validateShelfProductUpdate(update);

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw new Error(sessionError.message);
  if (!sessionData.session) {
    throw new Error('You must be signed in to edit your shelf.');
  }

  const { data, error } = await supabase
    .from('user_products')
    .update({
      ...update,
      custom_nickname: update.custom_nickname?.trim() || null,
      notes: update.notes?.trim() || null,
    })
    .eq('id', shelfItemId)
    .select('id')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Shelf item was not found or is no longer available.');
}

/**
 * Removes only the selected user's shelf row; it never deletes catalogue data.
 */
export async function removeProductFromShelf(shelfItemId: string): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw new Error(sessionError.message);
  if (!sessionData.session) {
    throw new Error('You must be signed in to remove a product from your shelf.');
  }

  const { data, error } = await supabase
    .from('user_products')
    .delete()
    .eq('id', shelfItemId)
    .select('id')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Shelf item was not found or is no longer available.');
}
