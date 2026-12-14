import cors from 'cors';
import express from 'express';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { healthRouter } from './routes/health.js';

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
  app.use(express.json());

  app.use('/api', healthRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
