import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load environment variables from the project root .env file if present.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const port = Number(process.env.PORT || 4000);
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';

const app = createApp({ corsOrigin });

app.listen(port, () => {
  console.log(`CARE backend listening on http://localhost:${port}`);
});
