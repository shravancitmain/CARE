import type {
  ExternalProductDiscoveryConnector,
  ExternalProductSearchRecord,
  ExternalSourceMetadata,
} from '../types/externalProduct.js';

export function createPublicApiDiscoveryConnector(
  source: ExternalSourceMetadata,
  searchProducts: (
    query: string,
    options?: { timeoutMs?: number },
  ) => Promise<ExternalProductSearchRecord[]>,
): ExternalProductDiscoveryConnector {
  return {
    source,
    access: 'public_api',
    authorizationReference: null,
    searchProducts,
  };
}

export function createAuthorizedManufacturerConnector(
  source: ExternalSourceMetadata,
  searchProducts: (
    query: string,
    options?: { timeoutMs?: number },
  ) => Promise<ExternalProductSearchRecord[]>,
  permissionReference: string,
): ExternalProductDiscoveryConnector {
  const reference = permissionReference.trim();
  if (!reference || reference.length > 200) {
    throw new Error('A verified manufacturer permission reference is required.');
  }
  return {
    source,
    access: 'manufacturer_authorized',
    authorizationReference: reference,
    searchProducts,
  };
}
