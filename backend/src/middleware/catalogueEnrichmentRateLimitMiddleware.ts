import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest } from './authMiddleware.js';
import type { ApiErrorResponse } from '../types/api.js';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface CatalogueEnrichmentRateLimitOptions {
  maxRequests?: number;
  windowMs?: number;
  maxTrackedUsers?: number;
  errorCode?: string;
  errorMessage?: string;
  now?: () => number;
}

export function createCatalogueEnrichmentRateLimiter(
  options: CatalogueEnrichmentRateLimitOptions = {},
) {
  const maxRequests = options.maxRequests ?? 30;
  const windowMs = options.windowMs ?? 60_000;
  const maxTrackedUsers = options.maxTrackedUsers ?? 5_000;
  const errorCode = options.errorCode ?? 'ENRICHMENT_RATE_LIMITED';
  const errorMessage = options.errorMessage ?? 'Ingredient enrichment is temporarily rate limited.';
  const now = options.now ?? Date.now;
  const requestsByUser = new Map<string, RateLimitEntry>();

  return function limitCatalogueEnrichment(
    req: AuthenticatedRequest,
    res: Response<ApiErrorResponse>,
    next: NextFunction,
  ): void {
    if (!req.auth) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
      });
      return;
    }

    const currentTime = now();
    for (const [userId, entry] of requestsByUser) {
      if (entry.resetAt <= currentTime) requestsByUser.delete(userId);
    }

    const userId = req.auth.user.id;
    let entry = requestsByUser.get(userId);
    if (!entry) {
      if (requestsByUser.size >= maxTrackedUsers) {
        res.status(429).json({
          error: {
            code: errorCode,
            message: errorMessage,
          },
        });
        return;
      }
      entry = { count: 0, resetAt: currentTime + windowMs };
      requestsByUser.set(userId, entry);
    }

    if (entry.count >= maxRequests) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000))));
      res.status(429).json({
        error: {
          code: errorCode,
          message: errorMessage,
        },
      });
      return;
    }

    entry.count += 1;
    next();
  };
}

export const limitCatalogueIngredientEnrichment = createCatalogueEnrichmentRateLimiter();

export const limitExternalProductLookup = createCatalogueEnrichmentRateLimiter({
  errorCode: 'PRODUCT_LOOKUP_RATE_LIMITED',
  errorMessage: 'Product lookup is temporarily rate limited.',
});
