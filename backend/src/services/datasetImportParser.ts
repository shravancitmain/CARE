import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Transform } from 'node:stream';
import { createGunzip } from 'node:zlib';

export interface DatasetRecordError {
  rowNumber: number;
  code: 'RECORD_TOO_LARGE' | 'MALFORMED_RECORD' | 'RECORD_NOT_OBJECT';
}

export interface StreamJsonArrayOptions {
  arrayKey: string;
  maxRecordBytes?: number;
  onRecord: (value: Record<string, unknown>, rowNumber: number) => Promise<void> | void;
  onRecordError: (error: DatasetRecordError) => Promise<void> | void;
}

export interface StreamJsonArraySummary {
  recordCount: number;
  sha256: string;
}

const DEFAULT_MAX_RECORD_BYTES = 16 * 1024 * 1024;
const MAX_SMALL_DATASET_BYTES = 16 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasCompressedExtension(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.gz');
}

/**
 * Reads a top-level JSON array one object at a time. Only one record is held in
 * memory; malformed records with balanced object boundaries are reported and skipped.
 */
export async function streamJsonArrayFile(
  filePath: string,
  options: StreamJsonArrayOptions,
): Promise<StreamJsonArraySummary> {
  const hash = createHash('sha256');
  const hashStream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  const source = createReadStream(filePath);
  const decoded = hasCompressedExtension(filePath)
    ? source.pipe(hashStream).pipe(createGunzip())
    : source.pipe(hashStream);
  decoded.setEncoding('utf8');
  const maxRecordBytes = options.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES;

  let rootStarted = false;
  let rootClosed = false;
  let rootCurlyDepth = 0;
  let rootSquareDepth = 0;
  let inRootString = false;
  let rootStringEscaped = false;
  let rootStringCandidate = '';
  let rootStringTooLong = false;
  let rootStringAtArrayRoot = false;
  let candidateResultsKey = false;
  let awaitingResultsArray = false;
  let inResultsArray = false;
  let inRecordString = false;
  let recordStringEscaped = false;
  let recordCurlyDepth = 0;
  let recordBuffer = '';
  let recordBytes = 0;
  let recordOversized = false;
  let recordCount = 0;
  let foundArray = false;
  let arrayClosed = false;
  let firstCharacter = true;

  async function completeRecord(): Promise<void> {
    recordCount += 1;
    if (recordOversized) {
      await options.onRecordError({ rowNumber: recordCount, code: 'RECORD_TOO_LARGE' });
    } else {
      let value: unknown;
      try {
        value = JSON.parse(recordBuffer);
      } catch {
        await options.onRecordError({ rowNumber: recordCount, code: 'MALFORMED_RECORD' });
        recordBuffer = '';
        recordBytes = 0;
        recordOversized = false;
        recordCurlyDepth = 0;
        inRecordString = false;
        recordStringEscaped = false;
        return;
      }
      if (!isRecord(value)) {
        await options.onRecordError({ rowNumber: recordCount, code: 'RECORD_NOT_OBJECT' });
      } else {
        await options.onRecord(value, recordCount);
      }
    }
    recordBuffer = '';
    recordBytes = 0;
    recordOversized = false;
    recordCurlyDepth = 0;
    inRecordString = false;
    recordStringEscaped = false;
  }

  try {
    for await (const text of decoded) {
      for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (firstCharacter) {
          firstCharacter = false;
          if (character === '\uFEFF') continue;
        }

        if (inResultsArray) {
          if (recordCurlyDepth === 0) {
            if (character === ']') {
              inResultsArray = false;
              arrayClosed = true;
              continue;
            }
            if (character === '{') {
              recordCurlyDepth = 1;
              recordBuffer = '{';
              recordBytes = 1;
              continue;
            }
            if (character === ',' || /\s/.test(character)) continue;
            if (character === '[') {
              throw new Error('Nested arrays are not valid dataset result records.');
            }
            throw new Error('Unexpected token in dataset results array.');
          }

          if (!recordOversized) {
            recordBuffer += character;
            recordBytes += Buffer.byteLength(character, 'utf8');
            if (recordBytes > maxRecordBytes) {
              recordOversized = true;
              recordBuffer = '';
            }
          }

          if (inRecordString) {
            if (recordStringEscaped) {
              recordStringEscaped = false;
            } else if (character === '\\') {
              recordStringEscaped = true;
            } else if (character === '"') {
              inRecordString = false;
            }
            continue;
          }
          if (character === '"') {
            inRecordString = true;
          } else if (character === '{') {
            recordCurlyDepth += 1;
          } else if (character === '}') {
            recordCurlyDepth -= 1;
            if (recordCurlyDepth === 0) await completeRecord();
          }
          continue;
        }

        if (rootClosed) {
          if (/\s/.test(character)) continue;
          throw new Error('Unexpected content after the dataset root object.');
        }

        if (!rootStarted) {
          if (/\s/.test(character)) continue;
          if (character !== '{') throw new Error('Dataset root must be a JSON object.');
          rootStarted = true;
          rootCurlyDepth = 1;
          continue;
        }

        if (inRootString) {
          if (rootStringEscaped) {
            rootStringEscaped = false;
            if (!rootStringTooLong) rootStringCandidate += character;
          } else if (character === '\\') {
            rootStringEscaped = true;
          } else if (character === '"') {
            inRootString = false;
            candidateResultsKey =
              rootStringAtArrayRoot &&
              !rootStringTooLong &&
              rootStringCandidate === options.arrayKey;
            rootStringCandidate = '';
            rootStringTooLong = false;
            rootStringAtArrayRoot = false;
          } else if (!rootStringTooLong) {
            rootStringCandidate += character;
            if (rootStringCandidate.length > 64) rootStringTooLong = true;
          }
          continue;
        }

        if (awaitingResultsArray) {
          if (/\s/.test(character)) continue;
          if (character !== '[') throw new Error(`Dataset field ${options.arrayKey} is not an array.`);
          inResultsArray = true;
          foundArray = true;
          awaitingResultsArray = false;
          continue;
        }

        if (candidateResultsKey) {
          if (/\s/.test(character)) continue;
          if (character === ':') {
            if (foundArray) throw new Error(`Dataset contains more than one ${options.arrayKey} array.`);
            awaitingResultsArray = true;
            candidateResultsKey = false;
            continue;
          }
          candidateResultsKey = false;
        }

        if (character === '"') {
          inRootString = true;
          rootStringCandidate = '';
          rootStringTooLong = false;
          rootStringAtArrayRoot = rootCurlyDepth === 1 && rootSquareDepth === 0;
        } else if (character === '{') {
          rootCurlyDepth += 1;
        } else if (character === '}') {
          rootCurlyDepth -= 1;
          if (rootCurlyDepth < 0) throw new Error('Malformed dataset root object.');
          if (rootCurlyDepth === 0) rootClosed = true;
        } else if (character === '[') {
          rootSquareDepth += 1;
        } else if (character === ']') {
          rootSquareDepth -= 1;
          if (rootSquareDepth < 0) throw new Error('Malformed dataset root array.');
        }
      }
    }
  } finally {
    source.destroy();
    hashStream.destroy();
    decoded.destroy();
  }

  if (!foundArray) throw new Error(`Dataset array ${options.arrayKey} was not found.`);
  if (
    !arrayClosed ||
    !rootClosed ||
    rootSquareDepth !== 0 ||
    inRootString ||
    awaitingResultsArray ||
    recordCurlyDepth !== 0 ||
    inRecordString
  ) {
    throw new Error(
      `Dataset JSON ended before all structures were complete (arrayClosed=${arrayClosed}, rootClosed=${rootClosed}, squareDepth=${rootSquareDepth}, depth=${recordCurlyDepth}, inString=${inRootString || inRecordString}).`,
    );
  }
  return { recordCount, sha256: hash.digest('hex') };
}

export const CIR_SOURCE_NAME = 'Cosmetic Ingredient Review (CIR)';

export type CirHeading = 'Cosmetics' | 'Uses';

export interface CirSourceRowProvenance {
  heading: CirHeading;
  rowNumber: number;
  sourceFileId?: string;
  sourceFileName?: string;
  relativePath?: string;
  pageNumber?: number;
  totalPages?: number;
  pageMetadata?: Record<string, unknown> & { Page: number; TotalPages: number };
  requestUrl?: string;
  requestParameters?: Record<string, string>;
  retrievedAtUtc?: string;
  responseSha256?: string;
  manifestSha256?: string;
}

export interface CirAnnotationSourceRecord {
  record: Record<string, unknown>;
  provenance: CirSourceRowProvenance;
}

export interface CirAnnotationSections {
  cosmetics: Record<string, unknown> | null;
  uses: Record<string, unknown> | null;
}

export interface MergedCirAnnotation {
  anid: string;
  sourceId: string;
  name: string;
  linkedCids: number[];
  refChemIds: string[];
  sourceRows: CirSourceRowProvenance[];
  sections: CirAnnotationSections;
  originalRecords: Record<string, unknown>[];
  conflict: boolean;
}

function annotationArray(value: unknown): Record<string, unknown>[] {
  if (!isRecord(value) || !isRecord(value.Annotations)) {
    throw new Error('CIR annotation file is missing Annotations metadata.');
  }
  const annotations = value.Annotations.Annotation;
  if (!Array.isArray(annotations) || !annotations.every(isRecord)) {
    throw new Error('CIR annotation file has an invalid Annotation array.');
  }
  return annotations;
}

function identifier(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return null;
}

function anidIdentifier(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) return value;
  return null;
}

function numberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is number => Number.isSafeInteger(item) && item > 0,
  );
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(identifier)
    .filter((item): item is string => item !== null);
}

export function mergeCirAnnotationFiles(
  cosmeticsValue: unknown,
  usesValue: unknown,
): ReturnType<typeof mergeCirAnnotationRecords> {
  const cosmeticsRecords = annotationArray(cosmeticsValue).map((record, index) => ({
    record,
    provenance: { heading: 'Cosmetics' as const, rowNumber: index + 1 },
  }));
  const usesRecords = annotationArray(usesValue).map((record, index) => ({
    record,
    provenance: { heading: 'Uses' as const, rowNumber: index + 1 },
  }));
  return mergeCirAnnotationRecords(cosmeticsRecords, usesRecords);
}

export function mergeCirAnnotationRecords(
  cosmeticsRecords: CirAnnotationSourceRecord[],
  usesRecords: CirAnnotationSourceRecord[],
): {
  records: MergedCirAnnotation[];
  duplicateCount: number;
  conflictCount: number;
  unmatchedCosmeticsCount: number;
  unmatchedUsesCount: number;
} {
  const merged = new Map<string, MergedCirAnnotation>();
  let duplicateCount = 0;
  let conflictCount = 0;

  for (const [heading, sourceRecords] of [
    ['Cosmetics', cosmeticsRecords],
    ['Uses', usesRecords],
  ] as const) {
    const seenInFile = new Map<string, string>();
    for (const sourceRecord of sourceRecords) {
      const { record, provenance } = sourceRecord;
      if (provenance.heading !== heading || !Number.isSafeInteger(provenance.rowNumber) || provenance.rowNumber < 1) {
        throw new Error('CIR annotation source-row provenance is invalid.');
      }
      if (record.SourceName !== CIR_SOURCE_NAME) {
        throw new Error(`CIR annotation SourceName must be ${CIR_SOURCE_NAME}.`);
      }
      const anid = anidIdentifier(record.ANID);
      const sourceId = identifier(record.SourceID);
      const name = identifier(record.Name);
      if (!anid || !sourceId || !name) {
        throw new Error('CIR annotation is missing or has an invalid ANID, SourceID, or Name.');
      }
      const fingerprint = JSON.stringify(record);
      const priorInFile = seenInFile.get(anid);
      let duplicateConflict = false;
      if (priorInFile !== undefined) {
        if (priorInFile === fingerprint) {
          duplicateCount += 1;
          const duplicate = merged.get(anid);
          if (!duplicate) throw new Error('CIR duplicate source row has no merged annotation.');
          duplicate.originalRecords.push(record);
          duplicate.sourceRows.push(provenance);
          continue;
        }
        duplicateConflict = true;
      } else {
        seenInFile.set(anid, fingerprint);
      }

      let item = merged.get(anid);
      if (!item) {
        item = {
          anid,
          sourceId,
          name,
          linkedCids: [],
          refChemIds: [],
          sourceRows: [],
          sections: { cosmetics: null, uses: null },
          originalRecords: [],
          conflict: false,
        };
        merged.set(anid, item);
      }
      if (item.sourceId !== sourceId || item.name !== name) {
        item.conflict = true;
      }
      if (duplicateConflict) item.conflict = true;
      const linkedRecords = isRecord(record.LinkedRecords) ? record.LinkedRecords : {};
      item.linkedCids = [...new Set([...item.linkedCids, ...numberArray(linkedRecords.CID)])];
      item.refChemIds = [
        ...new Set([...item.refChemIds, ...stringArray(linkedRecords.RefChemID)]),
      ];
      const sectionKey = heading === 'Cosmetics' ? 'cosmetics' : 'uses';
      const previous = item.sections[sectionKey];
      if (previous && JSON.stringify(previous) !== fingerprint) item.conflict = true;
      item.sections[sectionKey] = record;
      item.originalRecords.push(record);
      item.sourceRows.push(provenance);
    }
  }

  for (const item of merged.values()) {
    if (item.conflict) conflictCount += 1;
  }
  const records = [...merged.values()];
  return {
    records,
    duplicateCount,
    conflictCount,
    unmatchedCosmeticsCount: records.filter(
      (record) => record.sections.cosmetics !== null && record.sections.uses === null,
    ).length,
    unmatchedUsesCount: records.filter(
      (record) => record.sections.uses !== null && record.sections.cosmetics === null,
    ).length,
  };
}

export function isJsonFileWithinSmallDatasetLimit(byteLength: number): boolean {
  return Number.isSafeInteger(byteLength) && byteLength >= 0 && byteLength <= MAX_SMALL_DATASET_BYTES;
}
