import type { NextFunction, Request, Response } from 'express';
import type { ApiErrorResponse } from '../types/api.js';

/**
 * Handles requests to unknown API routes with a structured 404 response.
 */
export function notFoundHandler(req: Request, res: Response<ApiErrorResponse>): void {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} not found`,
    },
  });
}

/**
 * Catches unhandled errors thrown in route handlers and returns safe JSON.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response<ApiErrorResponse>,
  _next: NextFunction,
): void {
  const message = err instanceof Error ? err.message : 'Unexpected internal error';
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message,
    },
  });
}
