import { createHash } from 'node:crypto';
import { readFile, realpath, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  CIR_SOURCE_NAME,
  type CirHeading,
  type CirSourceRowProvenance,
} from './datasetImportParser.js';

export const CIR_COLLECTION_VERSION_PREFIX = 'pubchem-cir-manifest-sha256:';

const MAX_CIR_PAGE_BYTES = 16 * 1024 * 1024;
const MAX_CIR_COLLECTION_BYTES = 64 * 1024 * 1024;
const MAX_CIR_MANIFEST_BYTES = 1024 * 1024;
const MAX_CIR_PAGE_COUNT = 100;
const CIR_SOURCE_FILTER_STATUS = 'experimentally_observed_not_documented_contract';

export interface CirPageFileRow {
  id?: string;
  job_id?: string;
  file_name: string;
  relative_path: string;
  byte_length: number;
  source_url: string;
  sha256?: string | null;
}

export interface CirPageProvenance extends CirSourceRowProvenance {
  sourceFileName: string;
  relativePath: string;
  pageNumber: number;
  totalPages: number;
  pageMetadata: Record<string, unknown> & { Page: number; TotalPages: number };
  requestUrl: string;
  requestParameters: { heading_type: string; page: string; source: string };
  retrievedAtUtc: string;
  responseSha256: string;
  manifestSha256: string;
}

export interface CirPageRecord {
  annotation: Record<string, unknown>;
  provenance: CirPageProvenance;
}

export interface CirPageFileOption extends CirPageFileRow {
  heading: CirHeading;
  pageNumber: number;
  totalPages: number;
  retrievedAtUtc: string;
  annotationCount: number;
  pageMetadata: Record<string, unknown> & { Page: number; TotalPages: number };
  requestParameters: { heading_type: string; page: string; source: string };
}

export interface CirPageCollectionInspection {
  collectionRelativePath: string;
  manifestRelativePath: string;
  manifestSha256: string;
  expectedPages: number;
  files: CirPageFileOption[];
  records?: CirPageRecord[];
  totalAnnotations: number;
  uniqueANIDCount: number;
}

interface ManifestPage {
  page: number;
  totalPages: number;
  requestUrl: string;
  httpStatus: number;
  contentType: string;
  retrievedAtUtc: string;
  responseBytes: number;
  annotationCount: number;
  sourceNameCounts: Record<string, number>;
  validationStatus: string;
  sha256: string;
  file: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\/+/, '');
}

function expectedRequestUrl(heading: CirHeading, page: number): string {
  return `https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/annotations/heading/${heading}/JSON?heading_type=Compound&page=${page}&source=Cosmetic%20Ingredient%20Review%20(CIR)`;
}

function isManifestPage(value: unknown): value is ManifestPage {
  return (
    isRecord(value) &&
    typeof value.page === 'number' &&
    typeof value.totalPages === 'number' &&
    typeof value.requestUrl === 'string' &&
    typeof value.httpStatus === 'number' &&
    typeof value.contentType === 'string' &&
    typeof value.retrievedAtUtc === 'string' &&
    typeof value.responseBytes === 'number' &&
    typeof value.annotationCount === 'number' &&
    isRecord(value.sourceNameCounts) &&
    typeof value.validationStatus === 'string' &&
    typeof value.sha256 === 'string' &&
    typeof value.file === 'string'
  );
}

function isValidAnid(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0;
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

function assertManifestPage(
  value: unknown,
  heading: CirHeading,
  page: number,
  totalPages: number,
): asserts value is ManifestPage {
  if (!isManifestPage(value)) {
    throw new Error(`${heading} page ${page}: manifest page entry is invalid.`);
  }
  const entry = value;
  if (entry.page !== page || entry.totalPages !== totalPages) {
    throw new Error(`${heading} page ${page}: manifest pagination metadata is inconsistent.`);
  }
  if (entry.requestUrl !== expectedRequestUrl(heading, page)) {
    throw new Error(`${heading} page ${page}: manifest request URL is invalid.`);
  }
  if (entry.httpStatus !== 200 || !/^application\/(?:[a-z0-9.+-]*\+)?json\b/i.test(entry.contentType)) {
    throw new Error(`${heading} page ${page}: manifest response status or content type is invalid.`);
  }
  if (
    typeof entry.retrievedAtUtc !== 'string' ||
    !/(?:Z|[+-]00:00)$/i.test(entry.retrievedAtUtc) ||
    !Number.isFinite(Date.parse(entry.retrievedAtUtc))
  ) {
    throw new Error(`${heading} page ${page}: retrieval timestamp is invalid.`);
  }
  if (
    !Number.isSafeInteger(entry.responseBytes) ||
    entry.responseBytes < 1 ||
    entry.responseBytes > MAX_CIR_PAGE_BYTES ||
    !Number.isSafeInteger(entry.annotationCount) ||
    entry.annotationCount < 0
  ) {
    throw new Error(`${heading} page ${page}: response size or annotation count is invalid.`);
  }
  if (!/^[a-f0-9]{64}$/.test(entry.sha256) || entry.validationStatus !== 'passed') {
    throw new Error(`${heading} page ${page}: response hash or validation status is invalid.`);
  }
  if (normalizeRelativePath(entry.file) !== `${heading.toLowerCase()}/page-${page}.json`) {
    throw new Error(`${heading} page ${page}: manifest file path is invalid.`);
  }
  if (
    !isRecord(entry.sourceNameCounts) ||
    Object.keys(entry.sourceNameCounts).length !== 1 ||
    entry.sourceNameCounts[CIR_SOURCE_NAME] !== entry.annotationCount
  ) {
    throw new Error(`${heading} page ${page}: manifest source counts are invalid.`);
  }
}

export async function findCirPageCollectionRelativePath(
  directory: string,
): Promise<string | null> {
  const root = await realpath(directory);
  const candidates = ['', 'pubchem-cir-fresh'];
  const found: string[] = [];

  for (const relativePath of candidates) {
    const candidateDirectory = path.resolve(root, relativePath);
    const manifestPath = path.join(candidateDirectory, 'manifest.json');
    let hasManifest = false;
    try {
      const resolvedManifest = await realpath(manifestPath);
      if (
        resolvedManifest !== root &&
        !resolvedManifest.startsWith(`${root}${path.sep}`)
      ) {
        throw new Error('CIR manifest is outside the configured dataset directory.');
      }
      if ((await stat(resolvedManifest)).isFile()) {
        found.push(relativePath);
        hasManifest = true;
      }
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
    }
    if (!hasManifest) {
      for (const category of ['cosmetics', 'uses']) {
        const categoryPath = path.join(candidateDirectory, category);
        try {
          const resolvedCategory = await realpath(categoryPath);
          if (
            resolvedCategory !== root &&
            !resolvedCategory.startsWith(`${root}${path.sep}`)
          ) {
            throw new Error('CIR page directory is outside the configured dataset directory.');
          }
          const pageNames = (await readdir(resolvedCategory)).filter((name) =>
            /^page-.*\.json$/i.test(name),
          );
          if (pageNames.length > 0) {
            throw new Error('CIR page files are present without a manifest.');
          }
        } catch (error) {
          if (isRecord(error) && error.code === 'ENOENT') continue;
          throw error;
        }
      }
    }
  }

  if (found.length > 1) {
    throw new Error('Multiple CIR page collection manifests are present.');
  }
  return found[0] ?? null;
}

export function getCirPageCollectionRelativePathFromFiles(
  files: readonly CirPageFileRow[],
): string {
  if (files.length === 0) throw new Error('CIR page collection has no source files.');
  const prefixes = new Set<string>();

  for (const file of files) {
    const relativePath = normalizeRelativePath(file.relative_path);
    const match = /^(.*?)(?:cosmetics|uses)\/page-\d+\.json$/i.exec(relativePath);
    if (!match) throw new Error('CIR page source file path is invalid.');
    prefixes.add(match[1].replace(/\/$/, ''));
  }
  if (prefixes.size !== 1) throw new Error('CIR page files do not share one collection directory.');
  return [...prefixes][0];
}

export async function inspectCirPageCollection(
  directory: string,
  collectionRelativePath: string,
  options: {
    includeRecords?: boolean;
    expectedManifestSha256?: string;
    sourceFiles?: readonly CirPageFileRow[];
  } = {},
): Promise<CirPageCollectionInspection> {
  const root = await realpath(directory);
  const collectionDirectory = path.resolve(root, collectionRelativePath || '.');
  const resolvedCollectionDirectory = await realpath(collectionDirectory);
  if (
    resolvedCollectionDirectory !== root &&
    !resolvedCollectionDirectory.startsWith(`${root}${path.sep}`)
  ) {
    throw new Error('CIR collection directory is outside the configured dataset directory.');
  }

  const manifestPath = path.join(resolvedCollectionDirectory, 'manifest.json');
  const manifestStat = await stat(manifestPath);
  if (!manifestStat.isFile() || manifestStat.size > MAX_CIR_MANIFEST_BYTES) {
    throw new Error('CIR manifest is not a regular file within the configured size limit.');
  }
  const manifestBytes = await readFile(manifestPath);
  if (manifestBytes.length !== manifestStat.size) {
    throw new Error('CIR manifest changed while it was being read.');
  }
  const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
  if (
    options.expectedManifestSha256 !== undefined &&
    options.expectedManifestSha256 !== manifestSha256
  ) {
    throw new Error('CIR manifest checksum does not match the dataset job version.');
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch {
    throw new Error('CIR manifest contains invalid JSON.');
  }
  if (
    !isRecord(manifest) ||
    manifest.schemaVersion !== 1 ||
    manifest.status !== 'retrieval_complete' ||
    manifest.sourceName !== CIR_SOURCE_NAME ||
    manifest.sourceFilterStatus !== CIR_SOURCE_FILTER_STATUS ||
    manifest.endpointTemplate !==
      'https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/annotations/heading/{heading}/JSON?heading_type=Compound&page={page}&source=Cosmetic%20Ingredient%20Review%20(CIR)' ||
    !Number.isSafeInteger(manifest.expectedPages) ||
    Number(manifest.expectedPages) < 1 ||
    Number(manifest.expectedPages) > MAX_CIR_PAGE_COUNT
  ) {
    throw new Error('CIR manifest is incomplete or has unsupported source metadata.');
  }
  const expectedPages = Number(manifest.expectedPages);
  if (
    !isRecord(manifest.categories) ||
    Object.keys(manifest.categories).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(manifest.categories, 'cosmetics') ||
    !Object.prototype.hasOwnProperty.call(manifest.categories, 'uses')
  ) {
    throw new Error('CIR manifest categories are missing or unexpected.');
  }

  const databaseFiles = options.sourceFiles;
  if (databaseFiles && databaseFiles.length !== expectedPages * 2) {
    throw new Error('CIR import job does not contain every manifest page file.');
  }
  const databaseFileByPath = new Map(
    (databaseFiles ?? []).map((file) => [normalizeRelativePath(file.relative_path), file]),
  );
  if (databaseFileByPath.size !== (databaseFiles?.length ?? 0)) {
    throw new Error('CIR import job contains duplicate page file paths.');
  }

  const pages: CirPageFileOption[] = [];
  const records: CirPageRecord[] = [];
  const totals = new Map<CirHeading, { total: number; ids: Set<string> }>();
  const pagesByHeading = new Map<CirHeading, ManifestPage[]>();
  let collectionBytes = 0;

  for (const heading of ['Cosmetics', 'Uses'] as const) {
    const key = heading.toLowerCase();
    const category = manifest.categories[key];
    if (!isRecord(category)) {
      throw new Error(`${heading} collection is incomplete in the CIR manifest.`);
    }
    const pageValues = category.pages;
    if (
      category.heading !== heading ||
      category.status !== 'retrieval_complete' ||
      category.reportedTotalPages !== expectedPages ||
      !Array.isArray(pageValues) ||
      pageValues.length !== expectedPages
    ) {
      throw new Error(`${heading} collection is incomplete in the CIR manifest.`);
    }
    const validatedPages: ManifestPage[] = [];
    for (let page = 1; page <= expectedPages; page += 1) {
      const entry = pageValues[page - 1];
      assertManifestPage(entry, heading, page, expectedPages);
      validatedPages.push(entry);
      collectionBytes += entry.responseBytes;
    }
    pagesByHeading.set(heading, validatedPages);
  }
  if (collectionBytes > MAX_CIR_COLLECTION_BYTES) {
    throw new Error('CIR page collection exceeds the configured aggregate size limit.');
  }

  for (const heading of ['Cosmetics', 'Uses'] as const) {
    const key = heading.toLowerCase();
    const category = manifest.categories[key];
    if (!isRecord(category)) {
      throw new Error(`${heading} collection is incomplete in the CIR manifest.`);
    }
    const categoryPages = pagesByHeading.get(heading);
    if (!categoryPages) {
      throw new Error(`${heading} collection is incomplete in the CIR manifest.`);
    }

    const categoryDirectory = path.join(resolvedCollectionDirectory, key);
    const existingPageNames = (await readdir(categoryDirectory))
      .filter((name) => /^page-\d+\.json$/i.test(name))
      .sort(
        (left, right) =>
          Number(/page-(\d+)\.json/i.exec(left)?.[1]) -
          Number(/page-(\d+)\.json/i.exec(right)?.[1]),
      );
    const expectedPageNames = Array.from(
      { length: expectedPages },
      (_, index) => `page-${index + 1}.json`,
    );
    if (
      existingPageNames.length !== expectedPageNames.length ||
      existingPageNames.some((name, index) => name !== expectedPageNames[index])
    ) {
      throw new Error(`${heading} page files are missing, duplicated, or unexpected.`);
    }

    const seenAnids = new Set<string>();
    let categoryTotal = 0;
    for (let page = 1; page <= expectedPages; page++) {
      const entry = categoryPages[page - 1];
      const relativePagePath = path.join(
        collectionRelativePath,
        key,
        `page-${page}.json`,
      );
      const absolutePagePath = path.resolve(root, relativePagePath);
      const resolvedPagePath = await realpath(absolutePagePath);
      if (!resolvedPagePath.startsWith(`${root}${path.sep}`)) {
        throw new Error(`${heading} page ${page} is outside the configured dataset directory.`);
      }
      const pageStat = await stat(resolvedPagePath);
      if (!pageStat.isFile() || pageStat.size !== entry.responseBytes) {
        throw new Error(`${heading} page ${page} size does not match the manifest.`);
      }
      const body = await readFile(resolvedPagePath);
      if (body.length !== entry.responseBytes) {
        throw new Error(`${heading} page ${page} changed while it was being read.`);
      }
      const actualSha256 = createHash('sha256').update(body).digest('hex');
      if (actualSha256 !== entry.sha256) {
        throw new Error(`${heading} page ${page} SHA-256 does not match the manifest.`);
      }

      let document: unknown;
      try {
        document = JSON.parse(body.toString('utf8'));
      } catch {
        throw new Error(`${heading} page ${page} contains invalid JSON.`);
      }
      if (!isRecord(document) || !isRecord(document.Annotations)) {
        throw new Error(`${heading} page ${page} is missing Annotations metadata.`);
      }
      const annotations = document.Annotations;
      if (
        annotations.Page !== page ||
        annotations.TotalPages !== expectedPages ||
        !Array.isArray(annotations.Annotation)
      ) {
        throw new Error(`${heading} page ${page} response metadata is inconsistent.`);
      }
      const pageRecords = annotations.Annotation;
      if (pageRecords.length !== entry.annotationCount) {
        throw new Error(`${heading} page ${page} annotation count does not match the manifest.`);
      }

      const requestParameters = {
        heading_type: 'Compound',
        page: String(page),
        source: CIR_SOURCE_NAME,
      };
      const fileName = `${key}/page-${page}.json`;
      const relativePath = path.relative(root, resolvedPagePath);
      const pageMetadata: Record<string, unknown> & {
        Page: number;
        TotalPages: number;
      } = {
        ...annotations,
        Page: page,
        TotalPages: expectedPages,
      };
      delete pageMetadata.Annotation;
      const sourceFile = databaseFileByPath.get(normalizeRelativePath(relativePath));
      if (databaseFiles && !sourceFile) {
        throw new Error(`${heading} page ${page} is missing from the import job file list.`);
      }
      if (
        sourceFile &&
        (
          normalizeRelativePath(sourceFile.file_name) !== fileName ||
          sourceFile.byte_length !== entry.responseBytes ||
          sourceFile.source_url !== entry.requestUrl ||
          (sourceFile.sha256 !== null &&
            sourceFile.sha256 !== undefined &&
            sourceFile.sha256 !== entry.sha256)
        )
      ) {
        throw new Error(`${heading} page ${page} import file metadata does not match the manifest.`);
      }

      for (let rowNumber = 1; rowNumber <= pageRecords.length; rowNumber++) {
        const annotation = pageRecords[rowNumber - 1];
        if (!isRecord(annotation)) {
          throw new Error(`${heading} page ${page} contains a non-object annotation.`);
        }
        if (!isValidAnid(annotation.ANID)) {
          throw new Error(`${heading} page ${page} row ${rowNumber} has an invalid ANID.`);
        }
        if (annotation.SourceName !== CIR_SOURCE_NAME) {
          throw new Error(`${heading} page ${page} row ${rowNumber} is not attributed to CIR.`);
        }
        const anid = String(annotation.ANID);
        if (seenAnids.has(anid)) {
          throw new Error(`${heading} collection contains duplicate ANID ${anid}.`);
        }
        seenAnids.add(anid);
        if (options.includeRecords) {
          records.push({
            annotation,
            provenance: {
              heading,
              rowNumber,
              sourceFileId: sourceFile?.id,
              sourceFileName: fileName,
              relativePath,
              pageNumber: page,
              totalPages: expectedPages,
              pageMetadata,
              requestUrl: entry.requestUrl,
              requestParameters,
              retrievedAtUtc: entry.retrievedAtUtc,
              responseSha256: entry.sha256,
              manifestSha256,
            },
          });
        }
      }

      const summary = category.validationSummary;
      if (!isRecord(summary) || summary.retrievalComplete !== true) {
        throw new Error(`${heading} validation summary is missing or incomplete.`);
      }
      categoryTotal += pageRecords.length;
      pages.push({
        id: sourceFile?.id,
        job_id: sourceFile?.job_id,
        file_name: fileName,
        relative_path: relativePath,
        byte_length: body.length,
        source_url: entry.requestUrl,
        sha256: entry.sha256,
        heading,
        pageNumber: page,
        totalPages: expectedPages,
        retrievedAtUtc: entry.retrievedAtUtc,
        annotationCount: pageRecords.length,
        pageMetadata,
        requestParameters,
      });
    }

    const summary = category.validationSummary;
    if (
      !isRecord(summary) ||
      summary.expectedPages !== expectedPages ||
      summary.pagesRetrieved !== expectedPages ||
      summary.totalAnnotations !== categoryTotal ||
      summary.uniqueANIDCount !== seenAnids.size ||
      summary.duplicateANIDCount !== 0 ||
      summary.nonCIRAnnotationCount !== 0 ||
      summary.allANIDsValid !== true ||
      summary.metadataConsistent !== true ||
      summary.hashVerificationPassed !== true
    ) {
      throw new Error(`${heading} validation summary does not match its page collection.`);
    }
    totals.set(heading, { total: categoryTotal, ids: seenAnids });
  }

  if (databaseFiles && databaseFileByPath.size !== pages.length) {
    throw new Error('CIR import job contains unexpected source files.');
  }

  return {
    collectionRelativePath,
    manifestRelativePath: path.relative(root, manifestPath),
    manifestSha256,
    expectedPages,
    files: pages,
    ...(options.includeRecords ? { records } : {}),
    totalAnnotations: [...totals.values()].reduce((sum, value) => sum + value.total, 0),
    uniqueANIDCount: new Set([...totals.values()].flatMap(value => [...value.ids])).size,
  };
}
