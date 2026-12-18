import { Router } from 'express';
import type { Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createCatalogueAdminClient } from '../integrations/catalogueAdminClient.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  requireCatalogueIngredientEditor,
} from '../middleware/catalogueContributorMiddleware.js';
import type { ApiErrorResponse } from '../types/api.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const evidenceRoles = ['supports', 'contradicts', 'context'] as const;
const aliasTypes = [
  'common_name',
  'inci_variant',
  'synonym',
  'translation',
  'abbreviated',
  'other',
] as const;

type IdentityRpcClient = Pick<SupabaseClient, 'rpc'>;

export interface IngredientIdentityRouterDependencies {
  createAdminClient?: () => IdentityRpcClient;
  authenticate?: typeof requireAuth;
  authorizeContributor?: typeof requireCatalogueIngredientEditor;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

function sendError(
  res: Response<ApiErrorResponse>,
  status: number,
  code: string,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}

function validateEvidence(value: unknown): Array<Record<string, string>> | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const parsed: Array<Record<string, string>> = [];
  let hasSupport = false;
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isUuid(item.reference_record_id) ||
      typeof item.evidence_role !== 'string' ||
      !evidenceRoles.includes(item.evidence_role as (typeof evidenceRoles)[number])
    ) {
      return null;
    }
    if (item.evidence_role === 'supports') hasSupport = true;
    parsed.push({
      reference_record_id: item.reference_record_id,
      evidence_role: item.evidence_role,
    });
  }
  return hasSupport ? parsed : null;
}

function validateCandidate(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || typeof value.proposed_inci_name !== 'string') return null;
  const proposedName = value.proposed_inci_name.trim();
  const nameEvidence = validateEvidence(value.name_evidence);
  if (!proposedName || proposedName.length > 200 || !nameEvidence) return null;

  const rawIdentifiers = value.identifiers ?? [];
  const rawAliases = value.aliases ?? [];
  if (!Array.isArray(rawIdentifiers) || !Array.isArray(rawAliases)) return null;

  const identifiers: Array<Record<string, unknown>> = [];
  for (const item of rawIdentifiers) {
    if (
      !isRecord(item) ||
      (item.identifier_type !== 'cas' && item.identifier_type !== 'ec') ||
      typeof item.identifier_value !== 'string' ||
      !item.identifier_value.trim()
    ) {
      return null;
    }
    const evidence = validateEvidence(item.evidence);
    if (!evidence) return null;
    identifiers.push({
      identifier_type: item.identifier_type,
      identifier_value: item.identifier_value.trim(),
      evidence,
    });
  }

  const aliases: Array<Record<string, unknown>> = [];
  for (const item of rawAliases) {
    if (
      !isRecord(item) ||
      typeof item.alias_name !== 'string' ||
      !item.alias_name.trim() ||
      typeof item.alias_type !== 'string' ||
      !aliasTypes.includes(item.alias_type as (typeof aliasTypes)[number]) ||
      (item.language_code != null &&
        (typeof item.language_code !== 'string' || item.language_code.length > 16))
    ) {
      return null;
    }
    const evidence = validateEvidence(item.evidence);
    if (!evidence) return null;
    aliases.push({
      alias_name: item.alias_name.trim(),
      language_code: item.language_code ?? null,
      alias_type: item.alias_type,
      evidence,
    });
  }

  return {
    proposed_inci_name: proposedName,
    name_evidence: nameEvidence,
    identifiers,
    aliases,
  };
}

async function callRpc(
  createClient: () => IdentityRpcClient,
  res: Response,
  functionName: string,
  args: Record<string, unknown>,
): Promise<void> {
  try {
    const { data, error } = await createClient().rpc(functionName, args);
    if (error) {
      if (error.code === 'P0002') {
        sendError(res, 404, 'IDENTITY_RECORD_NOT_FOUND', 'Ingredient identity record was not found.');
      } else if (error.code === '23505') {
        sendError(res, 409, 'IDENTITY_CONFLICT', 'The identity decision conflicts with existing catalogue data.');
      } else if (error.code === '22023' || error.code === '23503' || error.code === '23514') {
        sendError(res, 400, 'INVALID_IDENTITY_DECISION', 'The identity request or its evidence is invalid.');
      } else {
        sendError(res, 500, 'IDENTITY_OPERATION_FAILED', 'Unable to save this identity decision right now.');
      }
      return;
    }
    res.json({ result: data });
  } catch {
    sendError(res, 500, 'IDENTITY_OPERATION_FAILED', 'Unable to save this identity decision right now.');
  }
}

export function createIngredientIdentityRouter(
  dependencies: IngredientIdentityRouterDependencies = {},
) {
  const router = Router();
  const createAdminClient = dependencies.createAdminClient ?? createCatalogueAdminClient;
  const authenticate = dependencies.authenticate ?? requireAuth;
  const authorizeContributor =
    dependencies.authorizeContributor ?? requireCatalogueIngredientEditor;

  router.post(
    '/catalogue/ingredient-identities',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      const candidate = validateCandidate(req.body);
      if (!candidate) {
        sendError(res, 400, 'INVALID_IDENTITY_CANDIDATE', 'Candidate identity or supporting evidence is invalid.');
        return;
      }
      await callRpc(
        createAdminClient,
        res,
        'submit_ingredient_identity_candidate',
        { p_candidate: candidate, p_created_by: req.auth!.user.id },
      );
    },
  );

  router.post(
    '/catalogue/ingredient-identities/:candidateId/approve',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      if (!isUuid(req.params.candidateId)) {
        sendError(res, 400, 'INVALID_CANDIDATE_ID', 'Candidate ID is invalid.');
        return;
      }
      await callRpc(
        createAdminClient,
        res,
        'approve_ingredient_identity_candidate',
        { p_candidate_id: req.params.candidateId, p_reviewer_id: req.auth!.user.id },
      );
    },
  );

  router.post(
    '/catalogue/ingredient-identities/:candidateId/review',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      const { subject_type, subject_id, decision, review_notes } = req.body ?? {};
      const allowedDecisions =
        subject_type === 'candidate'
          ? ['rejected', 'unresolved', 'reopen']
          : ['rejected'];
      if (
        !isUuid(req.params.candidateId) ||
        !['candidate', 'identifier', 'alias'].includes(subject_type) ||
        !isUuid(subject_id) ||
        typeof decision !== 'string' ||
        !allowedDecisions.includes(decision) ||
        typeof review_notes !== 'string' ||
        !review_notes.trim()
      ) {
        sendError(res, 400, 'INVALID_IDENTITY_REVIEW', 'Review subject, decision, and notes are invalid.');
        return;
      }
      await callRpc(
        createAdminClient,
        res,
        'review_ingredient_identity_subject',
        {
          p_candidate_id: req.params.candidateId,
          p_subject_type: subject_type,
          p_subject_id: subject_id,
          p_decision: decision,
          p_reviewer_id: req.auth!.user.id,
          p_review_notes: review_notes.trim(),
        },
      );
    },
  );

  router.post(
    '/catalogue/ingredient-identifiers/:candidateIdentifierId/approve',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      const { allow_ambiguous, review_notes } = req.body ?? {};
      if (
        !isUuid(req.params.candidateIdentifierId) ||
        (allow_ambiguous !== undefined && typeof allow_ambiguous !== 'boolean') ||
        (review_notes !== undefined && typeof review_notes !== 'string')
      ) {
        sendError(res, 400, 'INVALID_IDENTIFIER_REVIEW', 'Identifier review details are invalid.');
        return;
      }
      await callRpc(
        createAdminClient,
        res,
        'approve_ingredient_identity_candidate_identifier',
        {
          p_candidate_identifier_id: req.params.candidateIdentifierId,
          p_reviewer_id: req.auth!.user.id,
          p_allow_ambiguous: allow_ambiguous === true,
          p_review_notes: review_notes ?? null,
        },
      );
    },
  );

  router.post(
    '/catalogue/ingredient-aliases/:candidateAliasId/approve',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      const { allow_ambiguous, review_notes } = req.body ?? {};
      if (
        !isUuid(req.params.candidateAliasId) ||
        (allow_ambiguous !== undefined && typeof allow_ambiguous !== 'boolean') ||
        (review_notes !== undefined && typeof review_notes !== 'string')
      ) {
        sendError(res, 400, 'INVALID_ALIAS_REVIEW', 'Alias review details are invalid.');
        return;
      }
      await callRpc(
        createAdminClient,
        res,
        'approve_ingredient_identity_candidate_alias',
        {
          p_candidate_alias_id: req.params.candidateAliasId,
          p_reviewer_id: req.auth!.user.id,
          p_allow_ambiguous: allow_ambiguous === true,
          p_review_notes: review_notes ?? null,
        },
      );
    },
  );

  router.post(
    '/catalogue/ingredients/:ingredientId/name-changes',
    authenticate,
    authorizeContributor,
    async (req: AuthenticatedRequest, res) => {
      const body = req.body;
      if (
        !isRecord(body) ||
        !isUuid(req.params.ingredientId) ||
        !isUuid(body.request_id) ||
        !['renamed', 'retired', 'superseded'].includes(body.change_type as string) ||
        !Array.isArray(body.reference_record_ids) ||
        body.reference_record_ids.length === 0 ||
        !body.reference_record_ids.every(isUuid) ||
        (body.review_notes !== undefined && typeof body.review_notes !== 'string') ||
        (body.new_name !== undefined && body.new_name !== null && typeof body.new_name !== 'string') ||
        (body.replacement_ingredient_id !== undefined &&
          body.replacement_ingredient_id !== null &&
          !isUuid(body.replacement_ingredient_id))
      ) {
        sendError(res, 400, 'INVALID_INGREDIENT_NAME_CHANGE', 'Name change details or evidence are invalid.');
        return;
      }
      await callRpc(
        createAdminClient,
        res,
        'record_ingredient_name_change',
        {
          p_request_id: body.request_id,
          p_ingredient_id: req.params.ingredientId,
          p_reviewer_id: req.auth!.user.id,
          p_change_type: body.change_type,
          p_new_name: body.new_name ?? null,
          p_replacement_ingredient_id: body.replacement_ingredient_id ?? null,
          p_reference_record_ids: body.reference_record_ids,
          p_review_notes: body.review_notes ?? null,
        },
      );
    },
  );

  return router;
}

export const ingredientIdentityRouter = createIngredientIdentityRouter();
