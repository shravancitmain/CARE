import type {
  ExternalField,
  ExternalFieldState,
  ExternalSourceConnector,
  ExternalSourceMetadata,
  ExternalProductSearchRecord,
  ExternalProductResponse,
} from '../types/externalProduct.js';
import { isValidBarcode } from '../services/barcodeValidation.js';

const API_BASE_URL = 'https://world.openbeautyfacts.org';
const SOURCE_NAME = 'Open Beauty Facts';
const API_VERSION = 'v3.6';
const MAX_RESPONSE_BYTES = 512_000;
const MAX_PENDING_REQUESTS = 30;
const MIN_REQUEST_INTERVAL_MS = 4_100;
const SEARCH_PAGE_SIZE = 20;
const PRODUCT_FIELDS = [
  'code',
  'product_name',
  'brands',
  'ingredients_text',
  'quantity',
  'packaging',
  'categories_tags',
  'countries_tags',
].join(',');
const SOURCE_METADATA: ExternalSourceMetadata = {
  code: 'open_beauty_facts',
  name: SOURCE_NAME,
  baseUrl: API_BASE_URL,
};

let requestQueue: Promise<void> = Promise.resolve();
let nextRequestAt = 0;
let pendingRequests = 0;

export class ExternalSourceError extends Error {
  constructor(
    public readonly code:
      | 'INVALID_BARCODE'
      | 'SOURCE_UNAVAILABLE'
      | 'SOURCE_TIMEOUT'
      | 'SOURCE_RATE_LIMITED'
      | 'SOURCE_CONFIGURATION'
      | 'SOURCE_REJECTED'
      | 'MALFORMED_RESPONSE'
      | 'RESPONSE_TOO_LARGE',
    message: string,
    public readonly rawResponse?: unknown,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ExternalSourceError';
  }
}

function field<T>(state: ExternalFieldState, value: T | null): ExternalField<T> {
  return { state, value, verification: 'unverified' };
}

function readString(
  object: Record<string, unknown>,
  keys: string[],
  maxLength: number,
  preserveWhitespace = false,
): ExternalField<string> {
  let observedState: ExternalFieldState = 'absent';
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) continue;
    const value = object[key];
    if (typeof value === 'string' && value.trim()) {
      const trimmed = value.trim();
      if (value.length <= maxLength) {
        return field('present', preserveWhitespace ? value : trimmed);
      }
      observedState = 'malformed';
      continue;
    }
    if (value === null || value === '' || (typeof value === 'string' && !value.trim())) {
      observedState = 'empty';
    } else {
      observedState = 'malformed';
    }
  }
  return field<string>(observedState, null);
}

function readStringList(
  object: Record<string, unknown>,
  keys: string[],
): ExternalField<string[]> {
  let observedState: ExternalFieldState = 'absent';
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) continue;
    const value = object[key];
    if (typeof value === 'string') {
      const values = value
        .split(/[;,]/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (values.length && values.length <= 100 && values.every((item) => item.length <= 256)) {
        return field('present', values);
      }
      if (values.length) {
        observedState = 'malformed';
        continue;
      }
      observedState = 'empty';
      continue;
    }
    if (value === null || value === '') {
      observedState = 'empty';
      continue;
    }
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      observedState = 'malformed';
      continue;
    }
    const values = value.map((item) => item.trim()).filter(Boolean);
    if (values.length && values.length <= 100 && values.every((item) => item.length <= 256)) {
      return field('present', values);
    }
    if (values.length) {
      observedState = 'malformed';
      continue;
    }
    observedState = 'empty';
  }
  return field<string[]>(observedState, null);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function productUrl(barcode: string): string {
  return `${API_BASE_URL}/product/${encodeURIComponent(barcode)}`;
}

function notFoundResponse(
  requestedBarcode: string,
  rawResponse: unknown,
  retrievedAt: string,
): ExternalProductResponse {
  return {
    source: SOURCE_METADATA,
    requestedBarcode,
    retrievedAt,
    productFound: false,
    externalRecordId: field<string>('absent', null),
    returnedBarcode: field<string>('absent', null),
    productName: field<string>('absent', null),
    brand: field<string>('absent', null),
    ingredientText: field<string>('absent', null),
    quantity: field<string>('absent', null),
    packaging: field<string>('absent', null),
    categories: field<string[]>('absent', null),
    countries: field<string[]>('absent', null),
    sourceUrl: productUrl(requestedBarcode),
    rawResponse,
  };
}

export function normalizeOpenBeautyFactsResponse(
  requestedBarcode: string,
  rawResponse: unknown,
  retrievedAt = new Date().toISOString(),
): ExternalProductResponse {
  const envelope = asObject(rawResponse);
  if (!envelope || typeof envelope.status !== 'string') {
    throw new ExternalSourceError(
      'MALFORMED_RESPONSE',
      'Open Beauty Facts returned an unexpected response.',
      rawResponse,
    );
  }

  const result = asObject(envelope.result);
  const product = asObject(envelope.product);
  if (
    envelope.status === 'failure' &&
    !product &&
    result?.id === 'product_not_found'
  ) {
    return notFoundResponse(requestedBarcode, rawResponse, retrievedAt);
  }
  if (!['success', 'success_with_warnings', 'success_with_errors'].includes(envelope.status)) {
    throw new ExternalSourceError(
      'SOURCE_REJECTED',
      'Open Beauty Facts could not retrieve this product.',
      rawResponse,
    );
  }
  if (!product) {
    throw new ExternalSourceError(
      'MALFORMED_RESPONSE',
      'Open Beauty Facts returned an invalid product record.',
      rawResponse,
    );
  }
  const record = product;
  const externalRecordId = readString(record, ['_id', 'id', 'code'], 256);
  const productBarcode = readString(record, ['code'], 64);
  const returnedBarcode =
    productBarcode.state === 'absent' ? readString(envelope, ['code'], 64) : productBarcode;
  const sourceRecordId =
    returnedBarcode.value ?? externalRecordId.value ?? requestedBarcode;

  return {
    source: SOURCE_METADATA,
    requestedBarcode,
    retrievedAt,
    productFound: true,
    externalRecordId,
    returnedBarcode,
    productName: readString(record, ['product_name'], 250),
    brand: readString(record, ['brands'], 250),
    ingredientText: readString(record, ['ingredients_text'], 20000, true),
    quantity: readString(record, ['quantity'], 120),
    packaging: readString(record, ['packaging'], 1000),
    categories: readStringList(record, ['categories_tags', 'categories']),
    countries: readStringList(record, ['countries_tags', 'countries']),
    sourceUrl: productUrl(sourceRecordId),
    rawResponse,
  };
}

export interface OpenBeautyFactsConfig {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  contactEmail?: string;
  minimumRequestIntervalMs?: number;
}

function getUserAgent(contactEmail: string | undefined): string {
  const email = contactEmail?.trim() || process.env.OPEN_BEAUTY_FACTS_CONTACT_EMAIL?.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ExternalSourceError(
      'SOURCE_CONFIGURATION',
      'Configure a valid OPEN_BEAUTY_FACTS_CONTACT_EMAIL before using Open Beauty Facts.',
    );
  }
  return `CARE/0.1.0 (${email})`;
}

function scheduleRequest<T>(
  action: () => Promise<T>,
  minimumIntervalMs: number,
): Promise<T> {
  if (pendingRequests >= MAX_PENDING_REQUESTS) {
    return Promise.reject(
      new ExternalSourceError(
        'SOURCE_RATE_LIMITED',
        'Open Beauty Facts lookup capacity is temporarily full. Try again shortly.',
      ),
    );
  }

  pendingRequests += 1;
  const scheduled = requestQueue.then(async () => {
    const waitMs = Math.max(0, nextRequestAt - Date.now());
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }

    try {
      return await action();
    } finally {
      nextRequestAt = Date.now() + minimumIntervalMs;
      pendingRequests -= 1;
    }
  });
  requestQueue = scheduled.then(
    () => undefined,
    () => undefined,
  );
  return scheduled;
}

async function readResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new ExternalSourceError(
      'RESPONSE_TOO_LARGE',
      'Open Beauty Facts returned a response that was too large to process.',
    );
  }

  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new ExternalSourceError(
          'RESPONSE_TOO_LARGE',
          'Open Beauty Facts returned a response that was too large to process.',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ExternalSourceError(
      'MALFORMED_RESPONSE',
      'Open Beauty Facts returned invalid text encoding.',
    );
  }
}

function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const timestamp = Date.parse(header);
  return Number.isNaN(timestamp) ? undefined : Math.max(0, timestamp - Date.now());
}

export function createOpenBeautyFactsConnector(
  config: OpenBeautyFactsConfig = {},
): ExternalSourceConnector {
  return {
    source: SOURCE_METADATA,
    lookupByBarcode: (barcode, options) =>
      fetchOpenBeautyFactsProduct(barcode, { ...config, ...options }),
    searchProducts: (query, options) =>
      searchOpenBeautyFactsProducts(query, { ...config, ...options }),
  };
}

export async function fetchOpenBeautyFactsProduct(
  barcode: string,
  config: OpenBeautyFactsConfig = {},
): Promise<ExternalProductResponse> {
  if (!isValidBarcode(barcode)) {
    throw new ExternalSourceError('INVALID_BARCODE', 'Enter a valid product barcode.');
  }

  const userAgent = getUserAgent(config.contactEmail);
  const fetchImpl = config.fetchImpl ?? fetch;
  const fields = encodeURIComponent(PRODUCT_FIELDS);
  const url = `${API_BASE_URL}/api/${API_VERSION}/product/${encodeURIComponent(barcode)}.json?fields=${fields}`;

  return scheduleRequest(async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 8000);

    try {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': userAgent,
          },
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) {
          throw new ExternalSourceError('SOURCE_TIMEOUT', 'Open Beauty Facts lookup timed out.');
        }
        throw new ExternalSourceError(
          'SOURCE_UNAVAILABLE',
          'Open Beauty Facts is unavailable right now.',
        );
      }

      let responseText: string;
      try {
        responseText = await readResponseText(response, MAX_RESPONSE_BYTES);
      } catch (error) {
        if (error instanceof ExternalSourceError) throw error;
        if (controller.signal.aborted) {
          throw new ExternalSourceError('SOURCE_TIMEOUT', 'Open Beauty Facts lookup timed out.');
        }
        throw new ExternalSourceError(
          'SOURCE_UNAVAILABLE',
          'Open Beauty Facts is unavailable right now.',
        );
      }

      let parsedResponse: unknown;
      try {
        parsedResponse = responseText ? JSON.parse(responseText) : null;
      } catch {
        parsedResponse = undefined;
      }
      const rawResponse =
        parsedResponse === undefined
          ? { httpStatus: response.status, body: responseText }
          : parsedResponse;
      const retrievedAt = new Date().toISOString();

      if (response.status === 429) {
        throw new ExternalSourceError(
          'SOURCE_RATE_LIMITED',
          'Open Beauty Facts rate limit was reached.',
          rawResponse,
          retryAfterMs(response.headers.get('retry-after')),
        );
      }
      if (response.status >= 500) {
        throw new ExternalSourceError(
          'SOURCE_UNAVAILABLE',
          `Open Beauty Facts returned HTTP ${response.status}.`,
          rawResponse,
        );
      }
      if (response.status === 404) {
        return notFoundResponse(barcode, rawResponse, retrievedAt);
      }
      if (!response.ok) {
        throw new ExternalSourceError(
          'SOURCE_REJECTED',
          `Open Beauty Facts rejected the lookup (HTTP ${response.status}).`,
          rawResponse,
        );
      }
      if (parsedResponse === undefined || parsedResponse === null) {
        throw new ExternalSourceError(
          'MALFORMED_RESPONSE',
          'Open Beauty Facts returned malformed JSON.',
          rawResponse,
        );
      }

      return normalizeOpenBeautyFactsResponse(barcode, rawResponse, retrievedAt);
    } finally {
      clearTimeout(timeout);
    }
  }, config.minimumRequestIntervalMs ?? MIN_REQUEST_INTERVAL_MS);
}

export async function searchOpenBeautyFactsProducts(
  query: string,
  config: OpenBeautyFactsConfig = {},
): Promise<ExternalProductSearchRecord[]> {
  const searchTerms = query.trim();
  if (searchTerms.length < 2 || searchTerms.length > 120) {
    throw new ExternalSourceError(
      'SOURCE_REJECTED',
      'Search text must be between 2 and 120 characters.',
    );
  }

  const userAgent = getUserAgent(config.contactEmail);
  // Open Beauty Facts documents search through its CGI route; v3 search is not implemented.
  const url = new URL(`${API_BASE_URL}/cgi/search.pl`);
  url.searchParams.set('search_terms', searchTerms);
  url.searchParams.set('search_simple', '1');
  url.searchParams.set('action', 'process');
  url.searchParams.set('json', '1');
  url.searchParams.set('page_size', String(SEARCH_PAGE_SIZE));
  url.searchParams.set('fields', PRODUCT_FIELDS);
  const fetchImpl = config.fetchImpl ?? fetch;
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const body = await scheduleRequest(async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 8000);
        let response: Response;
        try {
          response = await fetchImpl(url.toString(), {
            headers: {
              Accept: 'application/json',
              'User-Agent': userAgent,
            },
            signal: controller.signal,
          });
        } catch {
          if (controller.signal.aborted) {
            throw new ExternalSourceError('SOURCE_TIMEOUT', 'Open Beauty Facts search timed out.');
          }
          throw new ExternalSourceError(
            'SOURCE_UNAVAILABLE',
            'Open Beauty Facts search is unavailable right now.',
          );
        }

        try {
          const responseText = await readResponseText(response, MAX_RESPONSE_BYTES);
          if (response.status === 429) {
            throw new ExternalSourceError(
              'SOURCE_RATE_LIMITED',
              'Open Beauty Facts rate limit was reached.',
              undefined,
              retryAfterMs(response.headers.get('retry-after')),
            );
          }
          if (response.status >= 500) {
            throw new ExternalSourceError(
              'SOURCE_UNAVAILABLE',
              `Open Beauty Facts returned HTTP ${response.status}.`,
            );
          }
          if (!response.ok) {
            throw new ExternalSourceError(
              'SOURCE_REJECTED',
              `Open Beauty Facts rejected the search (HTTP ${response.status}).`,
            );
          }
          try {
            return JSON.parse(responseText) as unknown;
          } catch {
            throw new ExternalSourceError(
              'MALFORMED_RESPONSE',
              'Open Beauty Facts returned malformed search data.',
            );
          }
        } finally {
          clearTimeout(timeout);
        }
      }, config.minimumRequestIntervalMs ?? MIN_REQUEST_INTERVAL_MS);

      const envelope = asObject(body);
      if (!envelope || !Array.isArray(envelope.products)) {
        throw new ExternalSourceError(
          'MALFORMED_RESPONSE',
          'Open Beauty Facts returned an invalid search response.',
          body,
        );
      }

      const retrievedAt = new Date().toISOString();
      const searchUrl = `${API_BASE_URL}/cgi/search.pl?search_terms=${encodeURIComponent(searchTerms)}`;
      return envelope.products.slice(0, SEARCH_PAGE_SIZE).map((item) => {
        const product = asObject(item);
        if (!product) {
          throw new ExternalSourceError(
            'MALFORMED_RESPONSE',
            'Open Beauty Facts returned an invalid product in search results.',
            item,
          );
        }
        const barcode = readString(product, ['code'], 64);
        const normalized = normalizeOpenBeautyFactsResponse(
          barcode.value ?? '',
          { status: 'success', product },
          retrievedAt,
        );
        return {
          source: SOURCE_METADATA,
          externalRecordId:
            normalized.externalRecordId.state === 'present'
              ? normalized.externalRecordId.value
              : null,
          barcode: barcode.state === 'present' ? barcode.value : null,
          productName:
            normalized.productName.state === 'present' ? normalized.productName.value : null,
          brand: normalized.brand.state === 'present' ? normalized.brand.value : null,
          ingredientText:
            normalized.ingredientText.state === 'present'
              ? normalized.ingredientText.value
              : null,
          quantity: normalized.quantity.state === 'present' ? normalized.quantity.value : null,
          packaging:
            normalized.packaging.state === 'present' ? normalized.packaging.value : null,
          categories:
            normalized.categories.state === 'present' ? normalized.categories.value : null,
          countries:
            normalized.countries.state === 'present' ? normalized.countries.value : null,
          sourceUrl: barcode.value ? normalized.sourceUrl : searchUrl,
          retrievedAt,
          rawResponse: product,
        };
      });
    } catch (error) {
      const retryable =
        error instanceof ExternalSourceError &&
        (error.code === 'SOURCE_UNAVAILABLE' ||
          error.code === 'SOURCE_TIMEOUT' ||
          error.code === 'SOURCE_RATE_LIMITED');
      if (!retryable || attempt === maxAttempts) throw error;
      if (
        error instanceof ExternalSourceError &&
        error.code === 'SOURCE_RATE_LIMITED' &&
        error.retryAfterMs !== undefined &&
        error.retryAfterMs > 30_000
      ) {
        throw error;
      }
      const delayMs =
        error instanceof ExternalSourceError && error.retryAfterMs !== undefined
          ? error.retryAfterMs
          : Math.min(1000 * 2 ** (attempt - 1), 4000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw new ExternalSourceError(
    'SOURCE_UNAVAILABLE',
    'Open Beauty Facts search is unavailable right now.',
  );
}
