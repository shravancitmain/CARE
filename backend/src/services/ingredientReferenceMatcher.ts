import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  IngredientReferenceImportPreview,
  IngredientReferenceMatchStatus,
  NormalizedIngredientReferenceRecord,
} from '../types/ingredientReferenceImport.js';

interface IngredientRecord {
  id: string;
  inci_name: string;
  normalized_name: string;
  cas_number: string | null;
  ec_number: string | null;
}

interface IngredientAlias {
  ingredient_id: string;
  normalized_alias: string;
}

interface ExistingReferenceRecord {
  record_fingerprint: string;
  source_identifier_type: string | null;
  source_identifier: string | null;
}

const MAX_IN_FILTER_VALUES = 200;
const MAX_IN_FILTER_ENCODED_BYTES = 4_000;

export class IngredientReferenceMatchError extends Error {
  constructor(
    public readonly operation: string,
    public readonly diagnosticCode: string,
    public readonly httpStatus: number | null,
    public readonly errorType: string,
  ) {
    super('Ingredient reference matching could not read the catalogue.');
    this.name = 'IngredientReferenceMatchError';
  }
}

function safeErrorDetails(error: unknown): {
  diagnosticCode: string;
  httpStatus: number | null;
  errorType: string;
} {
  if (!error || typeof error !== 'object') {
    return { diagnosticCode: 'MATCH_QUERY_FAILED', httpStatus: null, errorType: 'UnknownError' };
  }
  const value = error as Record<string, unknown>;
  const message = error instanceof Error ? error.message : '';
  const status =
    typeof value.status === 'number' && Number.isInteger(value.status) ? value.status : null;
  const code =
    typeof value.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(value.code)
      ? value.code
      : null;
  const diagnosticCode =
    status === 414 || /uri too long|request target too large/i.test(message)
      ? 'MATCH_QUERY_TOO_LARGE'
      : code ?? 'MATCH_QUERY_FAILED';
  return {
    diagnosticCode,
    httpStatus: status,
    errorType: error instanceof Error ? error.name : 'DatabaseError',
  };
}

function inFilterChunks(values: string[]): string[][] {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  const emptyFilterSize = encodeURIComponent('in.(').length + encodeURIComponent(')').length;
  let encodedSize = emptyFilterSize;
  for (const value of values) {
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const valueSize = encodeURIComponent(`"${escaped}"`).length;
    const commaSize = chunk.length ? encodeURIComponent(',').length : 0;
    if (valueSize + emptyFilterSize > MAX_IN_FILTER_ENCODED_BYTES) {
      throw new IngredientReferenceMatchError(
        'in_filter',
        'MATCH_QUERY_VALUE_TOO_LARGE',
        null,
        'OversizedFilterValue',
      );
    }
    if (
      chunk.length &&
      (chunk.length >= MAX_IN_FILTER_VALUES ||
        encodedSize + commaSize + valueSize > MAX_IN_FILTER_ENCODED_BYTES)
    ) {
      chunks.push(chunk);
      chunk = [];
      encodedSize = emptyFilterSize;
    }
    const separatorSize = chunk.length ? encodeURIComponent(',').length : 0;
    chunk.push(value);
    encodedSize += separatorSize + valueSize;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

async function selectInChunks<T>(
  client: SupabaseClient,
  table: string,
  columns: string,
  column: string,
  values: string[],
  scope?: { column: string; value: string },
): Promise<T[]> {
  const rows: T[] = [];
  const uniqueValues = [...new Set(values.filter(Boolean))];
  for (const chunk of inFilterChunks(uniqueValues)) {
    try {
      let query = client.from(table).select(columns).in(column, chunk);
      if (scope) query = query.eq(scope.column, scope.value);
      const { data, error } = await query;
      if (error) {
        const details = safeErrorDetails(error);
        throw new IngredientReferenceMatchError(
          `${table}.${column}`,
          details.diagnosticCode,
          details.httpStatus,
          details.errorType,
        );
      }
      rows.push(...((data ?? []) as unknown as T[]));
    } catch (error) {
      if (error instanceof IngredientReferenceMatchError) throw error;
      const details = safeErrorDetails(error);
      throw new IngredientReferenceMatchError(
        `${table}.${column}`,
        details.diagnosticCode,
        details.httpStatus,
        details.errorType,
      );
    }
  }
  return rows;
}

function stableConflictKey(type: string, value: string): string {
  return createHash('sha256').update(`${type}\u0000${value}`).digest('hex');
}

function identifierLookupKeys(record: NormalizedIngredientReferenceRecord): {
  cas: string[];
  ec: string[];
} {
  const type = record.source_identifier_type?.trim().toLowerCase();
  const cas: string[] = [];
  const ec: string[] = [];
  if (type === 'cas' || type === 'cas_number') {
    if (record.source_identifier) cas.push(record.source_identifier);
  }
  if (type === 'ec' || type === 'ec_number') {
    if (record.source_identifier) ec.push(record.source_identifier);
  }
  const extraIdentifiers = record.original_record._care_match_identifiers;
  if (Array.isArray(extraIdentifiers)) {
    for (const identifier of extraIdentifiers) {
      if (!identifier || typeof identifier !== 'object' || Array.isArray(identifier)) continue;
      const item = identifier as Record<string, unknown>;
      if (typeof item.type !== 'string' || typeof item.value !== 'string') continue;
      const normalizedType = item.type.trim().toLowerCase();
      const normalizedValue = item.value.trim();
      if (!normalizedValue) continue;
      if (normalizedType === 'cas' && !cas.includes(normalizedValue)) cas.push(normalizedValue);
      if (normalizedType === 'ec' && !ec.includes(normalizedValue)) ec.push(normalizedValue);
    }
  }
  return { cas, ec };
}

export async function matchIngredientReferenceImport(
  client: SupabaseClient,
  preview: IngredientReferenceImportPreview,
): Promise<IngredientReferenceImportPreview> {
  let source: Record<string, unknown> | null;
  try {
    const result = await client
      .from('data_sources')
      .select('id')
      .eq('code', preview.sourceCode)
      .maybeSingle();
    if (result.error) {
      const details = safeErrorDetails(result.error);
      throw new IngredientReferenceMatchError(
        'data_sources.code',
        details.diagnosticCode,
        details.httpStatus,
        details.errorType,
      );
    }
    source = (result.data as Record<string, unknown> | null) ?? null;
  } catch (error) {
    if (error instanceof IngredientReferenceMatchError) throw error;
    const details = safeErrorDetails(error);
    throw new IngredientReferenceMatchError(
      'data_sources.code',
      details.diagnosticCode,
      details.httpStatus,
      details.errorType,
    );
  }
  if (!source || typeof source.id !== 'string') {
    throw new IngredientReferenceMatchError(
      'data_sources.code',
      'SOURCE_NOT_REGISTERED',
      null,
      'MissingReferenceSource',
    );
  }

  const normalizedNames = preview.records.flatMap((record) =>
    record.original_record._care_name_matching_allowed === false
      ? []
      : record.names.map((name) => name.normalized_name),
  );
  const identifiers = preview.records.map(identifierLookupKeys);
  const [ingredientsByName, aliases, ingredientsByCas, ingredientsByEc, existing] =
    await Promise.all([
      selectInChunks<IngredientRecord>(
        client,
        'ingredients',
        'id, inci_name, normalized_name, cas_number, ec_number',
        'normalized_name',
        normalizedNames,
      ),
      selectInChunks<IngredientAlias>(
        client,
        'ingredient_aliases',
        'ingredient_id, normalized_alias',
        'normalized_alias',
        normalizedNames,
      ),
      selectInChunks<IngredientRecord>(
        client,
        'ingredients',
        'id, inci_name, normalized_name, cas_number, ec_number',
        'cas_number',
        identifiers.flatMap((item) => item.cas),
      ),
      selectInChunks<IngredientRecord>(
        client,
        'ingredients',
        'id, inci_name, normalized_name, cas_number, ec_number',
        'ec_number',
        identifiers.flatMap((item) => item.ec),
      ),
      selectInChunks<ExistingReferenceRecord>(
        client,
        'ingredient_reference_records',
        'record_fingerprint, source_identifier_type, source_identifier',
        'record_fingerprint',
        preview.records.map((record) => record.record_fingerprint),
        { column: 'data_source_id', value: source.id },
      ),
    ]);

  const existingFingerprints = new Set(existing.map((record) => record.record_fingerprint));
  const sourceIdentifierValues = preview.records
    .filter((record) => record.source_identifier_type && record.source_identifier)
    .map((record) => record.source_identifier!);
  const existingIdentifiers = await selectInChunks<ExistingReferenceRecord>(
    client,
    'ingredient_reference_records',
    'record_fingerprint, source_identifier_type, source_identifier',
    'source_identifier',
    sourceIdentifierValues,
    { column: 'data_source_id', value: source.id },
  );
  const directByName = new Map(
    ingredientsByName.map((ingredient) => [ingredient.normalized_name, ingredient]),
  );
  const aliasTargets = new Map<string, Set<string>>();
  for (const alias of aliases) {
    const targets = aliasTargets.get(alias.normalized_alias) ?? new Set<string>();
    targets.add(alias.ingredient_id);
    aliasTargets.set(alias.normalized_alias, targets);
  }

  const sameSourceIdentifier = new Map<string, Set<string>>();
  for (const record of [...existing, ...existingIdentifiers]) {
    if (!record.source_identifier_type || !record.source_identifier) continue;
    const key = `${record.source_identifier_type.toLowerCase()}\u0000${record.source_identifier}`;
    const fingerprints = sameSourceIdentifier.get(key) ?? new Set<string>();
    fingerprints.add(record.record_fingerprint);
    sameSourceIdentifier.set(key, fingerprints);
  }

  const intraImportIdentifiers = new Map<string, Set<string>>();
  for (const record of preview.records) {
    if (!record.source_identifier_type || !record.source_identifier) continue;
    const key = `${record.source_identifier_type.toLowerCase()}\u0000${record.source_identifier}`;
    const fingerprints = intraImportIdentifiers.get(key) ?? new Set<string>();
    fingerprints.add(record.record_fingerprint);
    intraImportIdentifiers.set(key, fingerprints);
  }

  const outputRecords: NormalizedIngredientReferenceRecord[] = [];
  const conflictErrors = [...preview.errors];
  let duplicateRows = preview.duplicateRows;
  let unknownIngredientRows = 0;
  let ambiguousIngredientRows = 0;
  let conflictRows = 0;

  for (const record of preview.records) {
    if (existingFingerprints.has(record.record_fingerprint)) {
      duplicateRows += 1;
      continue;
    }

    const targetIds = new Set<string>();
    let exactNameMatch = false;
    let aliasMatch = false;
    let aliasConflictName: string | null = null;
    const nameMatchingAllowed = record.original_record._care_name_matching_allowed !== false;
    for (const name of nameMatchingAllowed ? record.names : []) {
      const direct = directByName.get(name.normalized_name);
      if (direct) {
        targetIds.add(direct.id);
        exactNameMatch = true;
      }
      const targets = aliasTargets.get(name.normalized_name);
      if (targets?.size) {
        for (const ingredientId of targets) targetIds.add(ingredientId);
        aliasMatch = true;
        if (targets.size > 1) aliasConflictName = name.normalized_name;
      }
    }

    const { cas, ec } = identifierLookupKeys(record);
    for (const casNumber of cas) {
      for (const ingredient of ingredientsByCas.filter((item) => item.cas_number === casNumber)) {
        targetIds.add(ingredient.id);
      }
    }
    for (const ecNumber of ec) {
      for (const ingredient of ingredientsByEc.filter((item) => item.ec_number === ecNumber)) {
        targetIds.add(ingredient.id);
      }
    }

    let matchStatus: IngredientReferenceMatchStatus;
    let ingredientId: string | null = null;
    const hasMultipleSubjects = record.original_record._care_multiple_subjects === true;
    if (hasMultipleSubjects) {
      matchStatus = 'ambiguous';
      ambiguousIngredientRows += 1;
    } else if (targetIds.size === 0) {
      matchStatus = 'unknown';
      unknownIngredientRows += 1;
    } else if (targetIds.size > 1) {
      matchStatus = aliasConflictName ? 'conflicting' : 'ambiguous';
      ambiguousIngredientRows += 1;
    } else {
      ingredientId = [...targetIds][0];
      matchStatus = exactNameMatch
        ? 'exact_name'
        : aliasMatch
          ? 'alias_matched'
          : 'identifier_matched';
    }

    const identifierKey =
      record.source_identifier_type && record.source_identifier
        ? `${record.source_identifier_type.toLowerCase()}\u0000${record.source_identifier}`
        : null;
    const existingSourceIds = identifierKey
      ? sameSourceIdentifier.get(identifierKey) ?? new Set<string>()
      : new Set<string>();
    const importSourceIds = identifierKey
      ? intraImportIdentifiers.get(identifierKey) ?? new Set<string>()
      : new Set<string>();
    const identifierConflict =
      existingSourceIds.size > 0 ||
      importSourceIds.size > 1;

    if (aliasConflictName) {
      record.conflict_key = stableConflictKey('alternative_name', aliasConflictName);
      record.conflict_type = 'alternative_name';
    } else if (identifierConflict) {
      record.conflict_key = stableConflictKey('identifier', identifierKey!);
      record.conflict_type = 'identifier';
      matchStatus = 'conflicting';
    } else if (targetIds.size > 1) {
      record.conflict_key = stableConflictKey(
        'canonical_identity',
        `${record.source_ingredient_name.toLowerCase()}:${[...targetIds].sort().join(',')}`,
      );
      record.conflict_type = 'canonical_identity';
    }

    if (record.conflict_key) conflictRows += 1;
    record.ingredient_id = ingredientId;
    record.ingredient_match_status = matchStatus;
    outputRecords.push(record);
  }

  return {
    ...preview,
    records: outputRecords,
    validRows: outputRecords.length,
    duplicateRows,
    conflictRows,
    rejectedRows: conflictErrors.length,
    unknownIngredientRows,
    ambiguousIngredientRows,
    errors: conflictErrors,
  };
}
