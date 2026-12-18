import { Router, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createCatalogueAdminClient } from '../integrations/catalogueAdminClient.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { requireCatalogueIngredientEditor } from '../middleware/catalogueContributorMiddleware.js';
import type { ApiErrorResponse } from '../types/api.js';
import {
  createDatasetImportJob,
  DatasetImportRecoveryError,
  listDatasetImportOptions,
  verifyDatasetImportRecoverySources,
} from '../services/datasetImportService.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROTOTYPE_DATASET_CODES = new Set(['fda_unii', 'pubchem_cir']);

type ReconciliationStage = 'admin_client_creation' | 'reconciliation_rpc';

interface ReconciliationDiagnostic {
  stage: ReconciliationStage;
  databaseErrorCode: string | null;
  httpStatus: number | null;
  sanitizedMessage: string;
}

export interface DatasetImportRouterDependencies {
  createAdminClient?: () => SupabaseClient;
  directory?: string;
  authenticate?: typeof requireAuth;
  authorizeContributor?: typeof requireCatalogueIngredientEditor;
  logReconciliationFailure?: (diagnostic: ReconciliationDiagnostic) => void;
}

function getErrorRecord(error: unknown): Record<string, unknown> | null {
  if (typeof error !== 'object' || error === null) return null;
  return error as Record<string, unknown>;
}

function getDatabaseErrorCode(error: unknown): string | null {
  const code = getErrorRecord(error)?.code;
  if (typeof code !== 'string' || !(/^\d{5}$/.test(code) || /^PGRST\d{3}$/i.test(code))) {
    return null;
  }
  return code.toUpperCase();
}

function getHttpStatus(error: unknown): number | null {
  const record = getErrorRecord(error);
  const cause = getErrorRecord(record?.cause);
  const status = record?.status ?? record?.statusCode ?? cause?.status ?? cause?.statusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : null;
}

function getSanitizedReconciliationMessage(
  error: unknown,
  stage: ReconciliationStage,
  databaseErrorCode: string | null,
): string {
  if (stage === 'admin_client_creation') {
    return 'Backend admin client initialization failed.';
  }

  const message = getErrorRecord(error)?.message;
  const normalizedMessage = typeof message === 'string' ? message.toLowerCase() : '';
  if (
    databaseErrorCode === '57014' ||
    /statement timeout|canceling statement|query canceled/.test(normalizedMessage)
  ) {
    return 'Database statement was canceled or timed out.';
  }
  if (databaseErrorCode === '42501') {
    return 'Database permission was denied.';
  }
  if (databaseErrorCode?.startsWith('PGRST')) {
    return 'PostgREST rejected the reconciliation RPC.';
  }
  if (databaseErrorCode) {
    return 'PostgreSQL rejected the reconciliation RPC.';
  }
  if (/timeout|timed out|aborted/.test(normalizedMessage)) {
    return 'Reconciliation request timed out or was canceled.';
  }
  if (/fetch failed|network|socket|connection/.test(normalizedMessage)) {
    return 'Reconciliation database transport failed.';
  }
  return 'Reconciliation RPC failed.';
}

function sendError(
  res: Response<ApiErrorResponse>,
  status: number,
  code: string,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}

export function createDatasetImportsRouter(
  dependencies: DatasetImportRouterDependencies = {},
) {
  const router = Router();
  const createAdminClient = dependencies.createAdminClient ?? createCatalogueAdminClient;
  const authenticate = dependencies.authenticate ?? requireAuth;
  const authorizeContributor =
    dependencies.authorizeContributor ?? requireCatalogueIngredientEditor;
  const logReconciliationFailure =
    dependencies.logReconciliationFailure ??
    ((diagnostic: ReconciliationDiagnostic) =>
      console.error('Dataset identifier reconciliation failed', diagnostic));
  const getDirectory = () =>
    dependencies.directory ?? process.env.CARE_DATASET_IMPORT_DIRECTORY?.trim() ?? '';

  router.get(
    '/integrations/dataset-imports/datasets',
    authenticate,
    authorizeContributor,
    async (_req, res) => {
      const directory = getDirectory();
      if (!directory) {
        sendError(
          res,
          503,
          'DATASET_IMPORT_DIRECTORY_NOT_CONFIGURED',
          'The backend dataset import directory is not configured.',
        );
        return;
      }
      try {
        const datasets = await listDatasetImportOptions(directory);
        res.json({
          datasets: datasets.map(({ code, name, description, files, ready, note }) => ({
            code,
            name,
            description,
            files: files.map(({ fileName, byteLength, sourceUrl }) => ({
              fileName,
              byteLength,
              sourceUrl,
            })),
            ready,
            note,
          })),
        });
      } catch {
        sendError(res, 503, 'DATASET_IMPORT_CATALOG_UNAVAILABLE', 'Unable to inspect dataset files.');
      }
    },
  );

  router.post(
    '/integrations/dataset-imports/jobs',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      const datasetCode = req.body?.datasetCode;
      if (datasetCode === 'fda_srs') {
        sendError(
          res,
          409,
          'DATASET_SRS_UNAVAILABLE',
          'FDA SRS imports are unavailable in this prototype.',
        );
        return;
      }
      if (typeof datasetCode !== 'string' || !PROTOTYPE_DATASET_CODES.has(datasetCode)) {
        sendError(res, 400, 'INVALID_DATASET_CODE', 'Choose a supported dataset.');
        return;
      }
      const directory = getDirectory();
      if (!directory) {
        sendError(
          res,
          503,
          'DATASET_IMPORT_DIRECTORY_NOT_CONFIGURED',
          'The backend dataset import directory is not configured.',
        );
        return;
      }
      try {
        const jobId = await createDatasetImportJob(
          createAdminClient(),
          req.auth.user.id,
          directory,
          req.body?.datasetCode,
        );
        res.status(202).json({ jobId });
      } catch (error) {
        if (error instanceof Error && error.message === 'Unsupported dataset code.') {
          sendError(res, 400, 'INVALID_DATASET_CODE', 'Choose a supported dataset.');
          return;
        }
        if (
          error instanceof Error &&
          error.message === 'Required dataset file(s) are not available.'
        ) {
          sendError(res, 409, 'DATASET_FILES_MISSING', 'Required source files are not available.');
          return;
        }
        sendError(res, 503, 'DATASET_IMPORT_JOB_CREATE_FAILED', 'Unable to create the import job.');
      }
    },
  );

  router.get(
    '/integrations/dataset-imports/jobs',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      try {
        const { data, error } = await createAdminClient()
          .from('ingredient_dataset_import_jobs')
          .select(
            'id, dataset_code, dataset_version, status, total_records, processed_records, imported_records, duplicate_records, conflict_records, failed_records, retry_count, checkpoint, error_summary, created_at, started_at, completed_at, last_heartbeat_at',
          )
          .eq('created_by', req.auth.user.id)
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw error;
        res.json({ jobs: data ?? [] });
      } catch {
        sendError(res, 503, 'DATASET_IMPORT_JOBS_UNAVAILABLE', 'Unable to load import jobs.');
      }
    },
  );

  router.post(
    '/integrations/dataset-imports/reconcile',
    authenticate,
    authorizeContributor,
    async (_req, res) => {
      sendError(
        res,
        409,
        'DATASET_RECONCILIATION_DISABLED',
        'Dataset identifier reconciliation is unavailable in this prototype.',
      );
    },
  );

  router.get(
    '/integrations/dataset-imports/jobs/:jobId/failures',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      const jobId = req.params.jobId;
      if (typeof jobId !== 'string' || !uuidPattern.test(jobId)) {
        sendError(res, 400, 'INVALID_DATASET_IMPORT_JOB_ID', 'The import job ID is invalid.');
        return;
      }
      try {
        const adminClient = createAdminClient();
        const { data: job, error: jobError } = await adminClient
          .from('ingredient_dataset_import_jobs')
          .select('id')
          .eq('id', jobId)
          .eq('created_by', req.auth.user.id)
          .maybeSingle();
        if (jobError) throw jobError;
        if (!job) {
          sendError(res, 404, 'DATASET_IMPORT_JOB_NOT_FOUND', 'The import job was not found.');
          return;
        }
        const { data, error } = await adminClient
          .from('ingredient_dataset_import_failures')
          .select('source_file_id, source_row_number, source_record_key, error_code, details, created_at')
          .eq('job_id', jobId)
          .order('source_row_number')
          .limit(500);
        if (error) throw error;
        res.json({ failures: data ?? [] });
      } catch {
        sendError(res, 503, 'DATASET_IMPORT_FAILURES_UNAVAILABLE', 'Unable to load import failures.');
      }
    },
  );

  router.post(
    '/integrations/dataset-imports/jobs/:jobId/recover',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      const jobId = req.params.jobId;
      if (typeof jobId !== 'string' || !uuidPattern.test(jobId)) {
        sendError(res, 400, 'INVALID_DATASET_IMPORT_JOB_ID', 'The import job ID is invalid.');
        return;
      }
      try {
        const adminClient = createAdminClient();
        const { data: job, error: jobError } = await adminClient
          .from('ingredient_dataset_import_jobs')
          .select(
            'id, created_by, dataset_code, dataset_version, status, worker_id, checkpoint, failed_records',
          )
          .eq('id', jobId)
          .maybeSingle();
        if (jobError) throw jobError;
        if (!job || job.created_by !== req.auth.user.id) {
          sendError(res, 404, 'DATASET_IMPORT_JOB_NOT_FOUND', 'The import job was not found.');
          return;
        }
        if (job.dataset_code === 'fda_srs') {
          sendError(
            res,
            409,
            'DATASET_SRS_ACTION_DISABLED',
            'FDA SRS recovery is unavailable in this prototype.',
          );
          return;
        }
        if (
          !['fda_unii', 'pubchem_cir'].includes(job.dataset_code) ||
          job.status !== 'failed'
        ) {
          sendError(
            res,
            409,
            'DATASET_IMPORT_STATE_CONFLICT',
            'Only failed FDA UNII or PubChem CIR jobs can be recovered.',
          );
          return;
        }

        const { data: files, error: filesError } = await adminClient
          .from('ingredient_dataset_import_files')
          .select(
            'id, job_id, file_name, relative_path, byte_length, sha256, source_url',
          )
          .eq('job_id', jobId)
          .limit(14);
        if (filesError) throw filesError;
        if (!files || files.length === 0) {
          sendError(
            res,
            409,
            'DATASET_SOURCE_FILE_INVALID',
            'The source file metadata is not valid for recovery.',
          );
          return;
        }

        const directory = getDirectory();
        const verifiedSources = await verifyDatasetImportRecoverySources(
          directory,
          job,
          files,
        );
        const { data, error } = await adminClient.rpc(
          'recover_failed_ingredient_dataset_import_job',
          {
          p_job_id: jobId,
          p_actor_id: req.auth.user.id,
          p_verified_sources: verifiedSources,
          },
        );
        if (error) {
          if (error.code === 'P0002') {
            sendError(res, 404, 'DATASET_IMPORT_JOB_NOT_FOUND', 'The import job was not found.');
            return;
          }
          if (error.code === '22023' || error.code === '55000') {
            sendError(
              res,
              409,
              'DATASET_IMPORT_STATE_CONFLICT',
              'The job state or source checksum does not allow recovery.',
            );
            return;
          }
          throw error;
        }
        res.status(202).json({ job: data });
      } catch (error) {
        if (error instanceof DatasetImportRecoveryError) {
          const messages: Record<DatasetImportRecoveryError['code'], string> = {
            DATASET_SOURCE_CHECKSUM_MISSING: 'A pinned source checksum is required for recovery.',
            DATASET_SOURCE_CHECKSUM_MISMATCH: 'The source file no longer matches its pinned checksum.',
            DATASET_SOURCE_FILE_INVALID: 'The source file is not valid for recovery.',
          };
          sendError(res, 409, error.code, messages[error.code]);
          return;
        }
        sendError(
          res,
          503,
          'DATASET_IMPORT_RECOVERY_FAILED',
          'Unable to verify or recover the dataset import job.',
        );
      }
    },
  );

  router.post(
    '/integrations/dataset-imports/jobs/:jobId/:action',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      if (!req.auth) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
        return;
      }
      const jobId = req.params.jobId;
      const action = req.params.action;
      if (typeof jobId !== 'string' || !uuidPattern.test(jobId)) {
        sendError(res, 400, 'INVALID_DATASET_IMPORT_JOB_ID', 'The import job ID is invalid.');
        return;
      }
      const actions: Record<string, 'paused' | 'queued' | 'cancelled'> = {
        pause: 'paused',
        resume: 'queued',
        cancel: 'cancelled',
      };
      const status = typeof action === 'string' ? actions[action] : undefined;
      if (!status) {
        sendError(res, 404, 'DATASET_IMPORT_ACTION_NOT_FOUND', 'The import job action was not found.');
        return;
      }
      try {
        const adminClient = createAdminClient();
        const { data: job, error: jobError } = await adminClient
          .from('ingredient_dataset_import_jobs')
          .select('id, created_by, dataset_code')
          .eq('id', jobId)
          .maybeSingle();
        if (jobError) throw jobError;
        if (!job || job.created_by !== req.auth.user.id) {
          sendError(res, 404, 'DATASET_IMPORT_JOB_NOT_FOUND', 'The import job was not found.');
          return;
        }
        if (job.dataset_code === 'fda_srs') {
          sendError(
            res,
            409,
            'DATASET_SRS_ACTION_DISABLED',
            'FDA SRS job controls are unavailable in this prototype.',
          );
          return;
        }
        const { data, error } = await adminClient.rpc(
          'set_ingredient_dataset_import_job_status',
          {
            p_job_id: jobId,
            p_status: status,
            p_actor_id: req.auth.user.id,
          },
        );
        if (error) {
          sendError(
            res,
            error.code === 'P0002' ? 404 : 409,
            error.code === 'P0002' ? 'DATASET_IMPORT_JOB_NOT_FOUND' : 'DATASET_IMPORT_STATE_CONFLICT',
            'The import job cannot be changed in its current state.',
          );
          return;
        }
        res.json({ job: data });
      } catch {
        sendError(res, 503, 'DATASET_IMPORT_CONTROL_FAILED', 'Unable to change the import job.');
      }
    },
  );

  return router;
}

export const datasetImportsRouter = createDatasetImportsRouter();
