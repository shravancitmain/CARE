import { createHash } from 'node:crypto';
import {
  parseIngredientReferenceCsvRows,
  parseIngredientReferenceImport,
} from '../services/ingredientReferenceImportParser.js';
import type {
  IngredientReferenceImportPreview,
  IngredientReferenceImportRequest,
} from '../types/ingredientReferenceImport.js';

export const COSING_ANNEXES = ['II', 'III', 'IV', 'V', 'VI'] as const;
export type CosIngAnnex = (typeof COSING_ANNEXES)[number];

const COSING_EXPORT_ORIGIN = 'https://api.tech.ec.europa.eu';
const MAX_ANNEX_BYTES = 900_000;
const MAX_TRANSFORMED_ANNEX_BYTES = 3_000_000;
const MAX_SOURCE_NAME_LENGTH = 4_000;
const MAX_TOTAL_RECORDS = 5_000;
const REQUEST_TIMEOUT_MS = 20_000;

export class CosIngOfficialImportError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CosIngOfficialImportError';
  }
}

function validateAnnexLabel(rows: string[][], headerIndex: number, annex: CosIngAnnex): void {
  const metadata = rows
    .slice(0, headerIndex)
    .flat()
    .join(' ')
    .toUpperCase();
  if (!new RegExp(`\\bANNEX\\s+${annex}\\b`).test(metadata)) {
    throw new CosIngOfficialImportError(
      'SOURCE_ANNEX_MISMATCH',
      `CosIng export content did not identify itself as Annex ${annex}.`,
    );
  }
}

export interface FetchedCosIngAnnex {
  annex: CosIngAnnex;
  url: string;
  csv: string;
  sha256: string;
  byteLength: number;
  lastUpdated: string | null;
  fileMetadata: string;
}

export interface CosIngOfficialImportPreview {
  request: IngredientReferenceImportRequest;
  preview: IngredientReferenceImportPreview;
  datasetVersion: string;
  sourceFiles: Array<{
    annex: CosIngAnnex;
    url: string;
    sha256: string;
    byteLength: number;
    lastUpdated: string | null;
    fileMetadata: string;
  }>;
}

function exportUrl(annex: CosIngAnnex): string {
  return `${COSING_EXPORT_ORIGIN}/cosing20/1.0/api/annexes/${annex}/export-csv`;
}

function retryDelay(response: Response, attempt: number): number {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
    return Math.min(Number(retryAfter) * 1000, 5_000);
  }
  return Math.min(500 * 2 ** (attempt - 1), 2_000);
}

async function readBoundedBody(response: Response): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_ANNEX_BYTES) {
    throw new CosIngOfficialImportError('SOURCE_RESPONSE_TOO_LARGE', 'CosIng export exceeds the size limit.');
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const body = await response.text();
    if (Buffer.byteLength(body, 'utf8') > MAX_ANNEX_BYTES) {
      throw new CosIngOfficialImportError('SOURCE_RESPONSE_TOO_LARGE', 'CosIng export exceeds the size limit.');
    }
    return body;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_ANNEX_BYTES) {
      await reader.cancel();
      throw new CosIngOfficialImportError('SOURCE_RESPONSE_TOO_LARGE', 'CosIng export exceeds the size limit.');
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function fetchOfficialCosIngExports(
  fetchImpl: typeof fetch = fetch,
  sleep: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
): Promise<FetchedCosIngAnnex[]> {
  const exports: FetchedCosIngAnnex[] = [];
  for (const annex of COSING_ANNEXES) {
    const url = exportUrl(annex);
    let completed = false;
    for (let attempt = 1; attempt <= 3 && !completed; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      let response: Response | null = null;
      try {
        response = await fetchImpl(url, {
          headers: { Accept: 'text/csv, application/csv;q=0.9, */*;q=0.1' },
          redirect: 'error',
          signal: controller.signal,
        });
        if (!response.ok) {
          const retryable = response.status === 429 || response.status >= 500;
          if (retryable && attempt < 3) {
            const delay = retryDelay(response, attempt);
            if (response.status === 429 && response.headers.has('retry-after')) {
              const retryAfter = Number(response.headers.get('retry-after'));
              if (Number.isFinite(retryAfter) && retryAfter > 5) {
                throw new CosIngOfficialImportError('SOURCE_RATE_LIMITED', 'CosIng export is temporarily rate limited.');
              }
            }
            await sleep(delay);
            continue;
          }
          throw new CosIngOfficialImportError(
            response.status === 429 ? 'SOURCE_RATE_LIMITED' : 'SOURCE_UNAVAILABLE',
            `CosIng Annex ${annex} export returned HTTP ${response.status}.`,
          );
        }

        const csv = await readBoundedBody(response);
        const rows = parseIngredientReferenceCsvRows(csv);
        const headerIndex = findHeaderRow(rows);
        validateAnnexLabel(rows, headerIndex, annex);
        const fileMetadata = rows
          .slice(0, headerIndex)
          .flat()
          .map((value) => value.trim())
          .filter(Boolean)
          .join(' · ')
          .slice(0, 1_000);
        const lastUpdated = fileMetadata.match(/last\s+update\s*:?\s*([^·]+)/i)?.[1]?.trim() ?? null;
        const sha256 = createHash('sha256').update(csv, 'utf8').digest('hex');
        exports.push({
          annex,
          url,
          csv,
          sha256,
          byteLength: Buffer.byteLength(csv, 'utf8'),
          lastUpdated,
          fileMetadata,
        });
        completed = true;
      } catch (error) {
        if (error instanceof CosIngOfficialImportError) throw error;
        if (attempt === 3) {
          const code = controller.signal.aborted ? 'SOURCE_TIMEOUT' : 'SOURCE_UNAVAILABLE';
          throw new CosIngOfficialImportError(
            code,
            `Unable to retrieve CosIng Annex ${annex} export.`,
          );
        }
        await sleep(Math.min(500 * 2 ** (attempt - 1), 2_000));
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  return exports;
}

function normalizeHeader(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function findHeaderRow(rows: string[][]): number {
  const limit = Math.min(rows.length, 20);
  for (let index = 0; index < limit; index += 1) {
    const headers = rows[index].map(normalizeHeader);
    if (
      headers.includes('reference number') &&
      headers.some((header) =>
        [
          'chemical name / inn',
          'name of common ingredients glossary',
          'identified ingredients or substances e.g.',
        ].includes(header),
      )
    ) {
      return index;
    }
  }
  throw new CosIngOfficialImportError(
    'SOURCE_FORMAT_UNRECOGNIZED',
    'CosIng export does not contain the expected annex column headers.',
  );
}

function columnValue(row: Record<string, unknown>, ...names: string[]): string {
  for (const [key, value] of Object.entries(row)) {
    if (names.includes(normalizeHeader(key)) && typeof value === 'string') {
      return value.trim();
    }
  }
  return '';
}

function splitNames(value: string, separators: RegExp): string[] {
  return [...new Set(value.split(separators).map((name) => name.trim()).filter(Boolean))];
}

function identifierValues(value: string): string[] {
  return splitNames(value, /\s*\/\s*|;\s*|,\s*/);
}

function rowToRecord(
  annex: CosIngAnnex,
  url: string,
  headers: string[],
  values: string[],
  rowNumber: number,
): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (let index = 0; index < headers.length; index += 1) {
    const key = headers[index].trim();
    if (key) row[key] = values[index] ?? '';
  }

  const referenceNumber = columnValue(row, 'reference number');
  const chemicalName = columnValue(row, 'chemical name / inn');
  const commonName = columnValue(row, 'name of common ingredients glossary');
  const identifiedIngredients = columnValue(
    row,
    'identified ingredients or substances e.g.',
  );
  const commonNames = splitNames(commonName, /\s+\/\s+|;\s*/);
  const identifiedNames = splitNames(identifiedIngredients, /[,;]\s*/);
  const subjects = commonNames.length ? commonNames : identifiedNames;
  const sourceName =
    subjects.length === 1
      ? subjects[0]
      : chemicalName || subjects.join(' / ');

  const casValues = identifierValues(columnValue(row, 'cas no', 'cas number'));
  const ecValues = identifierValues(columnValue(row, 'ec no', 'ec number'));
  const matchIdentifiers =
    subjects.length <= 1
      ? [
          ...(casValues.length === 1 ? [{ type: 'cas', value: casValues[0] }] : []),
          ...(ecValues.length === 1 ? [{ type: 'ec', value: ecValues[0] }] : []),
        ]
      : [];
  const sourceUpdateDate = columnValue(row, 'update date') || null;
  const identityHeaders = new Set([
    'reference number',
    'chemical name / inn',
    'name of common ingredients glossary',
    'cas no',
    'cas number',
    'ec no',
    'ec number',
    'iupac name',
    'identified ingredients or substances e.g.',
  ]);
  const regulatoryDetails = Object.fromEntries(
    Object.entries(row).filter(
      ([key, value]) =>
        !identityHeaders.has(normalizeHeader(key)) &&
        typeof value === 'string' &&
        value.trim(),
    ),
  );
  const regulatoryReference = {
    source: 'European Commission CosIng',
    jurisdiction: 'EU',
    annex: `Annex ${annex}`,
    referenceNumber,
    sourceUpdateDate,
    sourceUrl: url,
    details: regulatoryDetails,
  };

  return {
    ...row,
    _care_source_name: sourceName,
    _care_source_url: url,
    _care_source_identifier_type: 'cosing_annex_reference',
    _care_source_identifier: `${annex}:${referenceNumber}`,
    _care_regulatory_references: [regulatoryReference],
    _care_match_identifiers: matchIdentifiers,
    _care_name_matching_allowed: subjects.length === 1,
    _care_multiple_subjects: subjects.length > 1,
    _care_annex: annex,
    _care_source_row_number: rowNumber,
    ...(!referenceNumber || !sourceName
      ? { __row_error: 'REQUIRED_FIELD_MISSING' }
      : {}),
  };
}

export function parseOfficialCosIngAnnex(
  input: Pick<FetchedCosIngAnnex, 'annex' | 'url' | 'csv'>,
): {
  request: IngredientReferenceImportRequest;
  preview: IngredientReferenceImportPreview;
  fileMetadata: string;
  lastUpdated: string | null;
} {
  const rows = parseIngredientReferenceCsvRows(input.csv);
  const headerIndex = findHeaderRow(rows);
  validateAnnexLabel(rows, headerIndex, input.annex);
  const headers = rows[headerIndex].map((header) => header.trim());
  const records = rows
    .slice(headerIndex + 1)
    .map((values, index) =>
      rowToRecord(input.annex, input.url, headers, values, headerIndex + index + 2),
    );
  if (records.length === 0) {
    throw new CosIngOfficialImportError(
      'SOURCE_DATA_EMPTY',
      `CosIng Annex ${input.annex} export contains no usable records.`,
    );
  }

  const request: IngredientReferenceImportRequest = {
    sourceCode: 'cosing',
    inputFormat: 'json',
    content: records,
    defaultSourceUrl: input.url,
    originalFilename: `CosIng_Annex_${input.annex}.csv`,
    fieldMapping: {
      sourceName: '_care_source_name',
      sourceUrl: '_care_source_url',
      sourceIdentifierType: '_care_source_identifier_type',
      sourceIdentifier: '_care_source_identifier',
      regulatoryReferences: '_care_regulatory_references',
    },
  };
  const parsedRows = parseIngredientReferenceImport(
    request,
    MAX_TRANSFORMED_ANNEX_BYTES,
    MAX_SOURCE_NAME_LENGTH,
  );
  const metadataRows = rows.slice(0, headerIndex);
  const fileMetadata = metadataRows
    .flat()
    .map((value) => value.trim())
    .filter(Boolean)
    .join(' · ')
    .slice(0, 1_000);
  const lastUpdated = fileMetadata.match(/last\s+update\s*:?\s*([^·]+)/i)?.[1]?.trim() ?? null;
  return { request, preview: parsedRows, fileMetadata, lastUpdated };
}

export function combineOfficialCosIngImports(
  files: FetchedCosIngAnnex[],
): CosIngOfficialImportPreview {
  if (
    files.length !== COSING_ANNEXES.length ||
    new Set(files.map((file) => file.annex)).size !== COSING_ANNEXES.length ||
    COSING_ANNEXES.some((annex) => !files.some((file) => file.annex === annex))
  ) {
    throw new CosIngOfficialImportError('SOURCE_SET_INCOMPLETE', 'All five official CosIng annexes are required.');
  }
  const parsed = files.map((file) => parseOfficialCosIngAnnex(file));
  const totalRows = parsed.reduce((total, item) => total + item.preview.totalRows, 0);
  const records = parsed.flatMap((item) => item.preview.records);
  if (records.length > MAX_TOTAL_RECORDS) {
    throw new CosIngOfficialImportError('TOO_MANY_ROWS', 'CosIng annex exports exceed the import row limit.');
  }
  const fileSha256 = createHash('sha256');
  for (const file of files) {
    fileSha256.update(file.annex).update('\0').update(file.sha256).update('\0');
  }
  const sourceFiles = files.map((file) => ({
    annex: file.annex,
    url: file.url,
    sha256: file.sha256,
    byteLength: file.byteLength,
    lastUpdated: file.lastUpdated,
    fileMetadata: file.fileMetadata,
  }));
  const datasetVersion = parsed
    .map(({ request, fileMetadata, lastUpdated }) => {
      const annex = request.originalFilename?.match(/Annex_([IVX]+)/)?.[1] ?? '';
      return `${annex}:${fileMetadata || lastUpdated || 'source metadata not supplied'}`;
    })
    .join('; ');
  const request: IngredientReferenceImportRequest = {
    sourceCode: 'cosing',
    inputFormat: 'csv',
    content: '',
    fieldMapping: {},
    originalFilename: 'CosIng_Annexes_II-VI_official_exports.csv',
    datasetVersion,
  };
  const preview: IngredientReferenceImportPreview = {
    sourceCode: 'cosing',
    inputFormat: 'csv',
    totalRows,
    validRows: records.length,
    duplicateRows: parsed.reduce((total, item) => total + item.preview.duplicateRows, 0),
    conflictRows: 0,
    rejectedRows: parsed.reduce((total, item) => total + item.preview.rejectedRows, 0),
    unknownIngredientRows: records.length,
    ambiguousIngredientRows: 0,
    errors: parsed.flatMap((item) => item.preview.errors),
    records,
    fileSha256: fileSha256.digest('hex'),
  };
  return { request, preview, datasetVersion, sourceFiles };
}
