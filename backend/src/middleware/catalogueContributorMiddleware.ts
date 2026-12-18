import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest } from './authMiddleware.js';
import type { ApiErrorResponse } from '../types/api.js';

export function isCatalogueIngredientEditor(
  userId: string,
  configuredUserIds = process.env.CATALOGUE_INGREDIENT_EDITOR_USER_IDS,
): boolean {
  if (!configuredUserIds?.trim()) {
    return false;
  }

  return configuredUserIds
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(userId);
}

export function requireCatalogueIngredientEditor(
  req: AuthenticatedRequest,
  res: Response<ApiErrorResponse>,
  next: NextFunction,
): void {
  if (!req.auth) {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required.',
      },
    });
    return;
  }

  if (!isCatalogueIngredientEditor(req.auth.user.id)) {
    res.status(403).json({
      error: {
        code: 'FORBIDDEN',
        message: 'Ingredient catalogue editing is restricted to approved contributors.',
      },
    });
    return;
  }

  next();
}
