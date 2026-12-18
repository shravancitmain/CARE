import { Router } from 'express';
import type { Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createCatalogueAdminClient } from '../integrations/catalogueAdminClient.js';
import {
  validateManualBarcodeInput,
  validateManualIngredientInput,
  lookupBarcode,
  validateManualVersionInput,
  searchCatalogue,
  validateManualProductInput,
} from '../services/catalogueService.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  isCatalogueIngredientEditor,
  requireCatalogueIngredientEditor,
} from '../middleware/catalogueContributorMiddleware.js';
import { limitCatalogueIngredientEnrichment } from '../middleware/catalogueEnrichmentRateLimitMiddleware.js';
import { enrichProductVersionIngredients } from '../services/ingredientEnrichmentService.js';
import {
  loadIngredientReferenceRecords,
  lookupAndPersistPubChemReferences,
  pubChemSummaryFromReference,
} from '../services/pubChemReferenceService.js';

export interface ManualIngredientHandlerDependencies {
  createAdminClient?: () => SupabaseClient;
  lookupPubChemReferences?: typeof lookupAndPersistPubChemReferences;
}

type ManualIngredientEnrichmentStatus =
  | 'found'
  | 'not_found'
  | 'ambiguous'
  | 'failed'
  | 'unavailable';

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}

export const catalogueRouter = Router();

export function createManualIngredientHandler(
  dependencies: ManualIngredientHandlerDependencies = {},
) {
  const createAdminClient = dependencies.createAdminClient ?? createCatalogueAdminClient;
  const lookupPubChemReferences =
    dependencies.lookupPubChemReferences ?? lookupAndPersistPubChemReferences;

  return async (req: AuthenticatedRequest, res: Response) => {
    const versionId = req.params.versionId;
    if (
      typeof versionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        versionId,
      )
    ) {
      sendError(res, 400, 'INVALID_VERSION_ID', 'Product version ID is invalid.');
      return;
    }

    let ingredient;
    try {
      ingredient = validateManualIngredientInput(req.body);
    } catch (error) {
      sendError(
        res,
        400,
        'INVALID_INGREDIENT',
        error instanceof Error ? error.message : 'Ingredient details are invalid.',
      );
      return;
    }

    try {
      const adminClient = createAdminClient();
      const { data, error } = await adminClient.rpc('add_manual_ingredient_record', {
        p_product_version_id: versionId,
        p_ingredient: ingredient,
      });

      if (
        error?.code === '23505' &&
        typeof error.message === 'string' &&
        error.message.includes('CARE_IDENTITY_COLLISION:')
      ) {
        sendError(
          res,
          409,
          'INGREDIENT_IDENTITY_NAME_CONFLICT',
          'This name conflicts with an existing ingredient identity or alias.',
        );
        return;
      }
      if (error?.code === '23505') {
        sendError(
          res,
          409,
          'INGREDIENT_POSITION_EXISTS',
          'An ingredient is already recorded at this position for this version.',
        );
        return;
      }
      if (error?.code === 'P0002') {
        sendError(res, 404, 'VERSION_NOT_FOUND', 'Product version was not found.');
        return;
      }
      if (error || typeof data !== 'string') {
        sendError(
          res,
          500,
          'INGREDIENT_SAVE_FAILED',
          'Unable to save this ingredient record right now.',
        );
        return;
      }

      const enrichment = {
        status: 'unavailable' as ManualIngredientEnrichmentStatus,
        cid: null as number | null,
        cacheHit: null as boolean | null,
        sourceUrl: null as string | null,
        errorCode: null as string | null,
      };

      try {
        const { data: savedRecord, error: savedRecordError } = await adminClient
          .from('product_ingredients')
          .select('ingredient_id')
          .eq('id', data)
          .maybeSingle();

        if (savedRecordError) {
          enrichment.status = 'failed';
          enrichment.errorCode = 'SAVED_INGREDIENT_READ_FAILED';
        } else if (typeof savedRecord?.ingredient_id !== 'string') {
          enrichment.errorCode = 'CANONICAL_INGREDIENT_UNAVAILABLE';
        } else {
          const { data: canonicalIngredient, error: canonicalIngredientError } = await adminClient
            .from('ingredients')
            .select('id, inci_name')
            .eq('id', savedRecord.ingredient_id)
            .maybeSingle();

          if (canonicalIngredientError) {
            enrichment.status = 'failed';
            enrichment.errorCode = 'CANONICAL_INGREDIENT_READ_FAILED';
          } else if (
            typeof canonicalIngredient?.id !== 'string' ||
            typeof canonicalIngredient.inci_name !== 'string'
          ) {
            enrichment.errorCode = 'CANONICAL_INGREDIENT_UNAVAILABLE';
          } else {
            const [reference] = await lookupPubChemReferences(
              adminClient,
              req.auth!.user.id,
              [{
                ingredientId: canonicalIngredient.id,
                ingredientName: canonicalIngredient.inci_name,
              }],
            );

            if (!reference) {
              enrichment.errorCode = 'PUBCHEM_RESULT_UNAVAILABLE';
            } else {
              enrichment.status = reference.errorCode
                ? 'failed'
                : reference.status;
              enrichment.cid = reference.cid;
              enrichment.cacheHit = reference.cacheHit;
              enrichment.sourceUrl = reference.sourceUrl;
              enrichment.errorCode = reference.errorCode;
            }
          }
        }
      } catch {
        enrichment.status = 'failed';
        enrichment.errorCode = 'PUBCHEM_ENRICHMENT_FAILED';
      }

      res.status(201).json({
        productIngredientId: data,
        matchStatus: 'manual_matched',
        ingredientEnrichment: enrichment,
      });
    } catch {
      sendError(
        res,
        500,
        'INGREDIENT_SAVE_FAILED',
        'Unable to save this ingredient record right now.',
      );
    }
  };
}

catalogueRouter.get(
  '/catalogue/products',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const query = req.query.q;
    if (typeof query !== 'string' || query.trim().length < 2 || query.length > 120) {
      sendError(res, 400, 'INVALID_QUERY', 'Search text must be between 2 and 120 characters.');
      return;
    }

    try {
      const products = await searchCatalogue(req.auth!.supabase, query.trim());
      res.json({ products });
    } catch {
      sendError(res, 500, 'CATALOGUE_SEARCH_FAILED', 'Unable to search the catalogue right now.');
    }
  },
);

catalogueRouter.get(
  '/catalogue/barcodes/:barcode',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const barcode = req.params.barcode;
    if (typeof barcode !== 'string' || barcode.length < 4 || barcode.length > 64) {
      sendError(res, 400, 'INVALID_BARCODE', 'Barcode must contain between 4 and 64 characters.');
      return;
    }

    try {
      const matches = await lookupBarcode(req.auth!.supabase, barcode);
      res.json({ matches });
    } catch {
      sendError(res, 500, 'BARCODE_LOOKUP_FAILED', 'Unable to look up this barcode right now.');
    }
  },
);

catalogueRouter.get(
  '/catalogue/products/:productId',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const productId = req.params.productId;
    if (
      typeof productId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        productId,
      )
    ) {
      sendError(res, 400, 'INVALID_PRODUCT_ID', 'Product ID is invalid.');
      return;
    }

    const client = req.auth!.supabase;
    try {
      const { data: product, error: productError } = await client
        .from('products')
        .select('id, canonical_name, brand, category, image_url, verification_status')
        .eq('id', productId)
        .maybeSingle();

      if (productError) throw productError;
      if (!product) {
        sendError(res, 404, 'PRODUCT_NOT_FOUND', 'Catalogue product was not found.');
        return;
      }

      const { data: versions, error: versionsError } = await client
        .from('product_versions')
        .select(
          'id, version_label, market_region, net_content, original_ingredient_text, ingredient_text_language, verification_status, is_current',
        )
        .eq('product_id', productId)
        .order('created_at', { ascending: false });
      if (versionsError) throw versionsError;

      const versionIds = (versions ?? []).map((version) => version.id);
      const { data: ingredientRows, error: ingredientRowsError } = versionIds.length
        ? await client
            .from('product_ingredients')
            .select('id, product_version_id, ingredient_id, position, raw_ingredient_text, match_status')
            .in('product_version_id', versionIds)
            .order('position')
        : { data: [], error: null };
      if (ingredientRowsError) throw ingredientRowsError;

      const ingredientIds = [
        ...new Set((ingredientRows ?? []).map((row) => row.ingredient_id).filter(Boolean)),
      ];
      const { data: ingredients, error: ingredientsError } = ingredientIds.length
        ? await client
            .from('ingredients')
            .select('id, inci_name, normalized_name, cas_number, ec_number, description')
            .in('id', ingredientIds)
        : { data: [], error: null };
      if (ingredientsError) throw ingredientsError;

      const { data: aliases, error: aliasesError } = ingredientIds.length
        ? await client
            .from('ingredient_aliases')
            .select('id, ingredient_id, alias_name, language_code, alias_type')
            .in('ingredient_id', ingredientIds)
        : { data: [], error: null };
      if (aliasesError) throw aliasesError;

      const { data: evidence, error: evidenceError } = await client
        .from('evidence_records')
        .select(
          'id, data_source_id, product_version_id, barcode, source_url, original_product_name, original_brand, original_category, original_ingredient_text, original_variant_info, evidence_status, conflict_notes, retrieved_at',
        )
        .eq('product_id', productId)
        .order('retrieved_at', { ascending: false });
      if (evidenceError) throw evidenceError;

      const { data: barcodes, error: barcodesError } = await client
        .from('product_barcodes')
        .select('id, barcode, barcode_type, product_version_id, is_primary')
        .eq('product_id', productId)
        .order('created_at');
      if (barcodesError) throw barcodesError;

      const references = await loadIngredientReferenceRecords(client, ingredientIds);
      const sourceIds = [
        ...new Set([
          ...(evidence ?? []).map((record) => record.data_source_id),
          ...references.map((record) => record.data_source_id),
        ]),
      ];
      const { data: sources, error: sourcesError } = sourceIds.length
        ? await client
            .from('data_sources')
            .select('id, code, name, source_type, base_url')
            .in('id', sourceIds)
        : { data: [], error: null };
      if (sourcesError) throw sourcesError;

      const ingredientsById = new Map((ingredients ?? []).map((ingredient) => [ingredient.id, ingredient]));
      const aliasesByIngredientId = new Map<string, typeof aliases>();
      for (const alias of aliases ?? []) {
        const current = aliasesByIngredientId.get(alias.ingredient_id) ?? [];
        current.push(alias);
        aliasesByIngredientId.set(alias.ingredient_id, current);
      }
      const sourcesById = new Map((sources ?? []).map((source) => [source.id, source]));
      const referencesByIngredientId = new Map<string, typeof references>();
      for (const reference of references) {
        const current = referencesByIngredientId.get(reference.ingredient_id) ?? [];
        current.push(reference);
        referencesByIngredientId.set(reference.ingredient_id, current);
      }
      const evidenceByVersionId = new Map<string, typeof ingredientRows>();
      for (const row of ingredientRows ?? []) {
        const current = evidenceByVersionId.get(row.product_version_id) ?? [];
        current.push(row);
        evidenceByVersionId.set(row.product_version_id, current);
      }

      res.json({
        product,
        versions: (versions ?? []).map((version) => ({
          ...version,
          ingredients: (evidenceByVersionId.get(version.id) ?? []).map((row) => ({
            ...row,
            ingredient: row.ingredient_id ? ingredientsById.get(row.ingredient_id) ?? null : null,
            aliases: row.ingredient_id
              ? aliasesByIngredientId.get(row.ingredient_id) ?? []
              : [],
            references: row.ingredient_id
              ? (referencesByIngredientId.get(row.ingredient_id) ?? []).map((reference) => ({
                  ...reference,
                  source: sourcesById.get(reference.data_source_id) ?? null,
                  pubChem: sourcesById.get(reference.data_source_id)?.code === 'pubchem'
                    ? pubChemSummaryFromReference(reference)
                    : null,
                }))
              : [],
          })),
        })),
        evidence: (evidence ?? []).map((record) => ({
          ...record,
          source: sourcesById.get(record.data_source_id) ?? null,
        })),
        barcodes: barcodes ?? [],
      });
    } catch {
      sendError(res, 500, 'PRODUCT_DETAILS_FAILED', 'Unable to load product details right now.');
    }
  },
);

catalogueRouter.post(
  '/catalogue/products/:productId/versions',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const productId = req.params.productId;
    if (
      typeof productId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        productId,
      )
    ) {
      sendError(res, 400, 'INVALID_PRODUCT_ID', 'Product ID is invalid.');
      return;
    }

    let version;
    try {
      version = validateManualVersionInput(req.body);
    } catch (error) {
      sendError(
        res,
        400,
        'INVALID_VERSION',
        error instanceof Error ? error.message : 'Version details are invalid.',
      );
      return;
    }

    try {
      const adminClient = createCatalogueAdminClient();
      const { data, error } = await adminClient.rpc('create_manual_catalogue_version', {
        p_product_id: productId,
        p_version: version,
      });

      if (error?.code === '23505') {
        sendError(res, 409, 'VERSION_ALREADY_EXISTS', 'This product version already exists.');
        return;
      }
      if (error || typeof data !== 'string') {
        sendError(
          res,
          500,
          'VERSION_CREATE_FAILED',
          'Unable to save this product version right now.',
        );
        return;
      }

      res.status(201).json({ versionId: data, verificationStatus: 'Needs review' });
    } catch {
      sendError(
        res,
        500,
        'VERSION_CREATE_FAILED',
        'Unable to save this product version right now.',
      );
    }
  },
);

catalogueRouter.post(
  '/catalogue/products/:productId/barcodes',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const productId = req.params.productId;
    if (
      typeof productId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        productId,
      )
    ) {
      sendError(res, 400, 'INVALID_PRODUCT_ID', 'Product ID is invalid.');
      return;
    }

    let mapping;
    try {
      mapping = validateManualBarcodeInput(req.body);
      if (req.body.product_version_id != null) {
        if (
          typeof req.body.product_version_id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            req.body.product_version_id,
          )
        ) {
          throw new Error('Product version ID is invalid.');
        }
      }
    } catch (error) {
      sendError(
        res,
        400,
        'INVALID_BARCODE_MAPPING',
        error instanceof Error ? error.message : 'Barcode details are invalid.',
      );
      return;
    }

    try {
      const adminClient = createCatalogueAdminClient();
      const { data, error } = await adminClient.rpc('add_manual_catalogue_barcode', {
        p_product_id: productId,
        p_product_version_id: req.body.product_version_id ?? null,
        p_mapping: mapping,
      });

      if (error?.code === '23505') {
        sendError(res, 409, 'BARCODE_MAPPING_EXISTS', 'This barcode mapping already exists.');
        return;
      }
      if (error?.code === '23503') {
        sendError(
          res,
          400,
          'INVALID_PRODUCT_VERSION',
          'The selected version does not belong to this product.',
        );
        return;
      }
      if (error || typeof data !== 'string') {
        sendError(
          res,
          500,
          'BARCODE_MAPPING_FAILED',
          'Unable to save this barcode mapping right now.',
        );
        return;
      }

      res.status(201).json({ barcodeMappingId: data, verificationStatus: 'Needs review' });
    } catch {
      sendError(
        res,
        500,
        'BARCODE_MAPPING_FAILED',
        'Unable to save this barcode mapping right now.',
      );
    }
  },
);

catalogueRouter.post(
  '/catalogue/versions/:versionId/ingredients',
  requireAuth,
  requireCatalogueIngredientEditor,
  createManualIngredientHandler(),
);

catalogueRouter.post(
  '/catalogue/products',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    let input;
    try {
      input = validateManualProductInput(req.body);
    } catch (error) {
      sendError(
        res,
        400,
        'INVALID_PRODUCT',
        error instanceof Error ? error.message : 'Product details are invalid.',
      );
      return;
    }

    try {
      const adminClient = createCatalogueAdminClient();
      const { data, error } = await adminClient.rpc('create_manual_catalogue_product', {
        p_product: input,
      });

      if (error || typeof data !== 'string') {
        sendError(
          res,
          500,
          'PRODUCT_CREATE_FAILED',
          'Unable to save this product right now. Please try again later.',
        );
        return;
      }

      let ingredientEnrichment = null;
      let ingredientEnrichmentError: string | null = null;
      const { data: versions, error: versionsError } = await adminClient
        .from('product_versions')
        .select('id, original_ingredient_text')
        .eq('product_id', data)
        .limit(2);
      if (versionsError) {
        ingredientEnrichmentError = 'INGREDIENT_VERSION_READ_FAILED';
      } else if (
        versions?.length === 1 &&
        versions[0].original_ingredient_text &&
        !isCatalogueIngredientEditor(req.auth!.user.id)
      ) {
        ingredientEnrichmentError = 'CATALOGUE_CONTRIBUTOR_REVIEW_REQUIRED';
      } else if (versions?.length === 1 && versions[0].original_ingredient_text) {
        try {
          ingredientEnrichment = await enrichProductVersionIngredients(
            adminClient,
            versions[0].id,
            req.auth!.user.id,
            versions[0].original_ingredient_text,
          );
        } catch (enrichmentError) {
          ingredientEnrichmentError =
            enrichmentError && typeof enrichmentError === 'object' &&
            'code' in enrichmentError && typeof enrichmentError.code === 'string'
              ? enrichmentError.code
              : 'INGREDIENT_ENRICHMENT_FAILED';
        }
      }

      res.status(201).json({
        productId: data,
        verificationStatus: 'Needs review',
        ingredientEnrichment,
        ingredientEnrichmentError,
      });
    } catch {
      sendError(
        res,
        500,
        'PRODUCT_CREATE_FAILED',
        'Unable to save this product right now. Please try again later.',
      );
    }
  },
);

catalogueRouter.get(
  '/catalogue/ingredient-enrichment-access',
  requireAuth,
  (req: AuthenticatedRequest, res) => {
    res.json({
      allowed: isCatalogueIngredientEditor(req.auth!.user.id),
    });
  },
);

catalogueRouter.post(
  '/catalogue/versions/:versionId/enrich-ingredients',
  requireAuth,
  requireCatalogueIngredientEditor,
  limitCatalogueIngredientEnrichment,
  async (req: AuthenticatedRequest, res) => {
    const versionId = req.params.versionId;
    if (
      typeof versionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        versionId,
      )
    ) {
      sendError(res, 400, 'INVALID_VERSION_ID', 'Product version ID is invalid.');
      return;
    }

    try {
      const { data: version, error: versionError } = await req.auth!.supabase
        .from('product_versions')
        .select('id, original_ingredient_text')
        .eq('id', versionId)
        .maybeSingle();
      if (versionError) throw versionError;
      if (!version) {
        sendError(res, 404, 'VERSION_NOT_FOUND', 'Product version was not found.');
        return;
      }
      if (!version.original_ingredient_text?.trim()) {
        res.json({
          enrichment: {
            productVersionId: versionId,
            extractedCount: 0,
            matchedCount: 0,
            unmatchedCount: 0,
            ambiguousCount: 0,
            insertedCount: 0,
            formulationAlreadyRecorded: false,
            pubChemReferences: [],
          },
        });
        return;
      }

      const enrichment = await enrichProductVersionIngredients(
        createCatalogueAdminClient(),
        versionId,
        req.auth!.user.id,
        version.original_ingredient_text,
      );
      res.json({ enrichment });
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : 'INGREDIENT_ENRICHMENT_FAILED';
      sendError(res, 503, code, 'Unable to enrich this product version right now.');
    }
  },
);

