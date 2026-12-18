import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextFunction, Request, Response } from 'express';
import { createSupabaseClient } from '../integrations/supabaseClient.js';
import type { ApiErrorResponse, AuthenticatedUser } from '../types/api.js';

export interface AuthContext {
  user: AuthenticatedUser;
  accessToken: string;
  supabase: SupabaseClient;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
}

export type TokenVerifier = (accessToken: string) => Promise<AuthContext | null>;

/**
 * Verifies a Supabase access token using Supabase Auth and returns a
 * per-request Supabase client scoped to that user's JWT for RLS enforcement.
 */
export async function verifySupabaseToken(accessToken: string): Promise<AuthContext | null> {
  const supabase = createSupabaseClient(accessToken);
  const { data, error } = await supabase.auth.getUser(accessToken);

  if (error || !data.user) {
    return null;
  }

  return {
    user: {
      id: data.user.id,
      email: data.user.email ?? null,
    },
    accessToken,
    supabase,
  };
}

/**
 * Extracts a Bearer token from the Authorization header, if present and well-formed.
 */
export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const [scheme, token, ...rest] = authorizationHeader.trim().split(/\s+/);
  if (rest.length > 0 || !scheme || !token || scheme.toLowerCase() !== 'bearer') {
    return null;
  }
  return token;
}

/**
 * Builds Express middleware that authenticates incoming requests via Supabase JWT.
 */
export function createAuthMiddleware(verifier: TokenVerifier = verifySupabaseToken) {
  return async function requireAuth(
    req: AuthenticatedRequest,
    res: Response<ApiErrorResponse>,
    next: NextFunction,
  ): Promise<void> {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required. Missing or malformed Bearer token.',
        },
      });
      return;
    }

    try {
      const auth = await verifier(token);
      if (!auth) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or expired session token.',
          },
        });
        return;
      }

      req.auth = auth;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireAuth = createAuthMiddleware();
