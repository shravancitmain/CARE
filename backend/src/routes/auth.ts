import { Router } from 'express';
import {
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';
import type { AuthMeResponse, UserProfile } from '../types/api.js';

export const authRouter = Router();

/**
 * Returns the authenticated user and their RLS-protected profile record.
 */
authRouter.get('/auth/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const auth = req.auth!;
    const { data, error } = await auth.supabase
      .from('profiles')
      .select('id, display_name, created_at, updated_at')
      .eq('id', auth.user.id)
      .maybeSingle<UserProfile>();

    if (error) {
      throw new Error(`Failed to load user profile: ${error.message}`);
    }

    const payload: AuthMeResponse = {
      user: auth.user,
      profile: data ?? null,
    };

    res.json(payload);
  } catch (err) {
    next(err);
  }
});
