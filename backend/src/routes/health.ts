import { Router } from 'express';
import { testSupabaseConnection } from '../integrations/supabaseClient.js';
import { getHealthStatus } from '../services/healthService.js';

export const healthRouter = Router();

healthRouter.get('/health', (_req, res) => {
  res.json(getHealthStatus());
});

healthRouter.get('/health/supabase', async (_req, res, next) => {
  try {
    const result = await testSupabaseConnection();
    res.status(result.connected ? 200 : 503).json(result);
  } catch (err) {
    next(err);
  }
});
