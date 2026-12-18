import cors from 'cors';
import express from 'express';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { authRouter } from './routes/auth.js';
import { catalogueRouter } from './routes/catalogue.js';
import { healthRouter } from './routes/health.js';
import { integrationsRouter } from './routes/integrations.js';
import { ingredientIdentityRouter } from './routes/ingredientIdentity.js';
import { datasetImportsRouter } from './routes/datasetImports.js';

export interface AppConfig {
  corsOrigin?: string;
}

/**
 * Builds and configures the Express application without starting the HTTP server.
 */
export function createApp(config: AppConfig = {}) {
  const app = express();

  app.use(
    cors({
      origin: config.corsOrigin ?? 'http://localhost:5173',
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', healthRouter);
  app.use('/api', authRouter);
  app.use('/api', catalogueRouter);
  app.use('/api', ingredientIdentityRouter);
  app.use('/api', integrationsRouter);
  app.use('/api', datasetImportsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
