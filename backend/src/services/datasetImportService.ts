import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, gunzipSync } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CIR_COLLECTION_VERSION_PREFIX,
  findCirPageCollectionRelativePath,
  getCirPageCollectionRelativePathFromFiles,
  inspectCirPageCollection,
} from './cirPageCollection.js';
import {
  CIR_SOURCE_NAME,
  isJsonFileWithinSmallDatasetLimit,
  mergeCirAnnotationRecords,
  mergeCirAnnotationFiles,
  streamJsonArrayFile,
  type CirAnnotationSourceRecord,
  type CirHeading,
  type MergedCirAnnotation,
} from './datasetImportParser.js';

// Reconciliation treats successful jobs as complete source snapshots. FDA
// counts are checked against source metadata; CIR completeness relies on the
// operator supplying the full official paired exports because no count is present.
const DATASET_FILES = {
  fda_srs: [
    {
      fileName: 'other-substance-0001-of-0001.json',
      sourceUrl: 'https://open.fda.gov/apis/other/substance/',
    },
  ],
  fda_unii: [
    {
      fileName: 'other-unii-0001-of-0001.json',
      sourceUrl: 'https://open.fda.gov/apis/other/unii/',
    },
  ],
  pubchem_cir: [
    {
      fileName: 'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Cosmetics-Compound.json',
      sourceUrl: 'https://pubchem.ncbi.nlm.nih.gov/',
    },
    {
      fileName: 'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Uses-Compound.json',
      sourceUrl: 'https://pubchem.ncbi.nlm.nih.gov/',
    },
  ],
} as const;

export type DatasetCode = keyof typeof DATASET_FILES;
export type PrototypeDatasetCode = 'fda_unii' | 'pubchem_cir';

export const PROTOTYPE_DATASET_CODES: readonly PrototypeDatasetCode[] = [
  'fda_unii',
  'pubchem_cir',
];

export function getCirFileHeading(fileName: string): 'Cosmetics' | 'Uses' | null {
  for (const heading of ['Cosmetics', 'Uses'] as const) {
    const definition = heading === 'Cosmetics'
      ? DATASET_FILES.pubchem_cir[0]
      : DATASET_FILES.pubchem_cir[1];
    if (
      fileName === definition.fileName ||
      fileName === `${definition.fileName}.gz`
    ) {
      return heading;
    }
  }
  return null;
}

export function parseCirSourceFile(fileName: string, sourceBytes: Buffer): unknown {
  if (!getCirFileHeading(fileName)) {
    throw new Error('CIR import contains an unexpected source file.');
  }
  if (!isJsonFileWithinSmallDatasetLimit(sourceBytes.length)) {
    throw new Error('CIR annotation files exceed the configured small-file limit.');
  }
  const content = fileName.endsWith('.gz')
    ? gunzipSync(sourceBytes, { maxOutputLength: 16 * 1024 * 1024 })
    : sourceBytes;
  return JSON.parse(content.toString('utf8').replace(/^\uFEFF/, '')) as unknown;
}

const MAX_IMPORT_BATCH_BYTES = 512 * 1024;
const MAX_IMPORT_BATCH_RECORDS = 100;

export interface DatasetFileOption {
  fileName: string;
  relativePath: string;
  byteLength: number;
  sourceUrl: string;
  sha256?: string;
}

export interface DatasetOption {
  code: DatasetCode;
  name: string;
  description: string;
  files: DatasetFileOption[];
  ready: boolean;
  note: string;
  format?: 'legacy' | 'page_collection';
  datasetVersion?: string;
}

export interface DatasetImportJob {
  id: string;
  dataset_code: DatasetCode;
  dataset_version: string | null;
  worker_id: string;
  status: string;
  checkpoint: Record<string, unknown>;
  failed_records: number;
}

export interface DatasetImportFile {
  id: string;
  job_id: string;
  file_name: string;
  relative_path: string;
  byte_length: number;
  source_url: string;
  sha256: string | null;
  content_sha256_verified_at?: string | null;
}

interface FailureInput {
  source_row_number: number;
  source_record_key?: string;
  error_code: string;
  details: Record<string, unknown>;
}

export class DatasetImportRecoveryError extends Error {
  constructor(
    readonly code: 'DATASET_SOURCE_CHECKSUM_MISSING' | 'DATASET_SOURCE_CHECKSUM_MISMATCH' | 'DATASET_SOURCE_FILE_INVALID',
  ) {
    super(code);
    this.name = 'DatasetImportRecoveryError';
  }
}

class DatasetImportOperationError extends Error {
  constructor(
    readonly operationStage: string,
    readonly originalError: unknown,
  ) {
    super('Dataset import operation failed.');
    this.name = 'DatasetImportOperationError';
  }
}

const datasetMetadata: Record<DatasetCode, { name: string; description: string; note: string }> = {
  fda_srs: {
    name: 'FDA SRS Substance export',
    description: 'Broad FDA Substance Registration System source observations.',
    note: 'Records remain staged FDA observations; UNII, names, CAS and PubChem codes are not CARE-approved identities.',
  },
  fda_unii: {
    name: 'FDA UNII/name listing',
    description: 'Source-reported names associated with FDA UNIIs.',
    note: 'Repeated UNIIs are retained as one-to-many name observations; names are not automatically approved as aliases.',
  },
  pubchem_cir: {
    name: 'PubChem CIR annotations',
    description: 'Paired PubChem PUG View Cosmetics and Uses annotation exports.',
    note: 'Imported to private staging only. CIR reuse terms have not been confirmed; no content is published to normal user views.',
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPrototypeDatasetCode(value: unknown): value is PrototypeDatasetCode {
  return typeof value === 'string'
    && (PROTOTYPE_DATASET_CODES as readonly string[]).includes(value);
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function boundedJson(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (typeof value === 'string') return value.length <= 2048 ? value : value.slice(0, 2048);
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => boundedJson(item, depth + 1));
  if (!isRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (/molfile|attachment|image|filecontent/i.test(key)) continue;
    result[key] = boundedJson(item, depth + 1);
  }
  return result;
}

function collectUrlValues(value: unknown, keyName: string, output: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectUrlValues(item, keyName, output);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (key.toLowerCase() === keyName.toLowerCase() && typeof item === 'string' && /^https?:\/\//i.test(item)) {
      output.add(item);
    } else {
      collectUrlValues(item, keyName, output);
    }
  }
}

async function findDatasetFile(
  root: string,
  fileName: string,
  structuredDirectory?: string,
): Promise<DatasetFileOption | null> {
  const compressedName = `${fileName}.gz`;
  const candidates = [
    fileName,
    compressedName,
    path.join(fileName, fileName),
    path.join(fileName, compressedName),
    ...(structuredDirectory
      ? [
          path.join(structuredDirectory, fileName),
          path.join(structuredDirectory, compressedName),
        ]
      : []),
  ];
  const found: DatasetFileOption[] = [];
  for (const relativePath of candidates) {
    const candidatePath = path.resolve(root, relativePath);
    let resolved: string;
    try {
      resolved = await realpath(candidatePath);
    } catch (error) {
      const code = isRecord(error) ? error.code : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      throw error;
    }
    const relativeResolvedPath = path.relative(root, resolved);
    if (
      relativeResolvedPath === '..' ||
      relativeResolvedPath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativeResolvedPath)
    ) {
      throw new Error(
        `Dataset source ${relativePath} resolves outside the configured import directory.`,
      );
    }
    const metadata = await stat(resolved);
    if (!metadata.isFile()) continue;
    found.push({
      fileName: path.basename(relativePath),
      relativePath,
      byteLength: metadata.size,
      sourceUrl: '',
    });
  }
  if (found.length > 1) {
    throw new Error(
      `Multiple copies of ${fileName} were found (${found.map((file) => file.relativePath).join(', ')}). ` +
        'Keep one source file in the import directory.',
    );
  }
  return found[0] ?? null;
}

async function findLegacyCirFiles(root: string): Promise<DatasetFileOption[]> {
  const files: DatasetFileOption[] = [];
  for (const definition of DATASET_FILES.pubchem_cir) {
    const file = await findDatasetFile(root, definition.fileName);
    if (file) files.push({ ...file, sourceUrl: definition.sourceUrl });
  }
  return files;
}

export async function listDatasetImportOptions(directory: string): Promise<DatasetOption[]> {
  const root = await realpath(directory);
  const result: DatasetOption[] = [];
  for (const code of PROTOTYPE_DATASET_CODES) {
    const metadata = datasetMetadata[code];
    if (code === 'fda_unii') {
      const definition = DATASET_FILES.fda_unii[0];
      try {
        const file = await findDatasetFile(root, definition.fileName, 'fda-unii');
        result.push({
          code,
          ...metadata,
          files: file ? [{ ...file, sourceUrl: definition.sourceUrl }] : [],
          ready: file !== null,
          note: file
            ? metadata.note
            : `FDA UNII source not found. Place ${definition.fileName} or ${definition.fileName}.gz at the import root or under fda-unii/.`,
        });
      } catch (error) {
        result.push({
          code,
          ...metadata,
          files: [],
          ready: false,
          note: error instanceof Error
            ? `FDA UNII source discovery failed: ${error.message}`
            : 'FDA UNII source discovery failed.',
        });
      }
      continue;
    }

    if (code === 'pubchem_cir') {
      let collectionRelativePath: string | null;
      try {
        collectionRelativePath = await findCirPageCollectionRelativePath(root);
      } catch (error) {
        result.push({
          code,
          ...metadata,
          files: [],
          ready: false,
          note: error instanceof Error ? error.message : 'CIR collection discovery failed.',
          format: 'page_collection',
        });
        continue;
      }
      if (collectionRelativePath !== null) {
        try {
          const collection = await inspectCirPageCollection(root, collectionRelativePath);
          const legacyFiles = await findLegacyCirFiles(root);
          const legacyNote = legacyFiles.length
            ? ` Legacy CIR input${legacyFiles.length === 1 ? '' : 's'} also found (${legacyFiles.map((file) => file.relativePath).join(', ')}) and ignored; the manifest-validated page collection takes precedence.`
            : '';
          result.push({
            code,
            ...metadata,
            files: collection.files.map((file) => ({
              fileName: file.file_name,
              relativePath: file.relative_path,
              byteLength: file.byte_length,
              sourceUrl: file.source_url,
              sha256: file.sha256 ?? undefined,
            })),
            ready: true,
            note: `Complete manifest-validated CIR page collection selected. The PubChem source filter is experimentally observed, not a documented API guarantee; retrieval completeness does not establish a frozen snapshot.${legacyNote}`,
            format: 'page_collection',
            datasetVersion: `${CIR_COLLECTION_VERSION_PREFIX}${collection.manifestSha256}`,
          });
        } catch (error) {
          result.push({
            code,
            ...metadata,
            files: [],
            ready: false,
            note: error instanceof Error
              ? `CIR collection discovery/validation failed: ${error.message}`
              : 'CIR collection discovery/validation failed.',
            format: 'page_collection',
          });
        }
        continue;
      }
    }

    const fileDefinitions = DATASET_FILES[code];
    let files: DatasetFileOption[];
    let discoveryError: string | null = null;
    if (code === 'pubchem_cir') {
      try {
        files = await findLegacyCirFiles(root);
      } catch (error) {
        files = [];
        discoveryError = error instanceof Error ? error.message : 'Unknown source discovery error.';
      }
    } else {
      files = [];
    }
    result.push({
      code,
      ...metadata,
      files,
      ready: discoveryError === null && files.length === fileDefinitions.length,
      ...(discoveryError
        ? { note: `Legacy CIR source discovery failed: ${discoveryError}` }
        : files.length !== fileDefinitions.length
          ? {
              note: 'Legacy CIR input pair is incomplete. Both Cosmetics and Uses files are required; a page collection without a valid manifest is not used as a fallback.',
            }
          : {}),
      ...(code === 'pubchem_cir' ? { format: 'legacy' as const } : {}),
    });
  }
  return result;
}

export async function createDatasetImportJob(
  adminClient: SupabaseClient,
  createdBy: string,
  directory: string,
  datasetCode: unknown,
): Promise<string> {
  if (!isPrototypeDatasetCode(datasetCode)) throw new Error('Unsupported dataset code.');
  const options = await listDatasetImportOptions(directory);
  const dataset = options.find((item) => item.code === datasetCode);
  if (!dataset?.ready) throw new Error('Required dataset file(s) are not available.');
  const files = dataset.files.map((file) => ({
    file_name: file.fileName,
    relative_path: file.relativePath,
    byte_length: file.byteLength,
    source_url: file.sourceUrl,
  }));
  const rpcArguments: Record<string, unknown> = {
    p_dataset_code: datasetCode,
    p_created_by: createdBy,
    p_files: files,
  };
  if (dataset.datasetVersion) rpcArguments.p_dataset_version = dataset.datasetVersion;
  const { data, error } = await adminClient.rpc('create_ingredient_dataset_import_job', rpcArguments);
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('Dataset import job creation returned an invalid ID.');
  return data;
}

function normalizeSrsRecord(
  value: Record<string, unknown>,
  rowNumber: number,
  sourceVersion: string | null,
): Record<string, unknown> | null {
  const sourceUuid = typeof value.uuid === 'string' ? value.uuid.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sourceUuid)) {
    return null;
  }
  const validationWarnings: string[] = [];
  if (typeof value.unii === 'string' && !/^[A-Z0-9]{10}$/.test(value.unii)) {
    validationWarnings.push('UNII_FORMAT_INVALID');
  }
  const codes = Array.isArray(value.codes) ? value.codes : [];
  for (const code of codes) {
    if (!isRecord(code) || typeof code.code_system !== 'string' || typeof code.code !== 'string') {
      validationWarnings.push('EXTERNAL_CODE_SHAPE_UNRECOGNIZED');
    } else if (code.code_system.toUpperCase() === 'PUBCHEM' && !/^[0-9]+$/.test(code.code)) {
      validationWarnings.push('PUBCHEM_CODE_NOT_NUMERIC');
    }
  }
  return {
    source_uuid: sourceUuid,
    source_version:
      typeof value.version === 'string' || typeof value.version === 'number'
        ? String(value.version)
        : sourceVersion ?? 'unknown',
    unii: typeof value.unii === 'string' ? value.unii : null,
    substance_class: typeof value.substance_class === 'string' ? value.substance_class : null,
    definition_type: typeof value.definition_type === 'string' ? value.definition_type : null,
    definition_level: typeof value.definition_level === 'string' ? value.definition_level : null,
    names: Array.isArray(value.names) ? boundedJson(value.names) : [],
    external_codes: boundedJson(codes),
    source_references: Array.isArray(value.references) ? boundedJson(value.references) : [],
    relationships: Array.isArray(value.relationships) ? boundedJson(value.relationships) : [],
    structure_summary: isRecord(value.structure) ? boundedJson(value.structure) : {},
    properties: Array.isArray(value.properties) ? boundedJson(value.properties) : [],
    class_specific: boundedJson(
      Object.fromEntries(
        [
          'polymer',
          'structurally_diverse',
          'protein',
          'nucleic_acid',
          'mixture',
          'specifiedSubstance',
          'moieties',
          'modifications',
        ]
          .filter((key) => value[key] !== undefined)
          .map((key) => [key, value[key]]),
      ),
    ),
    validation_warnings: [...new Set(validationWarnings)],
    source_row_number: rowNumber,
    record_fingerprint: digest(value),
  };
}

function normalizeUniiRecord(
  value: Record<string, unknown>,
  rowNumber: number,
): Array<Record<string, unknown>> {
  const unii = typeof value.unii === 'string' ? value.unii.trim() : '';
  const rawNames = Array.isArray(value.substance_name)
    ? value.substance_name
    : [value.substance_name];
  if (!/^[A-Z0-9]{10}$/.test(unii)) return [];
  return rawNames
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
    .map((name) => {
      const normalizedName = name.trim().toLocaleLowerCase('en-US');
      return {
        unii,
        substance_name: name.trim(),
        source_row_number: rowNumber,
        record_fingerprint: digest({ unii, name: name.trim() }),
        normalized_name: normalizedName,
      };
    });
}

export async function persistDatasetImportBatch(
  adminClient: SupabaseClient,
  jobId: string,
  fileId: string,
  datasetCode: DatasetCode,
  records: Record<string, unknown>[],
  failures: FailureInput[],
  checkpoint: Record<string, unknown>,
  workerId: string,
): Promise<void> {
  const hasCheckpointCounts =
    Number(checkpoint.duplicate_delta ?? 0) > 0;
  if (!records.length && !failures.length && !hasCheckpointCounts) return;
  const batchId = randomUUID();
  const payloadSha256 = datasetImportBatchPayloadHash(
    jobId,
    fileId,
    datasetCode,
    records,
    failures,
    checkpoint,
  );
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let batchError: unknown;
    try {
      const { error } = await adminClient.rpc('persist_ingredient_dataset_import_batch', {
        p_job_id: jobId,
        p_file_id: fileId,
        p_dataset_code: datasetCode,
        p_records: records,
        p_failures: failures,
        p_checkpoint: checkpoint,
        p_payload_sha256: payloadSha256,
        p_worker_id: workerId,
        p_batch_id: batchId,
      });
      if (!error) return;
      batchError = error;
    } catch (error) {
      batchError = error;
    }
    if (!isRetryableDatasetError(batchError) || attempt === 2) {
      throw new DatasetImportOperationError('persist_batch_rpc', batchError);
    }
    await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
  }
}

export function datasetImportBatchPayloadHash(
  jobId: string,
  fileId: string,
  datasetCode: DatasetCode,
  records: Record<string, unknown>[],
  failures: FailureInput[],
  checkpoint: Record<string, unknown>,
): string {
  return createHash('sha256')
    .update(stableJson({ jobId, fileId, datasetCode, records, failures, checkpoint }))
    .digest('hex');
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isRecord(value)) {
    const properties = Object.entries(value)
      .filter(([, propertyValue]) => propertyValue !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, propertyValue]) => `${JSON.stringify(key)}:${stableJson(propertyValue)}`);
    return `{${properties.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function assertFullOpenFdaSnapshot(
  expectedRecordCount: number | null,
  actualRecordCount: number,
): void {
  if (expectedRecordCount === null || expectedRecordCount !== actualRecordCount) {
    throw new Error('FDA import is not a verifiable full snapshot.');
  }
}

export function resumeRowFromCheckpoint(
  checkpoint: Record<string, unknown>,
  fileIndex: number,
): number {
  const savedFileIndex = Number(checkpoint.file_index ?? -1);
  return savedFileIndex === fileIndex
    ? Number(checkpoint.record_number ?? 0)
    : 0;
}

function isRetryableDatasetError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = typeof error.code === 'string' ? error.code : '';
  if (/^\d{5}$/.test(code)) {
    return ['40001', '40P01', '55P03'].includes(code);
  }
  const status = typeof error.status === 'number' ? error.status : null;
  if ([408, 425, 429, 502, 503, 504].includes(status ?? -1)) return true;
  if (isRetryableNetworkCode(code)) return true;
  return isRecord(error.cause) &&
    typeof error.cause.code === 'string' &&
    isRetryableNetworkCode(error.cause.code);
}

function isRetryableNetworkCode(code: string): boolean {
  return [
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT',
  ].includes(code);
}

function safeDatasetErrorSummary(error: unknown): Record<string, string> {
  const operationError =
    error instanceof DatasetImportOperationError ? error.originalError : error;
  const summary: Record<string, string> = {
    code: 'IMPORT_FAILED',
    errorType: operationError instanceof Error ? operationError.name : 'UnknownError',
  };
  if (error instanceof DatasetImportOperationError) {
    summary.operationStage = error.operationStage;
  }
  if (
    isRecord(operationError) &&
    typeof operationError.code === 'string' &&
    /^[A-Z0-9_-]{1,40}$/.test(operationError.code)
  ) {
    summary.diagnosticCode = operationError.code;
  }
  return summary;
}

async function hashFileSha256(
  filePath: string,
  onChunk?: () => Promise<void>,
): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
    await onChunk?.();
  }
  return hash.digest('hex');
}

export async function verifyDatasetImportSourceChecksum(
  directory: string,
  relativePath: string,
  expectedByteLength: number,
  expectedSha256: string | null,
): Promise<string> {
  if (!expectedSha256 || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new DatasetImportRecoveryError('DATASET_SOURCE_CHECKSUM_MISSING');
  }
  const root = await realpath(directory);
  const candidatePath = path.resolve(root, relativePath);
  const resolved = await realpath(candidatePath);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new DatasetImportRecoveryError('DATASET_SOURCE_FILE_INVALID');
  }
  const metadata = await stat(resolved);
  if (!metadata.isFile() || metadata.size !== expectedByteLength) {
    throw new DatasetImportRecoveryError('DATASET_SOURCE_CHECKSUM_MISMATCH');
  }
  const actualSha256 = await hashFileSha256(resolved);
  if (actualSha256 !== expectedSha256) {
    throw new DatasetImportRecoveryError('DATASET_SOURCE_CHECKSUM_MISMATCH');
  }
  return actualSha256;
}

export interface VerifiedDatasetImportSource {
  file_id: string;
  sha256: string;
  manifest_sha256?: string;
}

export async function verifyDatasetImportRecoverySources(
  directory: string,
  job: DatasetImportJob,
  files: DatasetImportFile[],
): Promise<VerifiedDatasetImportSource[]> {
  if (job.dataset_code === 'fda_unii') {
    if (files.length !== 1) {
      throw new DatasetImportRecoveryError('DATASET_SOURCE_FILE_INVALID');
    }
    const file = files[0];
    const sha256 = await verifyDatasetImportSourceChecksum(
      directory,
      file.relative_path,
      file.byte_length,
      file.sha256,
    );
    return [{ file_id: file.id, sha256 }];
  }

  if (job.dataset_code !== 'pubchem_cir' || files.length !== 14) {
    throw new DatasetImportRecoveryError('DATASET_SOURCE_FILE_INVALID');
  }
  if (!job.dataset_version?.startsWith(CIR_COLLECTION_VERSION_PREFIX)) {
    throw new DatasetImportRecoveryError('DATASET_SOURCE_CHECKSUM_MISSING');
  }
  const expectedManifestSha256 =
    job.dataset_version.slice(CIR_COLLECTION_VERSION_PREFIX.length);
  const root = await realpath(directory);
  const collectionRelativePath = getCirPageCollectionRelativePathFromFiles(files);
  const inspection = await inspectCirPageCollection(root, collectionRelativePath, {
    includeRecords: false,
    expectedManifestSha256,
    sourceFiles: files,
  });

  const verified: VerifiedDatasetImportSource[] = [];
  for (const file of files) {
    const sha256 = await verifyDatasetImportSourceChecksum(
      directory,
      file.relative_path,
      file.byte_length,
      file.sha256,
    );
    verified.push({
      file_id: file.id,
      sha256,
      manifest_sha256: inspection.manifestSha256,
    });
  }
  return verified;
}

async function pinDatasetFileHash(
  adminClient: SupabaseClient,
  file: DatasetImportFile,
  filePath: string,
  jobId: string,
  workerId: string,
): Promise<string> {
  const metadata = await stat(filePath);
  if (metadata.size !== file.byte_length) {
    throw new Error('Dataset file size changed after the import job was created.');
  }
  let lastHeartbeat = Date.now();
  const fingerprint = await hashFileSha256(filePath, async () => {
    if (Date.now() - lastHeartbeat < 30_000) return;
    const now = new Date();
    const { data, error } = await adminClient
      .from('ingredient_dataset_import_jobs')
      .update({
        last_heartbeat_at: now.toISOString(),
        lease_expires_at: new Date(now.getTime() + 2 * 60_000).toISOString(),
      })
      .eq('id', jobId)
      .eq('status', 'processing')
      .eq('worker_id', workerId)
      .select('id')
      .maybeSingle();
    if (error) {
      throw new DatasetImportOperationError('renew_worker_lease_during_checksum', error);
    }
    if (!data) throw new Error('DATASET_JOB_LEASE_LOST');
    lastHeartbeat = now.getTime();
  });
  if (file.sha256 && file.sha256 !== fingerprint) {
    throw new Error('Dataset file checksum does not match the saved import checkpoint.');
  }
  if (!file.sha256) {
    const { error } = await adminClient
      .from('ingredient_dataset_import_files')
      .update({ sha256: fingerprint })
      .eq('id', file.id)
      .is('sha256', null);
    if (error) throw new DatasetImportOperationError('persist_source_checksum', error);
  }
  const { data, error } = await adminClient
    .from('ingredient_dataset_import_files')
    .select('sha256')
    .eq('id', file.id)
    .maybeSingle();
  if (error) throw new DatasetImportOperationError('verify_persisted_source_checksum', error);
  if (data?.sha256 !== fingerprint) {
    throw new Error('Dataset file checksum could not be pinned to the import job.');
  }
  return fingerprint;
}

async function createVerifiedDatasetSnapshot(
  adminClient: SupabaseClient,
  file: DatasetImportFile,
  filePath: string,
  jobId: string,
  workerId: string,
): Promise<{ directory: string; filePath: string; sha256: string }> {
  const metadata = await stat(filePath);
  if (!metadata.isFile() || metadata.size !== file.byte_length) {
    throw new Error('Dataset file size changed after the import job was created.');
  }
  const snapshotDirectory = await mkdtemp(path.join(tmpdir(), 'care-dataset-import-'));
  const snapshotPath = path.join(snapshotDirectory, path.basename(filePath));
  const hash = createHash('sha256');
  let lastHeartbeat = Date.now();
  const hashAndRenewLease = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      if (Date.now() - lastHeartbeat < 30_000) {
        callback(null, chunk);
        return;
      }
      const now = new Date();
      void adminClient
        .from('ingredient_dataset_import_jobs')
        .update({
          last_heartbeat_at: now.toISOString(),
          lease_expires_at: new Date(now.getTime() + 2 * 60_000).toISOString(),
        })
        .eq('id', jobId)
        .eq('status', 'processing')
        .eq('worker_id', workerId)
        .select('id')
        .maybeSingle()
        .then(({ data, error }) => {
          if (error) {
            throw new DatasetImportOperationError('renew_worker_lease_during_snapshot', error);
          }
          if (!data) throw new Error('DATASET_JOB_LEASE_LOST');
          lastHeartbeat = now.getTime();
        })
        .then(
          () => callback(null, chunk),
          (error: unknown) =>
            callback(error instanceof Error ? error : new Error('Worker lease renewal failed.')),
        );
    },
  });

  try {
    await pipeline(
      createReadStream(filePath),
      hashAndRenewLease,
      createWriteStream(snapshotPath, { flags: 'wx', mode: 0o600 }),
    );
    const snapshotMetadata = await stat(snapshotPath);
    if (snapshotMetadata.size !== file.byte_length) {
      throw new Error('Dataset file size changed while the import snapshot was created.');
    }
    const fingerprint = hash.digest('hex');
    if (file.sha256 && file.sha256 !== fingerprint) {
      throw new Error('Dataset file checksum does not match the saved import checkpoint.');
    }
    if (!file.sha256) {
      const { error } = await adminClient
        .from('ingredient_dataset_import_files')
        .update({ sha256: fingerprint })
        .eq('id', file.id)
        .is('sha256', null);
      if (error) throw new DatasetImportOperationError('persist_source_checksum', error);
    }
    const { data, error } = await adminClient
      .from('ingredient_dataset_import_files')
      .select('sha256')
      .eq('id', file.id)
      .maybeSingle();
    if (error) throw new DatasetImportOperationError('verify_persisted_source_checksum', error);
    if (data?.sha256 !== fingerprint) {
      throw new Error('Dataset file checksum could not be pinned to the import job.');
    }
    return { directory: snapshotDirectory, filePath: snapshotPath, sha256: fingerprint };
  } catch (error) {
    await rm(snapshotDirectory, { recursive: true, force: true });
    throw error;
  }
}

async function markDatasetFileSnapshotVerified(
  adminClient: SupabaseClient,
  job: DatasetImportJob,
  file: DatasetImportFile,
  fileIndex: number,
  sha256: string,
): Promise<void> {
  const { data, error } = await adminClient.rpc('mark_ingredient_dataset_import_file_verified', {
    p_job_id: job.id,
    p_file_id: file.id,
    p_file_index: fileIndex,
    p_sha256: sha256,
    p_worker_id: job.worker_id,
  });
  if (error) throw new DatasetImportOperationError('mark_source_snapshot_verified', error);
  if (typeof data !== 'boolean') {
    throw new Error('Verified source snapshot state could not be determined.');
  }
  if (!data && file.content_sha256_verified_at) {
    throw new Error('Verified source snapshot state could not be retained.');
  }
}

async function processVerifiedJsonSnapshot(
  adminClient: SupabaseClient,
  job: DatasetImportJob,
  file: DatasetImportFile,
  fileIndex: number,
  resolved: string,
  expectedHash: string,
): Promise<void> {
  const datasetMetadata = await readOpenFdaDatasetMetadata(resolved);
  if (datasetMetadata.version || datasetMetadata.totalRecords !== null) {
    const { error } = await adminClient
      .from('ingredient_dataset_import_jobs')
      .update({
        ...(datasetMetadata.version ? { dataset_version: datasetMetadata.version } : {}),
        ...(datasetMetadata.totalRecords !== null
          ? { total_records: datasetMetadata.totalRecords }
          : {}),
      })
      .eq('id', job.id);
    if (error) throw new DatasetImportOperationError('update_source_metadata', error);
    if (datasetMetadata.version) job.dataset_version = datasetMetadata.version;
  }

  const resumeRow = resumeRowFromCheckpoint(job.checkpoint, fileIndex);
  const records: Record<string, unknown>[] = [];
  const failures: FailureInput[] = [];
  let batchCheckpointRow = resumeRow;
  let recordBytes = 0;

  const flush = async (): Promise<void> => {
    const batchRecords = records.splice(0);
    const batchFailures = failures.splice(0);
    recordBytes = 0;
    await persistDatasetImportBatch(
      adminClient,
      job.id,
      file.id,
      job.dataset_code,
      batchRecords,
      batchFailures,
      { file_index: fileIndex, record_number: batchCheckpointRow },
      job.worker_id,
    );
    const { data, error } = await adminClient
      .from('ingredient_dataset_import_jobs')
      .select('status')
      .eq('id', job.id)
      .maybeSingle();
    if (error) throw new DatasetImportOperationError('read_job_status_after_batch', error);
    if (data?.status === 'paused' || data?.status === 'cancelled') {
      throw new Error(`DATASET_JOB_${String(data.status).toUpperCase()}`);
    }
  };

  const appendRecords = async (
    normalizedRecords: Record<string, unknown>[],
    rowNumber: number,
    sourceRecordKey?: string,
  ): Promise<void> => {
    const batchBytes = Buffer.byteLength(JSON.stringify(normalizedRecords));
    if (batchBytes > MAX_IMPORT_BATCH_BYTES) {
      failures.push({
        source_row_number: rowNumber,
        source_record_key: sourceRecordKey,
        error_code: 'NORMALIZED_ROW_TOO_LARGE',
        details: { reason: 'Normalized source row exceeds the import batch size limit.' },
      });
      batchCheckpointRow = rowNumber;
      return;
    }
    if (
      records.length + failures.length > 0 &&
      (records.length + failures.length >= MAX_IMPORT_BATCH_RECORDS ||
        recordBytes + batchBytes > MAX_IMPORT_BATCH_BYTES)
    ) {
      await flush();
    }
    records.push(...normalizedRecords);
    recordBytes += batchBytes;
    batchCheckpointRow = rowNumber;
    if (records.length + failures.length >= MAX_IMPORT_BATCH_RECORDS) await flush();
  };

  const summary = await streamJsonArrayFile(resolved, {
    arrayKey: 'results',
    onRecord: async (record, rowNumber) => {
      if (rowNumber <= resumeRow) return;
      if (job.dataset_code === 'fda_srs') {
        const normalized = normalizeSrsRecord(record, rowNumber, job.dataset_version);
        if (!normalized) {
          failures.push({
            source_row_number: rowNumber,
            error_code: 'SRS_UUID_MISSING',
            details: { reason: 'Record has no source UUID.' },
          });
          batchCheckpointRow = rowNumber;
        } else {
          await appendRecords([normalized], rowNumber);
        }
      } else {
        const normalized = normalizeUniiRecord(record, rowNumber);
        if (!normalized.length) {
          failures.push({
            source_row_number: rowNumber,
            source_record_key: typeof record.unii === 'string' ? record.unii : undefined,
            error_code: 'UNII_ROW_INVALID',
            details: { reason: 'Expected a valid UNII and at least one source-reported name.' },
          });
          batchCheckpointRow = rowNumber;
        } else {
          await appendRecords(
            normalized,
            rowNumber,
            typeof record.unii === 'string' ? record.unii : undefined,
          );
        }
      }
      if (records.length + failures.length >= MAX_IMPORT_BATCH_RECORDS) await flush();
    },
    onRecordError: async (error) => {
      if (error.rowNumber <= resumeRow) return;
      failures.push({
        source_row_number: error.rowNumber,
        error_code: error.code,
        details: { reason: 'Record could not be parsed as a JSON object.' },
      });
      batchCheckpointRow = error.rowNumber;
      if (records.length + failures.length >= MAX_IMPORT_BATCH_RECORDS) await flush();
    },
  });
  if (summary.sha256 !== expectedHash) {
    throw new Error('Dataset file changed while the import was processing.');
  }
  assertFullOpenFdaSnapshot(datasetMetadata.totalRecords, summary.recordCount);
  await flush();
  const { error: fileError } = await adminClient
    .from('ingredient_dataset_import_files')
    .update({ record_count: summary.recordCount, status: 'completed' })
    .eq('id', file.id);
  if (fileError) throw new DatasetImportOperationError('complete_source_file', fileError);
  const { error: totalError } = await adminClient
    .from('ingredient_dataset_import_jobs')
    .update({ total_records: summary.recordCount })
    .eq('id', job.id);
  if (totalError) throw new DatasetImportOperationError('complete_job_record_count', totalError);
}

export async function processJsonFile(
  adminClient: SupabaseClient,
  directory: string,
  job: DatasetImportJob,
  file: DatasetImportFile,
  fileIndex: number,
): Promise<void> {
  const root = await realpath(directory);
  const filePath = path.resolve(root, file.relative_path);
  const resolved = await realpath(filePath);
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Dataset file is outside the configured directory.');
  const snapshot = await createVerifiedDatasetSnapshot(
    adminClient,
    file,
    resolved,
    job.id,
    job.worker_id,
  );
  try {
    await markDatasetFileSnapshotVerified(
      adminClient,
      job,
      file,
      fileIndex,
      snapshot.sha256,
    );
    await processVerifiedJsonSnapshot(
      adminClient,
      job,
      file,
      fileIndex,
      snapshot.filePath,
      snapshot.sha256,
    );
  } finally {
    await rm(snapshot.directory, { recursive: true, force: true });
  }
}

export async function readOpenFdaDatasetMetadata(
  filePath: string,
): Promise<{ version: string | null; totalRecords: number | null }> {
  const source = createReadStream(filePath);
  const decoded = filePath.toLowerCase().endsWith('.gz')
    ? source.pipe(createGunzip())
    : source;
  const prefixChunks: Buffer[] = [];
  let prefixSize = 0;
  const maxPrefixBytes = 64 * 1024;
  try {
    for await (const chunk of decoded) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const length = Math.min(bytes.length, maxPrefixBytes - prefixSize);
      prefixChunks.push(bytes.subarray(0, length));
      prefixSize += length;
      if (prefixSize >= maxPrefixBytes) break;
    }
  } finally {
    source.destroy();
    decoded.destroy();
  }
  const prefix = Buffer.concat(prefixChunks, prefixSize).toString('utf8');
  const version = /"last_updated"\s*:\s*"([^"]{1,40})"/.exec(prefix)?.[1] ?? null;
  const totalValue = /"total"\s*:\s*(\d+)/.exec(prefix)?.[1];
  const totalRecords =
    totalValue !== undefined && Number.isSafeInteger(Number(totalValue))
      ? Number(totalValue)
      : null;
  return { version, totalRecords };
}

function collectFieldValues(value: unknown, fieldNames: Set<string>, output: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectFieldValues(item, fieldNames, output);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (fieldNames.has(key.toLowerCase()) && typeof child === 'string' && child.trim()) {
      output.add(child.trim());
    } else {
      collectFieldValues(child, fieldNames, output);
    }
  }
}

interface CirSourceFile {
  fileId: string;
  jobId: string;
  heading: CirHeading;
  pageNumber?: number;
}

interface CirImportSummary {
  duplicateCount: number;
  conflictCount: number;
  unmatchedCosmeticsCount: number;
  unmatchedUsesCount: number;
}

function cirImportWarnings(summary: CirImportSummary): Array<Record<string, unknown>> {
  const warnings: Array<Record<string, unknown>> = [];
  if (summary.duplicateCount > 0 || summary.conflictCount > 0) {
    warnings.push({
      code: 'CIR_ANNOTATION_DUPLICATES_OR_CONFLICTS',
      duplicateCount: summary.duplicateCount,
      conflictCount: summary.conflictCount,
    });
  }
  if (summary.unmatchedCosmeticsCount > 0 || summary.unmatchedUsesCount > 0) {
    warnings.push({
      code: 'CIR_ANNOTATIONS_WITHOUT_EXACT_ANID_PAIR',
      unmatchedCosmeticsCount: summary.unmatchedCosmeticsCount,
      unmatchedUsesCount: summary.unmatchedUsesCount,
    });
  }
  return warnings;
}

export function resolveCirSourceProvenance(
  record: MergedCirAnnotation,
  sourceFiles: CirSourceFile[],
  jobId: string,
): {
  source_file_id: string;
  source_row_number: number;
  source_file_rows: Array<Record<string, unknown>>;
} {
  const sourceFileRows = record.sourceRows.map((sourceRow) => {
    const sourceFile = sourceRow.sourceFileId
      ? sourceFiles.find((candidate) => candidate.fileId === sourceRow.sourceFileId)
      : sourceFiles.find(
        (candidate) =>
          candidate.heading === sourceRow.heading &&
          candidate.pageNumber === undefined,
      );
    if (!sourceFile || sourceFile.jobId !== jobId) {
      throw new Error('CIR source row does not belong to the import job.');
    }
    return {
      source_file_id: sourceFile.fileId,
      source_row_number: sourceRow.rowNumber,
      section_heading: sourceRow.heading,
      ...(sourceRow.pageNumber === undefined
        ? {}
        : {
          page_number: sourceRow.pageNumber,
          total_pages: sourceRow.totalPages,
          page_metadata: sourceRow.pageMetadata,
          request_url: sourceRow.requestUrl,
          request_parameters: sourceRow.requestParameters,
          retrieved_at_utc: sourceRow.retrievedAtUtc,
          response_sha256: sourceRow.responseSha256,
          manifest_sha256: sourceRow.manifestSha256,
          source_file_name: sourceRow.sourceFileName,
          relative_path: sourceRow.relativePath,
        }),
    };
  });
  const primarySourceRow =
    record.sourceRows.find((sourceRow) => sourceRow.heading === 'Cosmetics') ??
    record.sourceRows[0];
  if (!primarySourceRow) {
    throw new Error('CIR annotation has no source-row provenance.');
  }
  const primaryIndex = record.sourceRows.indexOf(primarySourceRow);
  const primaryFileRow = sourceFileRows[primaryIndex];
  if (!primaryFileRow) {
    throw new Error('CIR annotation primary source row was not resolved.');
  }
  const sourceFileId = primaryFileRow.source_file_id;
  const sourceRowNumber = primaryFileRow.source_row_number;
  if (typeof sourceFileId !== 'string' || typeof sourceRowNumber !== 'number') {
    throw new Error('CIR annotation primary source row has invalid provenance.');
  }
  return {
    source_file_id: sourceFileId,
    source_row_number: sourceRowNumber,
    source_file_rows: sourceFileRows,
  };
}

function originalCirRecordsWithPageProvenance(
  record: MergedCirAnnotation,
  pageCollection: boolean,
): unknown[] {
  if (!pageCollection) return record.originalRecords;
  if (record.originalRecords.length !== record.sourceRows.length) {
    throw new Error('CIR original records and page provenance are misaligned.');
  }
  return record.originalRecords.map((annotation, index) => {
    const provenance = record.sourceRows[index];
    if (
      provenance.pageNumber === undefined ||
      provenance.totalPages === undefined ||
      !provenance.pageMetadata ||
      !provenance.requestUrl ||
      !provenance.requestParameters ||
      !provenance.retrievedAtUtc ||
      !provenance.responseSha256 ||
      !provenance.manifestSha256 ||
      !provenance.sourceFileId ||
      !provenance.sourceFileName ||
      !provenance.relativePath
    ) {
      throw new Error('CIR page provenance is incomplete.');
    }
    return {
      annotation,
      provenance: {
        heading: provenance.heading,
        source_name: annotation.SourceName,
        source_file_id: provenance.sourceFileId,
        source_file_name: provenance.sourceFileName,
        relative_path: provenance.relativePath,
        source_row_number: provenance.rowNumber,
        page_number: provenance.pageNumber,
        total_pages: provenance.totalPages,
        page_metadata: provenance.pageMetadata,
        request_url: provenance.requestUrl,
        request_parameters: provenance.requestParameters,
        retrieved_at_utc: provenance.retrievedAtUtc,
        response_sha256: provenance.responseSha256,
        manifest_sha256: provenance.manifestSha256,
      },
    };
  });
}

export async function processCirFiles(
  adminClient: SupabaseClient,
  directory: string,
  job: DatasetImportJob,
  files: DatasetImportFile[],
): Promise<CirImportSummary> {
  const root = await realpath(directory);
  const datasetVersion = job.dataset_version;
  const pageCollectionJob = datasetVersion?.startsWith(CIR_COLLECTION_VERSION_PREFIX) ?? false;
  const pageCollectionFiles = files.some((file) =>
    /(?:^|[\\/])(?:cosmetics|uses)[\\/]page-\d+\.json$/i.test(file.relative_path),
  );
  if (pageCollectionJob || pageCollectionFiles) {
    if (!datasetVersion?.startsWith(CIR_COLLECTION_VERSION_PREFIX) || !pageCollectionFiles) {
      throw new Error('CIR page collection files do not match the import job version.');
    }
    const expectedManifestSha256 = datasetVersion.slice(CIR_COLLECTION_VERSION_PREFIX.length);
    if (!/^[a-f0-9]{64}$/.test(expectedManifestSha256)) {
      throw new Error('CIR page collection import version has an invalid manifest checksum.');
    }
    if (files.some((file) => file.job_id !== job.id)) {
      throw new Error('CIR source file does not belong to the import job.');
    }
    const collectionRelativePath = getCirPageCollectionRelativePathFromFiles(files);
    const inspection = await inspectCirPageCollection(root, collectionRelativePath, {
      includeRecords: true,
      expectedManifestSha256,
      sourceFiles: files,
    });
    const pageSourceRows: CirSourceFile[] = inspection.files.map((page) => {
      if (!page.id || !page.job_id || page.job_id !== job.id) {
        throw new Error('CIR page source file does not belong to the import job.');
      }
      return {
        fileId: page.id,
        jobId: page.job_id,
        heading: page.heading,
        pageNumber: page.pageNumber,
      };
    });
    for (const page of inspection.files) {
      const sourceFile = files.find((file) => file.id === page.id);
      if (!sourceFile) throw new Error('CIR page source file is missing from the import job.');
      const resolved = await realpath(path.resolve(root, sourceFile.relative_path));
      if (!resolved.startsWith(`${root}${path.sep}`)) {
        throw new Error('Dataset file is outside the configured directory.');
      }
      const expectedHash = await pinDatasetFileHash(
        adminClient,
        sourceFile,
        resolved,
        job.id,
        job.worker_id,
      );
      if (expectedHash !== page.sha256) {
        throw new Error('CIR page checksum does not match the collection manifest.');
      }
    }
    const inspectedRecords = inspection.records;
    if (!inspectedRecords) throw new Error('CIR page collection records were not validated.');
    const cosmeticsRecords: CirAnnotationSourceRecord[] = [];
    const usesRecords: CirAnnotationSourceRecord[] = [];
    for (const pageRecord of inspectedRecords) {
      const sourceRecord = {
        record: pageRecord.annotation,
        provenance: pageRecord.provenance,
      };
      if (pageRecord.provenance.heading === 'Cosmetics') {
        cosmeticsRecords.push(sourceRecord);
      } else {
        usesRecords.push(sourceRecord);
      }
    }
    const merged = mergeCirAnnotationRecords(cosmeticsRecords, usesRecords);
    await persistCirMergedRecords(
      adminClient,
      job,
      pageSourceRows,
      merged,
      true,
      merged.records.length,
      pageCollectionResumeIndex(job),
    );
    for (const page of inspection.files) {
      const { error } = await adminClient
        .from('ingredient_dataset_import_files')
        .update({
          record_count: page.annotationCount,
          status: 'completed',
        })
        .eq('id', page.id);
      if (error) throw error;
    }
    return {
      duplicateCount: merged.duplicateCount,
      conflictCount: merged.conflictCount,
      unmatchedCosmeticsCount: merged.unmatchedCosmeticsCount,
      unmatchedUsesCount: merged.unmatchedUsesCount,
    };
  }

  if (files.length !== 2) {
    throw new Error('Legacy CIR import requires exactly two annotation files.');
  }
  const parsedFiles = new Map<'Cosmetics' | 'Uses', unknown>();
  const sourceRows: CirSourceFile[] = [];
  for (const file of files) {
    if (file.job_id !== job.id) {
      throw new Error('CIR source file does not belong to the import job.');
    }
    const heading = getCirFileHeading(file.file_name);
    if (!heading || parsedFiles.has(heading)) {
      throw new Error('CIR import contains an unexpected or duplicate source file.');
    }
    const resolved = await realpath(path.resolve(root, file.relative_path));
    if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Dataset file is outside the configured directory.');
    const fileStat = await stat(resolved);
    if (!isJsonFileWithinSmallDatasetLimit(fileStat.size)) {
      throw new Error('CIR annotation files exceed the configured small-file limit.');
    }
    const expectedHash = await pinDatasetFileHash(
      adminClient,
      file,
      resolved,
      job.id,
      job.worker_id,
    );
    const sourceBytes = await readFile(resolved);
    parsedFiles.set(heading, parseCirSourceFile(file.file_name, sourceBytes));
    const actualHash = createHash('sha256').update(sourceBytes).digest('hex');
    if (actualHash !== expectedHash) {
      throw new Error('CIR annotation file changed while the import was processing.');
    }
    sourceRows.push({
      fileId: file.id,
      jobId: file.job_id,
      heading,
    });
  }
  const cosmeticsFile = parsedFiles.get('Cosmetics');
  const usesFile = parsedFiles.get('Uses');
  if (cosmeticsFile === undefined || usesFile === undefined) {
    throw new Error('CIR import requires both complete annotation exports.');
  }
  const merged = mergeCirAnnotationFiles(cosmeticsFile, usesFile);
  await persistCirMergedRecords(
    adminClient,
    job,
    sourceRows,
    merged,
    false,
    merged.records.length,
    pageCollectionResumeIndex(job),
  );
  for (const file of files) {
    const heading = getCirFileHeading(file.file_name);
    if (!heading) throw new Error('CIR import contains an unexpected source file.');
    const { error } = await adminClient
      .from('ingredient_dataset_import_files')
      .update({
        record_count: annotationRecordCount(parsedFiles.get(heading)),
        status: 'completed',
      })
      .eq('id', file.id);
    if (error) throw error;
  }
  return {
    duplicateCount: merged.duplicateCount,
    conflictCount: merged.conflictCount,
    unmatchedCosmeticsCount: merged.unmatchedCosmeticsCount,
    unmatchedUsesCount: merged.unmatchedUsesCount,
  };
}

function pageCollectionResumeIndex(job: DatasetImportJob): number {
  return Number(job.checkpoint.file_index ?? -1) === 1
    ? Number(job.checkpoint.record_number ?? 0)
    : 0;
}

async function persistCirMergedRecords(
  adminClient: SupabaseClient,
  job: DatasetImportJob,
  sourceFiles: CirSourceFile[],
  merged: ReturnType<typeof mergeCirAnnotationRecords>,
  pageCollection: boolean,
  totalRecords: number,
  resumeIndex: number,
): Promise<void> {
  const fallbackBatchFileId =
    sourceFiles.find((sourceFile) => sourceFile.heading === 'Cosmetics')?.fileId ??
    sourceFiles[0]?.fileId;
  if (!fallbackBatchFileId) throw new Error('CIR source files are missing.');
  const { error: totalError } = await adminClient
    .from('ingredient_dataset_import_jobs')
    .update({ total_records: totalRecords })
    .eq('id', job.id);
  if (totalError) throw totalError;
  let start = resumeIndex;
  while (start < merged.records.length) {
    const batch: Record<string, unknown>[] = [];
    const failures: FailureInput[] = [];
    let batchBytes = 0;
    let batchFileId: string | null = null;
    let next = start;
    while (next < merged.records.length && batch.length + failures.length < MAX_IMPORT_BATCH_RECORDS) {
      const record = merged.records[next];
      const originals = record.originalRecords;
      const evidenceRecords = originalCirRecordsWithPageProvenance(record, pageCollection);
      const sourceUrls = new Set<string>();
      const licenseUrls = new Set<string>();
      const supportingReferences: unknown[] = [];
      for (const original of originals) {
        collectUrlValues(original, 'url', sourceUrls);
        collectUrlValues(original, 'licenseurl', licenseUrls);
        if (isRecord(original.Data)) supportingReferences.push(original.Data);
      }
      const identifiers = [
        ...record.linkedCids.map((value) => ({
          identifier_type: 'pubchem_cid',
          identifier_value: String(value),
        })),
        ...record.refChemIds.map((value) => ({
          identifier_type: 'pubchem_refchem_id',
          identifier_value: value,
        })),
      ];
      const sourceProvenance = resolveCirSourceProvenance(record, sourceFiles, job.id);
      const normalizedRecord = {
        anid: record.anid,
        source_id: record.sourceId,
        annotation_name: record.name,
        cosmetics_section: record.sections.cosmetics,
        uses_section: record.sections.uses,
        source_urls: [...sourceUrls],
        license_urls: [...licenseUrls],
        supporting_references: supportingReferences,
        original_records: evidenceRecords,
        identifiers,
        ...sourceProvenance,
        is_conflicting: record.conflict,
        record_fingerprint: digest({
          anid: record.anid,
          sourceId: record.sourceId,
          name: record.name,
          sections: record.sections,
          linkedCids: record.linkedCids,
          refChemIds: record.refChemIds,
        }),
      };
      if (batchFileId !== null && batchFileId !== sourceProvenance.source_file_id) break;
      batchFileId = sourceProvenance.source_file_id;
      const recordBytes = Buffer.byteLength(JSON.stringify(normalizedRecord));
      if (recordBytes > MAX_IMPORT_BATCH_BYTES) {
        failures.push({
          source_row_number: Number(normalizedRecord.source_row_number),
          source_record_key: record.anid,
          error_code: 'CIR_RECORD_TOO_LARGE',
          details: {
            reason: 'Normalized CIR annotation exceeds the import batch size limit.',
            source_file_id: sourceProvenance.source_file_id,
            source_file_rows: sourceProvenance.source_file_rows,
          },
        });
        next += 1;
        continue;
      }
      if (
        batch.length + failures.length > 0 &&
        batchBytes + recordBytes > MAX_IMPORT_BATCH_BYTES
      ) {
        break;
      }
      batch.push(normalizedRecord);
      batchBytes += recordBytes;
      next += 1;
    }
    if (next === start) {
      throw new Error('CIR import batching could not advance its record checkpoint.');
    }
    await persistDatasetImportBatch(
      adminClient,
      job.id,
      batchFileId ?? fallbackBatchFileId,
      'pubchem_cir',
      batch,
      failures,
      {
        file_index: 1,
        record_number: next,
        total_records: totalRecords,
        duplicate_delta: resumeIndex === 0 && start === 0 ? merged.duplicateCount : 0,
      },
      job.worker_id,
    );
    start = next;
  }
  if (merged.records.length === 0 && resumeIndex === 0) {
    await persistDatasetImportBatch(
      adminClient,
      job.id,
      fallbackBatchFileId,
      'pubchem_cir',
      [],
      [],
      {
        file_index: 1,
        record_number: 0,
        total_records: totalRecords,
        duplicate_delta: merged.duplicateCount,
      },
      job.worker_id,
    );
  }
}

function annotationRecordCount(value: unknown): number {
  if (!isRecord(value) || !isRecord(value.Annotations) || !Array.isArray(value.Annotations.Annotation)) {
    return 0;
  }
  return value.Annotations.Annotation.length;
}

async function processDatasetImportJob(
  adminClient: SupabaseClient,
  directory: string,
  job: DatasetImportJob,
): Promise<void> {
  if (job.dataset_code === 'fda_srs') {
    throw new Error('FDA SRS dataset imports are unavailable in this prototype.');
  }
  const { data, error } = await adminClient
    .from('ingredient_dataset_import_files')
    .select('id, job_id, file_name, relative_path, byte_length, source_url, sha256, content_sha256_verified_at')
    .eq('job_id', job.id)
    .order('created_at');
  if (error) throw new DatasetImportOperationError('load_job_source_files', error);
  const files = (data ?? []) as DatasetImportFile[];
  if (!files.length) throw new Error('Dataset import job has no source files.');
  let cirSummary: CirImportSummary | null = null;
  if (job.dataset_code === 'pubchem_cir') {
    cirSummary = await processCirFiles(adminClient, directory, job, files);
  } else {
    for (const [index, file] of files.entries()) {
      await processJsonFile(adminClient, directory, job, file, index);
    }
  }
  const { data: latest, error: latestError } = await adminClient
    .from('ingredient_dataset_import_jobs')
    .select('status, failed_records')
    .eq('id', job.id)
    .maybeSingle();
  if (latestError) throw new DatasetImportOperationError('read_job_completion_state', latestError);
  if (latest?.status === 'paused' || latest?.status === 'cancelled') return;
  const status = Number(latest?.failed_records ?? 0) > 0 ? 'completed_with_errors' : 'completed';
  const { error: finishError } = await adminClient.rpc('finish_ingredient_dataset_import_job', {
    p_job_id: job.id,
    p_status: status,
    p_error_summary: cirSummary ? cirImportWarnings(cirSummary) : [],
    p_worker_id: job.worker_id,
  });
  if (finishError) throw new DatasetImportOperationError('finish_job_rpc', finishError);
}

export function startDatasetImportWorker(
  adminClient: SupabaseClient,
  directory: string,
): () => void {
  let stopped = false;
  const workerId = `care-dataset-${randomUUID()}`;
  const sleep = (milliseconds: number) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));

  async function run(): Promise<void> {
    while (!stopped) {
      try {
        const { data, error } = await adminClient.rpc('claim_ingredient_dataset_import_job', {
          p_worker_id: workerId,
        });
        if (error) throw error;
        const job = Array.isArray(data) ? (data[0] as DatasetImportJob | undefined) : undefined;
        if (!job) {
          await sleep(1500);
          continue;
        }
        if (job.dataset_code === 'fda_srs') {
          console.error('Dataset import worker rejected a prohibited FDA SRS job', {
            jobId: job.id,
          });
          continue;
        }
        try {
          await processDatasetImportJob(adminClient, directory, job);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Dataset import processing failed.';
          if (message === 'DATASET_JOB_PAUSED') continue;
          if (message === 'DATASET_JOB_CANCELLED') continue;
          const { error: finishError } = await adminClient.rpc('finish_ingredient_dataset_import_job', {
            p_job_id: job.id,
            p_status: 'failed',
            p_error_summary: [safeDatasetErrorSummary(error)],
            p_worker_id: job.worker_id,
          });
          if (finishError) throw finishError;
        }
      } catch (error) {
        console.error('Dataset import worker polling failed', {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
        await sleep(5000);
      }
    }
  }

  void run();
  return () => {
    stopped = true;
  };
}
