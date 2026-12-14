import type { HealthResponse } from '../types/api.js';

/**
 * Returns the current operational status of the CARE backend service.
 */
export function getHealthStatus(): HealthResponse {
  return {
    status: 'ok',
    service: 'care-backend',
    timestamp: new Date().toISOString(),
  };
}
