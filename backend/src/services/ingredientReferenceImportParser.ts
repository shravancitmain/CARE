import { createHash } from 'node:crypto';
import { getIngredientReferenceImportAdapter } from '../integrations/ingredientImportAdapters/index.js';
import type {
  IngredientReferenceFieldMapping,
  IngredientReferenceImportError,
  IngredientReferenceImportRequest,
  IngredientReferenceImportPreview,
  IngredientReferenceMappedField,
  IngredientReferenceNameInput,
  NormalizedIngredientReferenceRecord,
} from '../types/ingredientReferenceImport.js';
import type { IngredientReferenceSourceCode } from '../types/ingredientReference.js';

const MAX_CONTENT_BYTES = 900_000;
const MAX_IMPORT_ROWS = 5_000;
const MAX_ALIAS_COUNT = 100;
const MAX_REFERENCE_COUNT = 100;
const ALLOWED_NAME_TYPES = new Set([
  'inci',
  'synonym',
  'common_name',
  'historical_name',
  'translation',
  'other',
]);

interface RawRow {
  rowNumber: number;
  value: Record<string, unknown>;
}

export class IngredientReferenceImportInputError extends Error {
  constructor(
    public readonly code: string,
    public readonly field: string,
  ) {
    super('Ingredient reference import input is invalid.');
    this.name = 'IngredientReferenceImportInputError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function parseIngredientReferenceCsvRows(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const input = content.replace(/^\uFEFF/, '');

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += character;
      }
      continue;
    }

    if (character === '"') {
      if (cell.length !== 0) {
        throw new IngredientReferenceImportInputError('INVALID_CSV_QUOTE', 'content');
      }
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && input[index + 1] === '\n') index += 1;
      row.push(cell);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += character;
    }
  }

  if (quoted) {
    throw new IngredientReferenceImportInputError('UNTERMINATED_CSV_QUOTE', 'content');
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.length > 0)) rows.push(row);
  }
  return rows;
}

function csvRows(content: unknown): RawRow[] {
  if (typeof content !== 'string') {
    throw new IngredientReferenceImportInputError('CSV_CONTENT_MUST_BE_TEXT', 'content');
  }
  const rows = parseIngredientReferenceCsvRows(content);
  if (rows.length < 2) {
    throw new IngredientReferenceImportInputError('CSV_HEADER_OR_ROWS_MISSING', 'content');
  }
  const headers = rows[0].map((header) => header.trim());
  const normalizedHeaders = headers.map((header) => header.toLowerCase());
  if (
    headers.some((header) => !header) ||
    new Set(normalizedHeaders).size !== normalizedHeaders.length
  ) {
    throw new IngredientReferenceImportInputError('CSV_HEADERS_INVALID', 'content');
  }

  return rows.slice(1).map((cells, index) => {
    if (cells.length !== headers.length) {
      return {
        rowNumber: index + 2,
        value: { __row_error: 'CSV_COLUMN_COUNT_MISMATCH' },
      };
    }
    return {
      rowNumber: index + 2,
      value: Object.fromEntries(headers.map((header, cellIndex) => [header, cells[cellIndex]])),
    };
  });
}

function jsonRows(format: 'json' | 'manual', content: unknown): RawRow[] {
  let parsed = content;
  if (typeof content === 'string') {
    try {
      parsed = JSON.parse(content) as unknown;
    } catch {
      throw new IngredientReferenceImportInputError('INVALID_JSON', 'content');
    }
  }
  const values = Array.isArray(parsed) ? parsed : format === 'manual' ? [parsed] : null;
  if (!values || values.length === 0) {
    throw new IngredientReferenceImportInputError('JSON_RECORDS_REQUIRED', 'content');
  }
  if (values.length > MAX_IMPORT_ROWS) {
    throw new IngredientReferenceImportInputError('TOO_MANY_ROWS', 'content');
  }
  return values.map((value, index) => ({
    rowNumber: index + 1,
    value: isRecord(value) ? value : { __row_error: 'JSON_ROW_MUST_BE_OBJECT' },
  }));
}

function validateMapping(
  mapping: IngredientReferenceFieldMapping,
  format: IngredientReferenceImportRequest['inputFormat'],
  sourceCode: IngredientReferenceImportRequest['sourceCode'],
): void {
  const adapter = getIngredientReferenceImportAdapter(sourceCode);
  const supportedFields = new Set<IngredientReferenceMappedField>(adapter.supportedFields);
  if (!mapping.sourceName) {
    throw new IngredientReferenceImportInputError('SOURCE_NAME_MAPPING_REQUIRED', 'fieldMapping.sourceName');
  }
  for (const [field, path] of Object.entries(mapping)) {
    if (!supportedFields.has(field as IngredientReferenceMappedField)) {
      throw new IngredientReferenceImportInputError('FIELD_NOT_SUPPORTED_BY_SOURCE', `fieldMapping.${field}`);
    }
    if (typeof path !== 'string' || path.trim().length === 0 || path.length > 200) {
      throw new IngredientReferenceImportInputError('INVALID_FIELD_MAPPING', `fieldMapping.${field}`);
    }
    if (format !== 'csv') {
      const pathSegments = path.split('.');
      if (
        pathSegments.some(
          (segment) =>
            !segment ||
            segment === '__proto__' ||
            segment === 'prototype' ||
            segment === 'constructor',
        )
      ) {
        throw new IngredientReferenceImportInputError('INVALID_FIELD_MAPPING', `fieldMapping.${field}`);
      }
    }
  }
}

export function validateIngredientReferenceImportRequest(
  value: unknown,
): IngredientReferenceImportRequest {
  if (!isRecord(value)) {
    throw new IngredientReferenceImportInputError('IMPORT_REQUEST_INVALID', 'request');
  }
  const sourceCode = value.sourceCode;
  if (typeof sourceCode !== 'string') {
    throw new IngredientReferenceImportInputError('SOURCE_UNSUPPORTED', 'sourceCode');
  }
  try {
    getIngredientReferenceImportAdapter(sourceCode as IngredientReferenceSourceCode);
  } catch {
    throw new IngredientReferenceImportInputError('SOURCE_UNSUPPORTED', 'sourceCode');
  }
  const inputFormat = value.inputFormat;
  if (inputFormat !== 'csv' && inputFormat !== 'json' && inputFormat !== 'manual') {
    throw new IngredientReferenceImportInputError('INPUT_FORMAT_INVALID', 'inputFormat');
  }
  if (!Object.prototype.hasOwnProperty.call(value, 'content')) {
    throw new IngredientReferenceImportInputError('CONTENT_REQUIRED', 'content');
  }
  if (!isRecord(value.fieldMapping)) {
    throw new IngredientReferenceImportInputError('FIELD_MAPPING_REQUIRED', 'fieldMapping');
  }

  const request: IngredientReferenceImportRequest = {
    sourceCode: sourceCode as IngredientReferenceSourceCode,
    inputFormat,
    content: value.content,
    fieldMapping: value.fieldMapping as IngredientReferenceFieldMapping,
    ...(value.defaultSourceUrl !== undefined
      ? { defaultSourceUrl: value.defaultSourceUrl as string }
      : {}),
    ...(value.originalFilename !== undefined
      ? { originalFilename: value.originalFilename as string }
      : {}),
    ...(value.datasetVersion !== undefined
      ? { datasetVersion: value.datasetVersion as string }
      : {}),
  };
  validateMapping(request.fieldMapping, request.inputFormat, request.sourceCode);
  return request;
}

function readMappedValue(
  row: Record<string, unknown>,
  mapping: IngredientReferenceFieldMapping,
  field: IngredientReferenceMappedField,
  format: IngredientReferenceImportRequest['inputFormat'],
): unknown {
  const path = mapping[field];
  if (!path) return undefined;
  if (format === 'csv') {
    return Object.prototype.hasOwnProperty.call(row, path) ? row[path] : undefined;
  }
  let current: unknown = row;
  for (const segment of path.split('.')) {
    if (!isRecord(current) || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function optionalText(
  value: unknown,
  field: string,
  maxLength: number,
  required = false,
): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw new IngredientReferenceImportInputError('REQUIRED_FIELD_MISSING', field);
    return null;
  }
  if (typeof value !== 'string') {
    throw new IngredientReferenceImportInputError('FIELD_MUST_BE_TEXT', field);
  }
  if (value.length > maxLength) {
    throw new IngredientReferenceImportInputError('FIELD_TOO_LONG', field);
  }
  if (required && !value.trim()) {
    throw new IngredientReferenceImportInputError('REQUIRED_FIELD_MISSING', field);
  }
  return value.trim() || null;
}

function valueList(
  value: unknown,
  field: string,
  maximum: number,
  allowObjects = false,
): unknown[] {
  if (value === undefined || value === null || value === '') return [];
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split('|')
      : null;
  if (!items) throw new IngredientReferenceImportInputError('FIELD_MUST_BE_LIST', field);
  if (items.length > maximum) {
    throw new IngredientReferenceImportInputError('TOO_MANY_LIST_ITEMS', field);
  }
  const normalized = items
    .map((item) => (typeof item === 'string' ? item.trim() : item))
    .filter((item) => item !== '');
  if (
    normalized.some(
      (item) =>
        typeof item !== 'string' &&
        !(allowObjects && isRecord(item)),
    )
  ) {
    throw new IngredientReferenceImportInputError('INVALID_LIST_ITEM', field);
  }
  if (normalized.some((item) => typeof item === 'string' && item.length > 2000)) {
    throw new IngredientReferenceImportInputError('LIST_ITEM_TOO_LONG', field);
  }
  return normalized;
}

function validateSourceUrl(
  value: unknown,
  sourceCode: IngredientReferenceImportRequest['sourceCode'],
): string {
  if (typeof value !== 'string' || value.length > 2048) {
    throw new IngredientReferenceImportInputError('SOURCE_URL_REQUIRED', 'sourceUrl');
  }
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new IngredientReferenceImportInputError('SOURCE_URL_INVALID', 'sourceUrl');
  }
  const adapter = getIngredientReferenceImportAdapter(sourceCode);
  if (
    parsed.protocol !== 'https:' ||
    !adapter.allowedHosts.includes(parsed.hostname.toLowerCase()) ||
    parsed.port !== '' ||
    parsed.username ||
    parsed.password
  ) {
    throw new IngredientReferenceImportInputError('SOURCE_URL_INVALID', 'sourceUrl');
  }
  return parsed.toString();
}

function validatePublicationDate(value: unknown): string | null {
  const text = optionalText(value, 'publicationDate', 32);
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new IngredientReferenceImportInputError('PUBLICATION_DATE_INVALID', 'publicationDate');
  }
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== text) {
    throw new IngredientReferenceImportInputError('PUBLICATION_DATE_INVALID', 'publicationDate');
  }
  return text;
}

function validateNameType(value: unknown): IngredientReferenceNameInput['name_type'] {
  const nameType = typeof value === 'string' ? value.trim().toLowerCase() : 'synonym';
  if (!ALLOWED_NAME_TYPES.has(nameType)) {
    throw new IngredientReferenceImportInputError('ALTERNATIVE_NAME_TYPE_INVALID', 'alternativeNameType');
  }
  return nameType as IngredientReferenceNameInput['name_type'];
}

function normalizeRow(
  raw: RawRow,
  request: IngredientReferenceImportRequest,
  maxSourceNameLength: number,
): NormalizedIngredientReferenceRecord {
  if (typeof raw.value.__row_error === 'string') {
    throw new IngredientReferenceImportInputError(raw.value.__row_error, 'row');
  }
  const mapping = request.fieldMapping;
  const format = request.inputFormat;
  const sourceName = optionalText(
    readMappedValue(raw.value, mapping, 'sourceName', format),
    'sourceName',
    maxSourceNameLength,
    true,
  )!;
  const identifierType = optionalText(
    readMappedValue(raw.value, mapping, 'sourceIdentifierType', format),
    'sourceIdentifierType',
    100,
  );
  const identifier = optionalText(
    readMappedValue(raw.value, mapping, 'sourceIdentifier', format),
    'sourceIdentifier',
    500,
  );
  if ((identifierType === null) !== (identifier === null)) {
    throw new IngredientReferenceImportInputError('SOURCE_IDENTIFIER_INCOMPLETE', 'sourceIdentifier');
  }

  const mappedSourceUrl = readMappedValue(raw.value, mapping, 'sourceUrl', format);
  const sourceUrlValue =
    typeof mappedSourceUrl === 'string' && mappedSourceUrl.trim()
      ? mappedSourceUrl
      : request.defaultSourceUrl;
  const sourceUrl = validateSourceUrl(sourceUrlValue, request.sourceCode);
  const alternativeNames = valueList(
    readMappedValue(raw.value, mapping, 'alternativeNames', format),
    'alternativeNames',
    MAX_ALIAS_COUNT,
  ) as string[];
  const alternativeNameType = validateNameType(
    readMappedValue(raw.value, mapping, 'alternativeNameType', format),
  );
  const names: IngredientReferenceNameInput[] = [
    {
      name: sourceName,
      normalized_name: sourceName.toLowerCase(),
      name_type: 'source_name',
      language_code: null,
    },
    ...alternativeNames.map((name) => ({
      name,
      normalized_name: name.toLowerCase(),
      name_type: alternativeNameType,
      language_code: null,
    })),
  ];
  const uniqueNames = [
    ...new Map(names.map((name) => [`${name.name_type}:${name.normalized_name}`, name])).values(),
  ];
  const sourceFunctions = valueList(
    readMappedValue(raw.value, mapping, 'functions', format),
    'functions',
    MAX_REFERENCE_COUNT,
  ) as string[];
  const regulatoryReferences = valueList(
    readMappedValue(raw.value, mapping, 'regulatoryReferences', format),
    'regulatoryReferences',
    MAX_REFERENCE_COUNT,
    true,
  );
  const supportingReferences = valueList(
    readMappedValue(raw.value, mapping, 'supportingReferences', format),
    'supportingReferences',
    MAX_REFERENCE_COUNT,
    true,
  );
  const sourceDescription = optionalText(
    readMappedValue(raw.value, mapping, 'description', format),
    'description',
    20000,
  );
  const assessmentTitle = optionalText(
    readMappedValue(raw.value, mapping, 'assessmentTitle', format),
    'assessmentTitle',
    1000,
  );
  const assessmentConclusion = optionalText(
    readMappedValue(raw.value, mapping, 'assessmentConclusion', format),
    'assessmentConclusion',
    20000,
  );
  const assessmentLimitations = optionalText(
    readMappedValue(raw.value, mapping, 'assessmentLimitations', format),
    'assessmentLimitations',
    20000,
  );
  const publicationDate = validatePublicationDate(
    readMappedValue(raw.value, mapping, 'publicationDate', format),
  );
  const retrievedAt = new Date().toISOString();
  const fingerprintInput = stableStringify({
    sourceCode: request.sourceCode,
    sourceUrl,
    datasetVersion: request.datasetVersion ?? null,
    sourceIdentifierType: identifierType,
    sourceIdentifier: identifier,
    sourceName,
    names: uniqueNames,
    sourceDescription,
    sourceFunctions,
    regulatoryReferences,
    assessmentTitle,
    assessmentConclusion,
    assessmentLimitations,
    supportingReferences,
    publicationDate,
    originalRecord: raw.value,
  });
  const recordFingerprint = createHash('sha256').update(fingerprintInput).digest('hex');
  const originalRecord = raw.value;

  return {
    source_row_number: raw.rowNumber,
    source_identifier_type: identifierType,
    source_identifier: identifier,
    source_ingredient_name: sourceName,
    ingredient_id: null,
    ingredient_match_status: 'unknown',
    source_description: sourceDescription,
    source_functions: sourceFunctions,
    regulatory_references: regulatoryReferences,
    assessment_title: assessmentTitle,
    assessment_conclusion: assessmentConclusion,
    assessment_limitations: assessmentLimitations,
    supporting_references: supportingReferences,
    source_url: sourceUrl,
    publication_date: publicationDate,
    retrieved_at: retrievedAt,
    original_record: originalRecord,
    record_fingerprint: recordFingerprint,
    conflict_key: null,
    conflict_type: null,
    names: uniqueNames,
  };
}

export function parseIngredientReferenceImport(
  value: unknown,
  maxContentBytes = MAX_CONTENT_BYTES,
  maxSourceNameLength = 250,
): IngredientReferenceImportPreview {
  const request = validateIngredientReferenceImportRequest(value);
  const adapter = getIngredientReferenceImportAdapter(request.sourceCode);

  const contentText =
    typeof request.content === 'string' ? request.content : stableStringify(request.content);
  if (Buffer.byteLength(contentText, 'utf8') > maxContentBytes) {
    throw new IngredientReferenceImportInputError('CONTENT_TOO_LARGE', 'content');
  }
  if (request.defaultSourceUrl !== undefined) {
    validateSourceUrl(request.defaultSourceUrl, request.sourceCode);
  }
  if (
    request.originalFilename !== undefined &&
    (typeof request.originalFilename !== 'string' ||
      request.originalFilename.length > 255 ||
      /[\\/]/.test(request.originalFilename))
  ) {
    throw new IngredientReferenceImportInputError('FILENAME_INVALID', 'originalFilename');
  }
  if (
    request.datasetVersion !== undefined &&
    (typeof request.datasetVersion !== 'string' || request.datasetVersion.length > 120)
  ) {
    throw new IngredientReferenceImportInputError('DATASET_VERSION_INVALID', 'datasetVersion');
  }

  const rawRows =
    request.inputFormat === 'csv'
      ? csvRows(request.content)
      : jsonRows(request.inputFormat, request.content);
  if (rawRows.length > MAX_IMPORT_ROWS) {
    throw new IngredientReferenceImportInputError('TOO_MANY_ROWS', 'content');
  }

  const errors: IngredientReferenceImportError[] = [];
  const records: NormalizedIngredientReferenceRecord[] = [];
  const seenFingerprints = new Set<string>();
  let duplicateRows = 0;
  for (const row of rawRows) {
    try {
      const normalized = normalizeRow(row, request, maxSourceNameLength);
      if (seenFingerprints.has(normalized.record_fingerprint)) {
        duplicateRows += 1;
        continue;
      }
      seenFingerprints.add(normalized.record_fingerprint);
      records.push(normalized);
    } catch (error) {
      errors.push({
        row: row.rowNumber,
        field:
          error instanceof IngredientReferenceImportInputError ? error.field : 'row',
        code:
          error instanceof IngredientReferenceImportInputError ? error.code : 'ROW_INVALID',
      });
    }
  }

  const fileSha256 =
    request.inputFormat === 'manual'
      ? null
      : createHash('sha256').update(contentText).digest('hex');

  return {
    sourceCode: adapter.sourceCode,
    inputFormat: request.inputFormat,
    totalRows: rawRows.length,
    validRows: records.length,
    duplicateRows,
    conflictRows: 0,
    rejectedRows: errors.length,
    unknownIngredientRows: records.length,
    ambiguousIngredientRows: 0,
    errors,
    records,
    fileSha256,
  };
}
