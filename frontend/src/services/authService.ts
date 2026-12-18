import type { AuthError, Session, User } from '@supabase/supabase-js';
import { supabase } from '../integrations/supabaseClient';

export interface AuthActionResult {
  user: User | null;
  session: Session | null;
  requiresEmailConfirmation: boolean;
}

export interface BackendAuthMe {
  user: {
    id: string;
    email: string | null;
  };
  profile: {
    id: string;
    display_name: string | null;
    created_at: string;
    updated_at: string;
  } | null;
}

function formatAuthError(error: AuthError, mode: 'signin' | 'signup' | 'signout'): string {
  const code = error.code?.toLowerCase() ?? '';
  const msg = error.message.toLowerCase();

  if (mode === 'signin') {
    if (code === 'invalid_credentials' || msg.includes('invalid login credentials')) {
      return 'Invalid email or password. Please check your credentials and try again.';
    }
    if (code === 'email_not_confirmed' || msg.includes('email not confirmed')) {
      return 'Your email address is not confirmed yet. Please check your inbox before signing in.';
    }
  }

  if (mode === 'signup') {
    if (
      code === 'user_already_exists' ||
      code === 'email_exists' ||
      msg.includes('already registered') ||
      msg.includes('already exists')
    ) {
      return 'An account with this email already exists. Please sign in instead.';
    }
    if (code === 'weak_password' || msg.includes('password')) {
      return error.message;
    }
  }

  if (code === 'over_email_send_rate_limit' || error.status === 429) {
    return 'Too many attempts. Please wait a moment and try again.';
  }

  return error.message || 'Authentication request failed.';
}

function getClientOrThrow() {
  if (!supabase) {
    throw new Error(
      'Supabase is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.',
    );
  }
  return supabase;
}

/**
 * Signs in an existing user with email and password.
 */
export async function signInWithEmail(email: string, password: string): Promise<AuthActionResult> {
  const client = getClientOrThrow();
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error) {
    throw new Error(formatAuthError(error, 'signin'));
  }

  return {
    user: data.user,
    session: data.session,
    requiresEmailConfirmation: false,
  };
}

/**
 * Registers a new user with email and password, handling duplicate accounts and confirmation flows.
 */
export async function signUpWithEmail(
  email: string,
  password: string,
  displayName?: string,
): Promise<AuthActionResult> {
  const client = getClientOrThrow();
  const trimmedDisplayName = displayName?.trim();

  const { data, error } = await client.auth.signUp({
    email: email.trim(),
    password,
    ...(trimmedDisplayName
      ? {
          options: {
            data: {
              display_name: trimmedDisplayName,
            },
          },
        }
      : {}),
  });

  if (error) {
    throw new Error(formatAuthError(error, 'signup'));
  }

  // When email confirmation is enabled in Supabase, signing up with an existing email
  // returns a user with an empty identities array instead of throwing an error.
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error('An account with this email already exists. Please sign in instead.');
  }

  return {
    user: data.user,
    session: data.session,
    requiresEmailConfirmation: Boolean(data.user && !data.session),
  };
}

/**
 * Signs out the current user and clears the persisted session.
 */
export async function signOutUser(): Promise<void> {
  const client = getClientOrThrow();
  const { error } = await client.auth.signOut();
  if (error) {
    throw new Error(formatAuthError(error, 'signout'));
  }
}

/**
 * Verifies the active JWT against the CARE backend and fetches the user's RLS-protected profile.
 */
export async function fetchBackendAuthMe(accessToken: string): Promise<BackendAuthMe> {
  const response = await fetch('/api/auth/me', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to verify session with backend (HTTP ${response.status})`);
  }

  return (await response.json()) as BackendAuthMe;
}
