import type { BackendHealth } from '../types/care';

/**
 * Checks whether the Express backend is reachable and healthy.
 */
export async function fetchBackendHealth(): Promise<BackendHealth> {
  const response = await fetch('/api/health');
  if (!response.ok) {
    throw new Error(`Backend responded with status ${response.status}`);
  }
  return (await response.json()) as BackendHealth;
}
