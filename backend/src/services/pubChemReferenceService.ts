import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  lookupPubChemIngredient,
  normalizePubChemName,
  parsePubChemResponse,
  type PubChemAnnotation,
  type PubChemLookupResult,
  type PubChemReference,
} from '../integrations/pubChem.js';
import type { PubChemIngredientSummary } from '../types/ingredientReference.js';

const PUBCHEM_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface PubChemIngredientRequest {
  ingredientId: string;
  ingredientName: string;
}

interface CachedPubChemRecord {
  ingredient_id: string;
  source_ingredient_name: string;
  source_url: string;
  retrieved_at: string;
  original_record: Record<string, unknown>;
}

export interface IngredientReferenceRecord {
  id: string;
  ingredient_id: string;
  source_ingredient_name: string;
  source_url: string;
  source_description: string | null;
  source_functions: unknown;
  regulatory_references: unknown;
  assessment_title: string | null;
  assessment_conclusion: string | null;
  assessment_limitations: string | null;
  supporting_references: unknown;
  publication_date: string | null;
  retrieved_at: string;
  verification_status: string;
  review_status: string;
  data_source_id: string;
  original_record: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function annotationRecord(annotation: PubChemAnnotation) {
  return {
    heading: annotation.heading,
    description: annotation.description,
    section_url: annotation.sectionUrl,
    name: annotation.name,
    text: annotation.text,
    citations: annotation.citations,
    reference: annotation.reference,
  };
}

function uniqueReferences(annotations: PubChemAnnotation[]): PubChemReference[] {
  const seen = new Set<number>();
  const references: PubChemReference[] = [];
  for (const annotation of annotations) {
    const reference = annotation.reference;
    if (!reference || seen.has(reference.referenceNumber)) continue;
    seen.add(reference.referenceNumber);
    references.push(reference);
  }
  return references;
}

function isCirFindingAnnotation(annotation: PubChemAnnotation): boolean {
  const heading = `${annotation.heading} ${annotation.name ?? ''}`.toLocaleLowerCase('en-US');
  return heading.includes('finding') || heading.includes('conclusion');
}

function cirAssessment(annotations: PubChemAnnotation[]): {
  title: string | null;
  conclusion: string | null;
  limitations: string | null;
} {
  const findingAnnotations = annotations.filter(isCirFindingAnnotation);
  const limitationAnnotations = annotations.filter((annotation) => {
    const heading = `${annotation.heading} ${annotation.name ?? ''}`.toLocaleLowerCase('en-US');
    return heading.includes('limitation');
  });
  return {
    title: findingAnnotations[0]?.name ?? findingAnnotations[0]?.heading ?? null,
    conclusion:
      findingAnnotations.flatMap((annotation) => annotation.text).join('\n').slice(0, 20_000) ||
      null,
    limitations:
      limitationAnnotations.flatMap((annotation) => annotation.text).join('\n').slice(0, 20_000) ||
      null,
  };
}

function toSummary(
  result: PubChemLookupResult,
  ingredient: PubChemIngredientRequest,
  cacheHit: boolean,
): PubChemIngredientSummary {
  const { rawResponse: _rawResponse, ...summary } = result;
  return {
    ...summary,
    ingredientId: ingredient.ingredientId,
    ingredientName: ingredient.ingredientName,
    cacheHit,
    errorCode: null,
  };
}

function fromCache(
  cached: CachedPubChemRecord,
  ingredient: PubChemIngredientRequest,
): PubChemLookupResult | null {
  const raw = cached.original_record;
  if (!isRecord(raw) || !Object.prototype.hasOwnProperty.call(raw, 'pugRest')) return null;
  const pugView = Object.prototype.hasOwnProperty.call(raw, 'pugView') ? raw.pugView : null;
  return parsePubChemResponse(
    normalizePubChemName(ingredient.ingredientName),
    raw.pugRest,
    pugView,
    cached.retrieved_at,
  );
}

export function pubChemSummaryFromReference(
  record: IngredientReferenceRecord,
): PubChemIngredientSummary | null {
  const raw = record.original_record;
  if (!isRecord(raw) || !Object.prototype.hasOwnProperty.call(raw, 'pugRest')) return null;
  const result = parsePubChemResponse(
    normalizePubChemName(record.source_ingredient_name),
    raw.pugRest,
    Object.prototype.hasOwnProperty.call(raw, 'pugView') ? raw.pugView : null,
    record.retrieved_at,
  );
  if (result.status !== 'found') return null;
  const { rawResponse: _rawResponse, ...summary } = result;
  return {
    ...summary,
    ingredientId: record.ingredient_id,
    ingredientName: record.source_ingredient_name,
    cacheHit: true,
    errorCode: null,
  };
}

export function toImportRecord(
  result: PubChemLookupResult,
  ingredient: PubChemIngredientRequest,
  sourceRowNumber: number,
) {
  const assessment = cirAssessment(result.cirAnnotations);
  const attributedAnnotations = result.annotations
    .filter((annotation) => annotation.reference)
    .map(annotationRecord);
  const names = [
    result.title
      ? {
          name: result.title,
          normalized_name: result.title.trim().toLocaleLowerCase('en-US'),
          name_type: 'source_name',
          language_code: null,
        }
      : null,
    {
      name: ingredient.ingredientName,
      normalized_name: ingredient.ingredientName.trim().toLocaleLowerCase('en-US'),
      name_type: 'synonym',
      language_code: null,
    },
  ].filter((item): item is NonNullable<typeof item> => item !== null);
  const recordFingerprint = createHash('sha256')
    .update(JSON.stringify(result.rawResponse))
    .digest('hex');
  const findingAnnotations = result.cirAnnotations.filter(isCirFindingAnnotation);
  const publicationDate =
    findingAnnotations
      .flatMap((annotation) => annotation.citations)
      .find((citation) => citation.publicationDate)?.publicationDate ??
    findingAnnotations.find((annotation) => annotation.reference?.publicationDate)
      ?.reference?.publicationDate ??
    null;
  return {
    source_row_number: sourceRowNumber,
    source_identifier_type: 'pubchem_cid',
    source_identifier: result.cid === null ? null : String(result.cid),
    ingredient_id: ingredient.ingredientId,
    source_ingredient_name: ingredient.ingredientName,
    ingredient_match_status: 'exact_name',
    source_description: null,
    source_functions: [],
    regulatory_references: [],
    assessment_title: assessment.title,
    assessment_conclusion: assessment.conclusion,
    assessment_limitations: assessment.limitations,
    supporting_references: attributedAnnotations,
    source_url: result.sourceUrl,
    publication_date: publicationDate,
    retrieved_at: result.retrievedAt,
    original_record: {
      pugRest: result.rawResponse.pugRest,
      pugView: result.rawResponse.pugView,
      lookupName: ingredient.ingredientName,
      source: 'PubChem PUG REST and PUG View',
    },
    record_fingerprint: recordFingerprint,
    names,
  };
}

async function loadCachedRecords(
  adminClient: SupabaseClient,
  sourceId: string,
  ingredientIds: string[],
): Promise<Map<string, CachedPubChemRecord>> {
  const cachedByIngredient = new Map<string, CachedPubChemRecord>();
  for (let start = 0; start < ingredientIds.length; start += 100) {
    const chunk = ingredientIds.slice(start, start + 100);
    const { data, error } = await adminClient
      .from('ingredient_reference_records')
      .select(
        'ingredient_id, source_ingredient_name, source_url, retrieved_at, original_record',
      )
      .eq('data_source_id', sourceId)
      .in('ingredient_id', chunk)
      .order('retrieved_at', { ascending: false });
    if (error) throw error;
    for (const row of (data ?? []) as CachedPubChemRecord[]) {
      if (row.ingredient_id && !cachedByIngredient.has(row.ingredient_id)) {
        cachedByIngredient.set(row.ingredient_id, row);
      }
    }
  }
  return cachedByIngredient;
}

export async function lookupAndPersistPubChemReferences(
  adminClient: SupabaseClient,
  createdBy: string,
  ingredients: PubChemIngredientRequest[],
): Promise<PubChemIngredientSummary[]> {
  const uniqueIngredients = [
    ...new Map(
      ingredients.map((ingredient) => [ingredient.ingredientId, ingredient]),
    ).values(),
  ];
  if (!uniqueIngredients.length) return [];

  const { data: source, error: sourceError } = await adminClient
    .from('data_sources')
    .select('id')
    .eq('code', 'pubchem')
    .maybeSingle();
  if (sourceError) throw sourceError;
  if (!source || typeof source.id !== 'string') {
    throw new Error('PubChem source registration is unavailable. Apply the PubChem source migration.');
  }

  const cachedRecords = await loadCachedRecords(
    adminClient,
    source.id,
    uniqueIngredients.map((ingredient) => ingredient.ingredientId),
  );
  const summaries: PubChemIngredientSummary[] = [];
  const newRecords: ReturnType<typeof toImportRecord>[] = [];
  const retrievedAtLimit = Date.now() - PUBCHEM_CACHE_MAX_AGE_MS;

  for (const ingredient of uniqueIngredients) {
    const cached = cachedRecords.get(ingredient.ingredientId);
    const retrievedAt = cached ? Date.parse(cached.retrieved_at) : Number.NaN;
    if (cached && Number.isFinite(retrievedAt) && retrievedAt >= retrievedAtLimit) {
      const cachedResult = fromCache(cached, ingredient);
      if (cachedResult) {
        summaries.push(toSummary(cachedResult, ingredient, true));
        continue;
      }
    }

    let result: PubChemLookupResult;
    try {
      result = await lookupPubChemIngredient(ingredient.ingredientName);
    } catch (error) {
      summaries.push({
        status: 'not_found',
        normalizedName: normalizePubChemName(ingredient.ingredientName),
        retrievedAt: new Date().toISOString(),
        cid: null,
        title: null,
        properties: [],
        identifiers: [],
        annotations: [],
        cirAnnotations: [],
        sourceUrl: null,
        ingredientId: ingredient.ingredientId,
        ingredientName: ingredient.ingredientName,
        cacheHit: false,
        errorCode:
          error && typeof error === 'object' && 'code' in error &&
          typeof error.code === 'string'
            ? error.code
            : 'PUBCHEM_LOOKUP_FAILED',
      });
      continue;
    }

    summaries.push(toSummary(result, ingredient, false));
    if (result.status === 'found' && result.cid !== null) {
      newRecords.push(toImportRecord(result, ingredient, newRecords.length + 1));
    }
  }

  if (newRecords.length) {
    const { error } = await adminClient.rpc('persist_ingredient_reference_import', {
      p_import: {
        data_source_id: source.id,
        created_by: createdBy,
        input_format: 'json',
        original_filename: null,
        dataset_version: 'PubChem PUG REST and PUG View',
        file_sha256: null,
        total_rows: newRecords.length,
        duplicate_rows: 0,
        rejected_rows: 0,
        error_report: [],
      },
      p_records: newRecords,
    });
    if (error) throw error;
  }

  return summaries;
}

export async function loadIngredientReferenceRecords(
  userClient: SupabaseClient,
  ingredientIds: string[],
): Promise<IngredientReferenceRecord[]> {
  const uniqueIds = [...new Set(ingredientIds)];
  if (!uniqueIds.length) return [];
  const { data, error } = await userClient
    .from('ingredient_reference_records')
    .select(
      'id, ingredient_id, source_ingredient_name, source_url, source_description, source_functions, regulatory_references, assessment_title, assessment_conclusion, assessment_limitations, supporting_references, publication_date, retrieved_at, verification_status, review_status, data_source_id, original_record',
    )
    .in('ingredient_id', uniqueIds)
    .order('retrieved_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as IngredientReferenceRecord[];
}
