import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ExternalSourceError,
  createOpenBeautyFactsConnector,
  fetchOpenBeautyFactsProduct,
  normalizeOpenBeautyFactsResponse,
} from '../integrations/openBeautyFacts.js';
import { createPublicApiDiscoveryConnector } from '../integrations/productDiscovery.js';
import {
  CosIngOfficialImportError,
  fetchOfficialCosIngExports,
} from '../integrations/cosingOfficialImport.js';
import { isValidBarcode } from '../services/barcodeValidation.js';
import {
  dispatchLookupToN8n,
  N8nDispatchError,
  type N8nCallbackPayload,
  type N8nClientConfig,
} from '../integrations/n8nClient.js';
import { createCatalogueAdminClient } from '../integrations/catalogueAdminClient.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  isCatalogueIngredientEditor,
  requireCatalogueIngredientEditor,
} from '../middleware/catalogueContributorMiddleware.js';
import {
  createCatalogueEnrichmentRateLimiter,
  limitExternalProductLookup,
} from '../middleware/catalogueEnrichmentRateLimitMiddleware.js';
import {
  buildExternalLookupResult,
  findExactBarcodeVersionMatch,
  persistExternalLookupResult,
  toExternalLookupPayload,
  updateExternalLookupResultPayload,
  type ExternalJob,
} from '../services/externalProductService.js';
import { searchExternalProductSources } from '../services/externalProductDiscoveryService.js';
import { enrichProductVersionIngredients } from '../services/ingredientEnrichmentService.js';
import {
  persistIngredientReferenceImport,
  previewOfficialCosIngIngredientImport,
  previewIngredientReferenceImport,
} from '../services/ingredientReferenceImportService.js';
import { IngredientReferenceMatchError } from '../services/ingredientReferenceMatcher.js';
import { IngredientReferenceImportInputError } from '../services/ingredientReferenceImportParser.js';
import {
  getIngredientReferenceSource,
  listIngredientReferenceSources,
} from '../integrations/ingredientSources/index.js';
import type { ApiErrorResponse } from '../types/api.js';
import type { ExternalLookupResult } from '../types/externalProduct.js';
import type {
  ExternalProductDiscoveryConnector,
  ExternalSourceConnector,
} from '../types/externalProduct.js';

interface IntegrationJobRecord extends ExternalJob {
  user_id: string;
  status: string;
  attempt_count: number;
  result_payload: Record<string, unknown> | null;
  retrieval_path: ExternalLookupResult['retrievalPath'] | null;
}

export interface IntegrationRouteDependencies {
  createAdminClient?: () => SupabaseClient;
  dispatchN8n?: typeof dispatchLookupToN8n;
  sourceConnector?: ExternalSourceConnector;
  productSearchConnectors?: ExternalProductDiscoveryConnector[];
  fetchOpenBeautyFacts?: typeof fetchOpenBeautyFactsProduct;
  fetchCosIngExports?: typeof fetchOfficialCosIngExports;
  n8nConfig?: N8nClientConfig;
  sleep?: (milliseconds: number) => Promise<void>;
}

const limitOfficialCosIngImport = createCatalogueEnrichmentRateLimiter({
  maxRequests: 2,
  windowMs: 5 * 60_000,
  errorCode: 'REFERENCE_IMPORT_RATE_LIMITED',
  errorMessage: 'Official ingredient reference imports are temporarily rate limited.',
});

function sendError(
  res: Response<ApiErrorResponse>,
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): void {
  res.status(status).json({ error: { code, message }, ...details });
}

function logCosIngPreviewFailure(error: unknown): void {
  if (error instanceof IngredientReferenceMatchError) {
    console.error('CosIng official preview matching failed', {
      operation: error.operation,
      diagnosticCode: error.diagnosticCode,
      httpStatus: error.httpStatus,
      errorType: error.errorType,
    });
    return;
  }
  if (error instanceof CosIngOfficialImportError) {
    console.error('CosIng official preview source processing failed', {
      diagnosticCode: error.code,
      errorType: error.name,
    });
    return;
  }
  if (error instanceof IngredientReferenceImportInputError) {
    console.error('CosIng official preview parsing failed', {
      diagnosticCode: error.code,
      field: error.field,
      errorType: error.name,
    });
    return;
  }
  console.error('CosIng official preview failed', {
    stage: 'unknown',
    errorType: error instanceof Error ? error.name : 'UnknownError',
  });
}

function parseCallback(value: unknown): N8nCallbackPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (
    typeof body.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      body.requestId,
    ) ||
    body.source !== 'open_beauty_facts' ||
    typeof body.barcode !== 'string' ||
    !isValidBarcode(body.barcode) ||
    typeof body.retrievedAt !== 'string' ||
    Number.isNaN(Date.parse(body.retrievedAt)) ||
    !Object.prototype.hasOwnProperty.call(body, 'rawResponse')
  ) {
    return null;
  }
  return body as unknown as N8nCallbackPayload;
}

function callbackSecretValid(received: string | undefined, expected: string | undefined): boolean {
  if (!received || !expected) return false;
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}

function failurePayload(error: unknown): Record<string, unknown> | null {
  return error instanceof ExternalSourceError && error.rawResponse !== undefined
    ? { rawResponse: error.rawResponse }
    : null;
}

async function updateJobFailure(
  adminClient: SupabaseClient,
  requestId: string,
  code: string,
  message: string,
  attemptCount: number,
  resultPayload: Record<string, unknown> | null = null,
): Promise<void> {
  const { error } = await adminClient
    .from('external_data_jobs')
    .update({
      status: 'failed',
      error_code: code,
      error_message: message,
      attempt_count: attemptCount,
      result_payload: resultPayload,
      completed_at: new Date().toISOString(),
    })
    .eq('request_id', requestId)
    .in('status', ['pending', 'processing']);
  if (error) throw error;
}

async function markJobProcessing(
  adminClient: SupabaseClient,
  requestId: string,
  path: ExternalLookupResult['retrievalPath'],
  attempts: number,
): Promise<void> {
  const { error } = await adminClient
    .from('external_data_jobs')
    .update({
      status: 'processing',
      attempt_count: attempts,
      retrieval_path: path,
    })
    .eq('request_id', requestId)
    .in('status', ['pending', 'processing']);
  if (error) throw error;
}

async function loadJobByRequestId(
  adminClient: SupabaseClient,
  requestId: string,
): Promise<IntegrationJobRecord | null> {
  const { data, error } = await adminClient
    .from('external_data_jobs')
    .select('id, request_id, user_id, barcode, source, status, attempt_count, result_payload, retrieval_path')
    .eq('request_id', requestId)
    .maybeSingle();
  if (error) throw error;
  return (data as IntegrationJobRecord | null) ?? null;
}

async function sendStoredJobResult(
  adminClient: SupabaseClient,
  jobId: string,
  requestId: string,
  res: Response,
): Promise<boolean> {
  const job = await loadJobByRequestId(adminClient, requestId);
  if (
    !job ||
    (job.status !== 'completed' && job.status !== 'needs_review') ||
    !job.result_payload
  ) {
    return false;
  }
  const fallbackReason = job.result_payload.fallbackReason;
  res.status(200).json({
    jobId,
    requestId,
    status: job.status,
    retrievalPath: job.retrieval_path ?? 'n8n',
    fallbackReason:
      fallbackReason === 'n8n_unavailable' || fallbackReason === 'n8n_not_configured'
        ? fallbackReason
        : null,
    result: job.result_payload,
  });
  return true;
}

export async function processExternalResponse(
  adminClient: SupabaseClient,
  job: IntegrationJobRecord,
  rawResponse: unknown,
  retrievedAt: string,
  path: ExternalLookupResult['retrievalPath'],
  fallbackReason: ExternalLookupResult['fallbackReason'],
): Promise<{ result: ExternalLookupResult; jobStatus: string; duplicate: boolean }> {
  const canWriteSharedIngredients = isCatalogueIngredientEditor(job.user_id);
  const external = normalizeOpenBeautyFactsResponse(job.barcode, rawResponse, retrievedAt);
  const result = await buildExternalLookupResult(
    adminClient,
    external,
    path,
    fallbackReason,
    canWriteSharedIngredients ? job.user_id : undefined,
  );
  const exactMatch = findExactBarcodeVersionMatch(result);
  const ingredientTextPresent = external.ingredientText.state === 'present';
  let shouldEnrich = false;
  if (ingredientTextPresent) {
    const ingredientTextConflict = exactMatch?.versionId
      ? result.sourceConflicts.some(
          (conflict) =>
            conflict.productVersionId === exactMatch.versionId &&
            conflict.field === 'ingredient_text',
        )
      : false;
    if (
      !exactMatch?.versionId ||
      !exactMatch.candidate ||
      result.matching.conflictingBarcodeMappings ||
      result.matching.duplicateProducts
    ) {
      result.ingredientEnrichmentError = 'EXACT_VERSION_MATCH_REQUIRED';
    } else if (exactMatch.candidate.ingredientTextMatches === false || ingredientTextConflict) {
      result.ingredientEnrichmentError = 'FORMULATION_MISMATCH_REQUIRES_REVIEW';
    } else if (exactMatch.candidate.ingredientTextMatches !== true) {
      result.ingredientEnrichmentError = 'FORMULATION_MATCH_NOT_VERIFIED_REQUIRES_REVIEW';
    } else if (!canWriteSharedIngredients) {
      result.ingredientEnrichmentError = 'CATALOGUE_CONTRIBUTOR_REVIEW_REQUIRED';
    } else {
      shouldEnrich = true;
    }

    if (!shouldEnrich && result.evidenceStatus !== 'Conflicting') {
      result.evidenceStatus = 'Needs review';
    }
  }

  const completion = await persistExternalLookupResult(adminClient, job, result);
  if (completion.duplicate) {
    return { result, jobStatus: completion.status, duplicate: true };
  }

  if (shouldEnrich && exactMatch?.versionId && external.ingredientText.state === 'present') {
    try {
      result.ingredientEnrichment = await enrichProductVersionIngredients(
        adminClient,
        exactMatch.versionId,
        job.user_id,
        external.ingredientText.value,
        false,
      );
    } catch (error) {
      result.ingredientEnrichmentError =
        error && typeof error === 'object' && 'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : 'INGREDIENT_ENRICHMENT_FAILED';
    }
  }
  await updateExternalLookupResultPayload(adminClient, job, result);
  return { result, jobStatus: completion.status, duplicate: completion.duplicate };
}

async function fetchSourceWithRetry(
  barcode: string,
  fetchSource: typeof fetchOpenBeautyFactsProduct,
  onAttempt: (attempt: number) => Promise<void>,
  sleep: (milliseconds: number) => Promise<void>,
) {
  const maxAttempts = 3;
  const configuredTimeout = Number(process.env.EXTERNAL_SOURCE_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 8000;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await onAttempt(attempt);
    try {
      return await fetchSource(barcode, {
        timeoutMs,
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
      await sleep(delayMs);
    }
  }
  throw new ExternalSourceError('SOURCE_UNAVAILABLE', 'Open Beauty Facts is unavailable right now.');
}

export function createIntegrationsRouter(
  dependencies: IntegrationRouteDependencies = {},
  authMiddleware = requireAuth,
) {
  const router = Router();
  const createAdminClient = dependencies.createAdminClient ?? createCatalogueAdminClient;
  const dispatchN8n = dependencies.dispatchN8n ?? dispatchLookupToN8n;
  const connector = dependencies.sourceConnector ?? createOpenBeautyFactsConnector();
  const productSearchConnectors = dependencies.productSearchConnectors ??
    (connector.searchProducts
      ? [
          createPublicApiDiscoveryConnector(
            connector.source,
            connector.searchProducts.bind(connector),
          ),
        ]
      : []);
  const fetchSource =
    dependencies.fetchOpenBeautyFacts ?? connector.lookupByBarcode.bind(connector);
  const sleep =
    dependencies.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));

  router.get(
    '/integrations/product-search',
    authMiddleware,
    async (req: AuthenticatedRequest, res: Response) => {
      const query = req.query.q;
      const sourceCode = req.query.source;
      if (typeof query !== 'string' || query.trim().length < 2 || query.length > 120) {
        sendError(res, 400, 'INVALID_QUERY', 'Search text must be between 2 and 120 characters.');
        return;
      }
      if (sourceCode !== undefined && typeof sourceCode !== 'string') {
        sendError(res, 400, 'INVALID_SOURCE', 'Choose a supported product data source.');
        return;
      }

      const connectors =
        typeof sourceCode === 'string'
          ? productSearchConnectors.filter((item) => item.source.code === sourceCode)
          : productSearchConnectors;
      if (!connectors.length) {
        sendError(res, 400, 'INVALID_SOURCE', 'Choose a supported product data source.');
        return;
      }

      try {
        const result = await searchExternalProductSources(
          req.auth!.supabase,
          query.trim(),
          connectors,
        );
        if (!result.candidates.length && result.sourceErrors.length === connectors.length) {
          sendError(
            res,
            503,
            'PRODUCT_SEARCH_FAILED',
            'Unable to search the selected product sources right now.',
            { sourceErrors: result.sourceErrors },
          );
          return;
        }
        res.json(result);
      } catch {
        sendError(res, 500, 'PRODUCT_SEARCH_FAILED', 'Unable to search product sources right now.');
      }
    },
  );

  router.get('/integrations/ingredient-sources', authMiddleware, (_req, res) => {
    res.json({ sources: listIngredientReferenceSources() });
  });

  router.get(
    '/integrations/ingredient-sources/:source',
    authMiddleware,
    (req, res) => {
      const source = getIngredientReferenceSource(req.params.source);
      if (!source) {
        sendError(res, 404, 'INGREDIENT_SOURCE_NOT_FOUND', 'Ingredient reference source was not found.');
        return;
      }
      res.json({ source });
    },
  );

  router.post(
    '/integrations/ingredient-reference-imports/preview',
    authMiddleware,
    requireCatalogueIngredientEditor,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      try {
        const { preview } = await previewIngredientReferenceImport(
          req.auth.supabase,
          req.body,
        );
        res.json({ preview });
      } catch (error) {
        if (error instanceof IngredientReferenceImportInputError) {
          sendError(res, 400, error.code, 'Ingredient reference import input is invalid.', {
            field: error.field,
          });
          return;
        }
        sendError(
          res,
          503,
          'REFERENCE_IMPORT_PREVIEW_UNAVAILABLE',
          'Unable to prepare an ingredient reference import preview.',
        );
      }
    },
  );

  router.post(
    '/integrations/ingredient-reference-imports',
    authMiddleware,
    requireCatalogueIngredientEditor,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      try {
        const { request, preview } = await previewIngredientReferenceImport(
          req.auth.supabase,
          req.body,
        );
        const adminClient = createAdminClient();
        const summary = await persistIngredientReferenceImport(
          adminClient,
          req.auth.user.id,
          request,
          preview,
        );
        res.status(201).json({ summary });
      } catch (error) {
        if (error instanceof IngredientReferenceImportInputError) {
          sendError(res, 400, error.code, 'Ingredient reference import input is invalid.', {
            field: error.field,
          });
          return;
        }
        sendError(
          res,
          503,
          'REFERENCE_IMPORT_FAILED',
          'Unable to save the ingredient reference import.',
        );
      }
    },
  );

  router.post(
    '/integrations/ingredient-reference-imports/cosing-official/preview',
    authMiddleware,
    requireCatalogueIngredientEditor,
    limitOfficialCosIngImport,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      try {
        const result = await previewOfficialCosIngIngredientImport(
          req.auth.supabase,
          dependencies.fetchCosIngExports,
        );
        res.json({
          preview: result.preview,
          datasetVersion: result.datasetVersion,
          sourceFiles: result.sourceFiles,
        });
      } catch (error) {
        logCosIngPreviewFailure(error);
        if (error instanceof IngredientReferenceMatchError) {
          const message =
            error.diagnosticCode === 'MATCH_QUERY_TOO_LARGE' ||
            error.diagnosticCode === 'MATCH_QUERY_VALUE_TOO_LARGE'
              ? 'The matching request exceeded a safe size limit. No data was changed; retry after the backend issue is resolved.'
              : error.diagnosticCode === 'SOURCE_NOT_REGISTERED'
                ? 'CosIng is not registered in the ingredient reference database. Contact a catalogue administrator.'
                : 'CosIng exports were retrieved, but CARE could not read the ingredient reference database. Check database availability and permissions, then retry.';
          sendError(res, 503, 'REFERENCE_MATCHING_UNAVAILABLE', message);
          return;
        }
        if (error instanceof CosIngOfficialImportError) {
          sendError(res, 503, error.code, error.message);
          return;
        }
        if (error instanceof IngredientReferenceImportInputError) {
          sendError(res, 400, error.code, 'CosIng export format is invalid.', {
            field: error.field,
          });
          return;
        }
        sendError(
          res,
          503,
          'REFERENCE_IMPORT_PREVIEW_UNAVAILABLE',
          'Unable to prepare the official CosIng import preview.',
        );
      }
    },
  );

  router.post(
    '/integrations/ingredient-reference-imports/cosing-official',
    authMiddleware,
    requireCatalogueIngredientEditor,
    limitOfficialCosIngImport,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      const expectedFileSha256 =
        req.body && typeof req.body.fileSha256 === 'string' ? req.body.fileSha256 : '';
      if (!/^[0-9a-f]{64}$/i.test(expectedFileSha256)) {
        sendError(res, 400, 'INVALID_IMPORT_FINGERPRINT', 'Preview the CosIng data before importing.');
        return;
      }

      try {
        const result = await previewOfficialCosIngIngredientImport(
          req.auth.supabase,
          dependencies.fetchCosIngExports,
        );
        if (result.preview.fileSha256 !== expectedFileSha256.toLowerCase()) {
          sendError(
            res,
            409,
            'SOURCE_DATA_CHANGED',
            'The official CosIng exports changed after preview. Prepare a new preview before importing.',
          );
          return;
        }
        const summary = await persistIngredientReferenceImport(
          createAdminClient(),
          req.auth.user.id,
          result.request,
          result.preview,
        );
        res.status(201).json({
          summary,
          datasetVersion: result.datasetVersion,
          sourceFiles: result.sourceFiles,
        });
      } catch (error) {
        logCosIngPreviewFailure(error);
        if (error instanceof IngredientReferenceMatchError) {
          sendError(
            res,
            503,
            'REFERENCE_MATCHING_UNAVAILABLE',
            'CosIng exports were retrieved, but CARE could not read the ingredient reference database. No data was changed; check database availability and permissions, then retry.',
          );
          return;
        }
        if (error instanceof CosIngOfficialImportError) {
          sendError(res, 503, error.code, error.message);
          return;
        }
        if (error instanceof IngredientReferenceImportInputError) {
          sendError(res, 400, error.code, 'CosIng export format is invalid.', {
            field: error.field,
          });
          return;
        }
        sendError(
          res,
          503,
          'REFERENCE_IMPORT_FAILED',
          'Unable to save the official CosIng reference import.',
        );
      }
    },
  );

  router.post(
    '/integrations/product-lookup',
    authMiddleware,
    limitExternalProductLookup,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = req.body as Record<string, unknown> | null;
      const barcode = typeof body?.barcode === 'string' ? body.barcode.trim() : '';
      const source = body?.source;
      if (source !== 'open_beauty_facts') {
        sendError(res, 400, 'INVALID_SOURCE', 'Choose a supported product data source.');
        return;
      }
      if (!isValidBarcode(barcode)) {
        sendError(res, 400, 'INVALID_BARCODE', 'Enter a valid product barcode.');
        return;
      }
      const auth = req.auth;
      if (!auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }

      const requestId = randomUUID();
      let jobData: unknown;
      let insertError: unknown;
      try {
        const inserted = await auth.supabase
          .from('external_data_jobs')
          .insert({
            request_id: requestId,
            user_id: auth.user.id,
            barcode,
            source,
          })
          .select('id, request_id, user_id, barcode, source, status, attempt_count, result_payload, retrieval_path')
          .single();
        jobData = inserted.data;
        insertError = inserted.error;
      } catch {
        sendError(res, 500, 'JOB_CREATE_FAILED', 'Unable to start a product lookup right now.');
        return;
      }
      if (insertError || !jobData) {
        sendError(res, 500, 'JOB_CREATE_FAILED', 'Unable to start a product lookup right now.');
        return;
      }
      const job = jobData as IntegrationJobRecord;
      let adminClient: SupabaseClient;
      try {
        adminClient = createAdminClient();
      } catch {
        sendError(res, 503, 'CATALOGUE_ADMIN_UNAVAILABLE', 'External product lookup is not available.');
        return;
      }
      const webhookUrl = dependencies.n8nConfig?.webhookUrl ?? process.env.N8N_WEBHOOK_URL?.trim();
      const webhookSecret = dependencies.n8nConfig?.webhookSecret ?? process.env.N8N_WEBHOOK_SECRET?.trim();
      const callbackSecret = process.env.N8N_CALLBACK_SECRET?.trim();
      const developmentFallback = process.env.NODE_ENV !== 'production';

      if (webhookUrl && webhookSecret && callbackSecret) {
        let dispatch;
        try {
          dispatch = await dispatchN8n(
            {
              requestId,
              source,
              barcode,
              timestamp: new Date().toISOString(),
            },
            dependencies.n8nConfig,
          );
        } catch (error) {
          try {
            if (await sendStoredJobResult(adminClient, job.id, requestId, res)) return;
          } catch {
            sendError(res, 500, 'JOB_READ_FAILED', 'Unable to load the product lookup status.');
            return;
          }
          if (error instanceof N8nDispatchError && error.retryable && developmentFallback) {
            let sourceAttempts = 0;
            try {
              const external = await fetchSourceWithRetry(
                barcode,
                fetchSource,
                async (attempt) => {
                  sourceAttempts = attempt;
                  await markJobProcessing(
                    adminClient,
                    requestId,
                    'direct_open_beauty_facts_fallback',
                    error.attempts + attempt,
                  );
                },
                sleep,
              );
              const processed = await processExternalResponse(
                adminClient,
                job,
                external.rawResponse,
                external.retrievedAt,
                'direct_open_beauty_facts_fallback',
                'n8n_unavailable',
              );
              if (processed.duplicate) {
                try {
                  if (await sendStoredJobResult(adminClient, job.id, requestId, res)) return;
                } catch {
                  sendError(res, 500, 'JOB_READ_FAILED', 'Unable to load the product lookup status.');
                  return;
                }
              }
              res.status(200).json({
                jobId: job.id,
                requestId,
                status: processed.jobStatus,
                retrievalPath: 'direct_open_beauty_facts_fallback',
                fallbackReason: 'n8n_unavailable',
                result: toExternalLookupPayload(processed.result),
              });
              return;
            } catch (fallbackError) {
              const code =
                fallbackError instanceof ExternalSourceError
                  ? fallbackError.code
                  : 'DATABASE_WRITE_FAILED';
              const message =
                fallbackError instanceof ExternalSourceError
                  ? fallbackError.message
                  : 'Unable to save the external product result.';
              const fallbackMessage =
                `n8n was unavailable; direct Open Beauty Facts fallback failed: ${message}`;
              try {
                await updateJobFailure(
                  adminClient,
                  requestId,
                  code,
                  fallbackMessage,
                  error.attempts + sourceAttempts,
                  failurePayload(fallbackError),
                );
              } catch {
                sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
                return;
              }
              sendError(res, 502, code, fallbackMessage, {
                jobId: job.id,
                requestId,
                retrievalPath: 'direct_open_beauty_facts_fallback',
                fallbackReason: 'n8n_unavailable',
              });
              return;
            }
          }
          const failure =
            error instanceof N8nDispatchError
              ? error
              : new N8nDispatchError('N8N_UNAVAILABLE', 'n8n is unavailable right now.', false);
          try {
            await updateJobFailure(
              adminClient,
              requestId,
              failure.code,
              failure.message,
              failure.attempts,
            );
          } catch {
            sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
            return;
          }
          sendError(res, failure.retryable ? 503 : 502, failure.code, failure.message, {
            jobId: job.id,
            requestId,
          });
          return;
        }

        try {
          await markJobProcessing(adminClient, requestId, 'n8n', dispatch.attempts);
        } catch {
          sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to update the product lookup status.');
          return;
        }
        if (dispatch.kind === 'accepted') {
          res.status(202).json({
            jobId: job.id,
            requestId,
            status: 'processing',
            retrievalPath: 'n8n',
            fallbackReason: null,
          });
          return;
        }

        const callback = parseCallback(dispatch.payload);
        if (!callback || callback.requestId !== requestId || callback.barcode !== barcode) {
          try {
            await updateJobFailure(
              adminClient,
              requestId,
              'N8N_INVALID_RESPONSE',
              'n8n returned an invalid product result.',
              dispatch.attempts,
            );
          } catch {
            sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
            return;
          }
          sendError(res, 502, 'N8N_INVALID_RESPONSE', 'n8n returned an invalid product result.', {
            jobId: job.id,
            requestId,
          });
          return;
        }
        try {
          const processed = await processExternalResponse(
            adminClient,
            job,
            callback.rawResponse,
            callback.retrievedAt,
            'n8n',
            null,
          );
          if (processed.duplicate) {
            try {
              if (await sendStoredJobResult(adminClient, job.id, requestId, res)) return;
            } catch {
              sendError(res, 500, 'JOB_READ_FAILED', 'Unable to load the product lookup status.');
              return;
            }
          }
          res.status(200).json({
            jobId: job.id,
            requestId,
            status: processed.jobStatus,
            retrievalPath: 'n8n',
            fallbackReason: null,
            result: toExternalLookupPayload(processed.result),
          });
        } catch (error) {
          if (error instanceof ExternalSourceError) {
            try {
              await updateJobFailure(
                adminClient,
                requestId,
                error.code,
                error.message,
                dispatch.attempts,
                failurePayload(error),
              );
            } catch {
              sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
              return;
            }
            sendError(res, 502, error.code, error.message, { jobId: job.id, requestId });
            return;
          }
          try {
            await updateJobFailure(
              adminClient,
              requestId,
              'DATABASE_WRITE_FAILED',
              'Unable to save the external product result.',
              dispatch.attempts,
            );
          } catch {
            sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
            return;
          }
          sendError(res, 500, 'DATABASE_WRITE_FAILED', 'Unable to save the external result.');
        }
        return;
      }

      if (!webhookUrl && !webhookSecret && developmentFallback) {
        let sourceAttempts = 0;
        try {
          const external = await fetchSourceWithRetry(
            barcode,
            fetchSource,
            async (attempt) => {
              sourceAttempts = attempt;
              await markJobProcessing(adminClient, requestId, 'direct_open_beauty_facts', attempt);
            },
            sleep,
          );
          const processed = await processExternalResponse(
            adminClient,
            job,
            external.rawResponse,
            external.retrievedAt,
            'direct_open_beauty_facts',
            'n8n_not_configured',
          );
          res.status(200).json({
            jobId: job.id,
            requestId,
            status: processed.jobStatus,
            retrievalPath: 'direct_open_beauty_facts',
            fallbackReason: 'n8n_not_configured',
            result: toExternalLookupPayload(processed.result),
          });
        } catch (error) {
          const code =
            error instanceof ExternalSourceError ? error.code : 'DATABASE_WRITE_FAILED';
          const message =
            error instanceof ExternalSourceError
              ? error.message
              : 'Unable to save the external product result.';
          const fallbackMessage =
            `n8n is not configured; direct Open Beauty Facts lookup failed: ${message}`;
          try {
            await updateJobFailure(
              adminClient,
              requestId,
              code,
              fallbackMessage,
              sourceAttempts,
              failurePayload(error),
            );
          } catch {
            sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
            return;
          }
          sendError(res, 502, code, fallbackMessage, {
            jobId: job.id,
            requestId,
            retrievalPath: 'direct_open_beauty_facts',
            fallbackReason: 'n8n_not_configured',
          });
        }
        return;
      }

      try {
        await updateJobFailure(
          adminClient,
          requestId,
          'N8N_NOT_CONFIGURED',
          'n8n product lookup is not configured.',
          0,
        );
      } catch {
        sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
        return;
      }
      sendError(res, 503, 'N8N_NOT_CONFIGURED', 'n8n product lookup is not configured.', {
        jobId: job.id,
        requestId,
      });
    },
  );

  router.get(
    '/integrations/jobs/:id',
    authMiddleware,
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;
      if (
        typeof id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
      ) {
        sendError(res, 400, 'INVALID_JOB_ID', 'Lookup job ID is invalid.');
        return;
      }
      try {
        const auth = req.auth;
        if (!auth) {
          sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
          return;
        }
        const { data, error } = await auth.supabase
          .from('external_data_jobs')
          .select(
            'id, request_id, barcode, source, status, attempt_count, error_code, error_message, result_reference, result_payload, retrieval_path, created_at, updated_at, completed_at',
          )
          .eq('id', id)
          .maybeSingle();
        if (error) throw error;
        if (!data) {
          sendError(res, 404, 'JOB_NOT_FOUND', 'Product lookup job was not found.');
          return;
        }
        res.json({ job: data });
      } catch {
        sendError(res, 500, 'JOB_READ_FAILED', 'Unable to load the product lookup status.');
      }
    },
  );

  router.post('/integrations/n8n/callback', async (req: Request, res: Response) => {
    const secret = process.env.N8N_CALLBACK_SECRET?.trim();
    if (!secret) {
      sendError(res, 503, 'CALLBACK_NOT_CONFIGURED', 'n8n callback authentication is not configured.');
      return;
    }
    if (!callbackSecretValid(req.header('x-care-callback-secret'), secret)) {
      sendError(res, 401, 'UNAUTHORIZED_CALLBACK', 'Callback authentication failed.');
      return;
    }

    const callback = parseCallback(req.body);
    if (!callback) {
      sendError(res, 400, 'INVALID_CALLBACK', 'Callback payload is invalid.');
      return;
    }

    let adminClient: SupabaseClient | null = null;
    let job: IntegrationJobRecord | null = null;
    try {
      adminClient = createAdminClient();
      job = await loadJobByRequestId(adminClient, callback.requestId);
      if (!job) {
        sendError(res, 404, 'JOB_NOT_FOUND', 'Product lookup job was not found.');
        return;
      }
      if (job.source !== callback.source || job.barcode !== callback.barcode) {
        sendError(res, 400, 'CALLBACK_MISMATCH', 'Callback does not match the product lookup job.');
        return;
      }
      if (job.status === 'failed') {
        sendError(res, 409, 'JOB_ALREADY_FAILED', 'Product lookup job is no longer active.');
        return;
      }
      const processed = await processExternalResponse(
        adminClient,
        job,
        callback.rawResponse,
        callback.retrievedAt,
        'n8n',
        null,
      );
      res.json({
        requestId: callback.requestId,
        status: processed.jobStatus,
        duplicate: processed.duplicate,
      });
    } catch (error) {
      if (error instanceof ExternalSourceError) {
        if (adminClient && job) {
          try {
            await updateJobFailure(
              adminClient,
              callback.requestId,
              error.code,
              error.message,
              job.attempt_count,
              failurePayload(error),
            );
          } catch {
            sendError(res, 500, 'JOB_UPDATE_FAILED', 'Unable to complete the product lookup.');
            return;
          }
        }
        sendError(res, 400, error.code, error.message);
        return;
      }
      sendError(res, 500, 'CALLBACK_PROCESSING_FAILED', 'Unable to process the n8n callback.');
    }
  });

  return router;
}

export const integrationsRouter = createIntegrationsRouter();
