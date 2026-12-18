import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createApp } from './app.js';
import { createCatalogueAdminClient } from './integrations/catalogueAdminClient.js';
import { startDatasetImportWorker } from './services/datasetImportService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load environment variables from the project root .env file if present.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const port = Number(process.env.PORT || 4000);
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';

const app = createApp({ corsOrigin });
const importDirectory = process.env.CARE_DATASET_IMPORT_DIRECTORY?.trim();
let stopDatasetImportWorker: (() => void) | null = null;
if (
  importDirectory &&
  process.env.SUPABASE_URL?.trim() &&
  process.env.SUPABASE_SECRET_KEY?.trim()
) {
  stopDatasetImportWorker = startDatasetImportWorker(
    createCatalogueAdminClient(),
    importDirectory,
  );
}

const server = app.listen(port, () => {
  console.log(`CARE backend listening on http://localhost:${port}`);
});

function shutdown(): void {
  stopDatasetImportWorker?.();
  server.close();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
