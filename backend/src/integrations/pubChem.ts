const API_BASE_URL = 'https://pubchem.ncbi.nlm.nih.gov/rest';
const SOURCE_URL = 'https://pubchem.ncbi.nlm.nih.gov/';
const MAX_RESPONSE_BYTES = 1_000_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MINIMUM_INTERVAL_MS = 300;
const MAX_RETRIES = 2;

export interface PubChemProperty {
  CID: number;
  Title?: string;
  IUPACName?: string;
  MolecularFormula?: string;
  InChIKey?: string;
}

export interface PubChemReference {
  referenceNumber: number;
  sourceName: string | null;
  sourceId: string | null;
  name: string | null;
  description: string | null;
  url: string | null;
  licenseUrl: string | null;
  citation: string | null;
  publicationDate: string | null;
}

export interface PubChemAnnotation {
  heading: string;
  description: string | null;
  sectionUrl: string | null;
  name: string | null;
  text: string[];
  citations: Array<{ citation: string; publicationDate: string | null }>;
  reference: PubChemReference | null;
}

export interface PubChemIdentifier {
  type: 'CAS' | 'EC';
  value: string;
  reference: PubChemReference | null;
}

export interface PubChemLookupResult {
  status: 'found' | 'not_found' | 'ambiguous';
  normalizedName: string;
  retrievedAt: string;
  cid: number | null;
  title: string | null;
  properties: PubChemProperty[];
  identifiers: PubChemIdentifier[];
  annotations: PubChemAnnotation[];
  cirAnnotations: PubChemAnnotation[];
  sourceUrl: string | null;
  rawResponse: {
    pugRest: unknown;
    pugView: unknown | null;
  };
}

export class PubChemError extends Error {
  constructor(
    public readonly code:
      | 'PUBCHEM_UNAVAILABLE'
      | 'PUBCHEM_TIMEOUT'
      | 'PUBCHEM_RATE_LIMITED'
      | 'PUBCHEM_MALFORMED_RESPONSE'
      | 'PUBCHEM_RESPONSE_TOO_LARGE',
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'PubChemError';
  }
}

export interface PubChemClientConfig {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  minimumRequestIntervalMs?: number;
}

interface PubChemSection {
  TOCHeading?: unknown;
  Description?: unknown;
  URL?: unknown;
  Information?: unknown;
  Section?: unknown;
}

interface PubChemReferenceRaw {
  ReferenceNumber?: unknown;
  SourceName?: unknown;
  SourceID?: unknown;
  Name?: unknown;
  Description?: unknown;
  URL?: unknown;
  LicenseURL?: unknown;
  Citation?: unknown;
  PublicationDate?: unknown;
  Date?: unknown;
}

let requestQueue: Promise<void> = Promise.resolve();
let nextRequestAt = 0;
let pendingRequests = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function safeDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value
    ? null
    : value;
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function scheduleRequest<T>(
  action: () => Promise<T>,
  minimumIntervalMs: number,
): Promise<T> {
  if (pendingRequests >= 200) {
    return Promise.reject(
      new PubChemError('PUBCHEM_RATE_LIMITED', 'PubChem lookup queue is temporarily full.'),
    );
  }

  pendingRequests += 1;
  const scheduled = requestQueue.then(async () => {
    const waitMs = Math.max(0, nextRequestAt - Date.now());
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    try {
      return await action();
    } finally {
      nextRequestAt = Date.now() + Math.max(0, minimumIntervalMs);
      pendingRequests -= 1;
    }
  });
  requestQueue = scheduled.then(
    () => undefined,
    () => undefined,
  );
  return scheduled;
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new PubChemError(
      'PUBCHEM_RESPONSE_TOO_LARGE',
      'PubChem returned a response that was too large to process.',
    );
  }

  if (!response.body) {
    const text = await response.text();
    return text ? parseJson(text) : null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new PubChemError(
          'PUBCHEM_RESPONSE_TOO_LARGE',
          'PubChem returned a response that was too large to process.',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text ? parseJson(text) : null;
  } catch (error) {
    if (error instanceof PubChemError) throw error;
    throw new PubChemError(
      'PUBCHEM_MALFORMED_RESPONSE',
      'PubChem returned invalid JSON or text encoding.',
    );
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PubChemError(
      'PUBCHEM_MALFORMED_RESPONSE',
      'PubChem returned invalid JSON or text encoding.',
    );
  }
}

async function requestJson(
  url: string,
  config: PubChemClientConfig,
): Promise<{ response: Response; body: unknown }> {
  const fetchImpl = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxAttempts = MAX_RETRIES + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const { response, body } = await scheduleRequest(async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        let fetched: Response;
        try {
          fetched = await fetchImpl(url, {
            headers: {
              Accept: 'application/json',
              'User-Agent': 'CARE/0.1.0 (PubChem PUG REST and PUG View)',
            },
            signal: controller.signal,
          });
        } catch {
          clearTimeout(timeout);
          if (controller.signal.aborted) {
            throw new PubChemError('PUBCHEM_TIMEOUT', 'PubChem lookup timed out.');
          }
          throw new PubChemError('PUBCHEM_UNAVAILABLE', 'PubChem is unavailable right now.');
        }
        try {
          let responseBody: unknown;
          if (!fetched.ok && fetched.status !== 404) {
            await fetched.body?.cancel();
            responseBody = null;
          } else {
            try {
              responseBody = await readJsonResponse(fetched);
            } catch (error) {
              if (fetched.status !== 404) throw error;
              responseBody = null;
            }
          }
          return { response: fetched, body: responseBody };
        } finally {
          clearTimeout(timeout);
        }
      }, config.minimumRequestIntervalMs ?? DEFAULT_MINIMUM_INTERVAL_MS);

      if (response.ok || response.status === 404) return { response, body };
      if (response.status === 429) {
        const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
        if (attempt === maxAttempts || (retryAfterMs !== undefined && retryAfterMs > 30_000)) {
          throw new PubChemError(
            'PUBCHEM_RATE_LIMITED',
            'PubChem rate limit was reached.',
            retryAfterMs,
          );
        }
        await new Promise((resolve) =>
          setTimeout(resolve, retryAfterMs ?? 1000 * attempt),
        );
        continue;
      }
      if (response.status >= 500) {
        if (attempt === maxAttempts) {
          throw new PubChemError(
            'PUBCHEM_UNAVAILABLE',
            'PubChem is temporarily unavailable.',
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        continue;
      }
      throw new PubChemError(
        'PUBCHEM_MALFORMED_RESPONSE',
        `PubChem returned HTTP ${response.status}.`,
      );
    } catch (error) {
      if (
        error instanceof PubChemError &&
        ['PUBCHEM_TIMEOUT', 'PUBCHEM_UNAVAILABLE'].includes(error.code) &&
        attempt < maxAttempts
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        continue;
      }
      throw error;
    }
  }

  throw new PubChemError('PUBCHEM_UNAVAILABLE', 'PubChem is temporarily unavailable.');
}

function textValues(value: unknown): string[] {
  if (!isRecord(value)) return [];
  const stringValues = value.StringWithMarkup;
  if (Array.isArray(stringValues)) {
    return stringValues.flatMap((item) =>
      isRecord(item) && typeof item.String === 'string' ? [item.String] : [],
    );
  }
  for (const key of ['String', 'Number', 'Integer', 'Boolean']) {
    const items = value[key];
    if (Array.isArray(items)) {
      return items.map((item) => String(item)).filter(Boolean);
    }
  }
  return [];
}

function getReferenceMap(record: Record<string, unknown>): Map<number, PubChemReference> {
  const references = Array.isArray(record.Reference) ? record.Reference : [];
  const map = new Map<number, PubChemReference>();
  for (const rawReference of references) {
    if (!isRecord(rawReference)) continue;
    const reference = rawReference as PubChemReferenceRaw;
    if (typeof reference.ReferenceNumber !== 'number') continue;
    const citation = asString(reference.Citation);
    map.set(reference.ReferenceNumber, {
      referenceNumber: reference.ReferenceNumber,
      sourceName: asString(reference.SourceName),
      sourceId: asString(reference.SourceID),
      name: asString(reference.Name),
      description: asString(reference.Description),
      url: asString(reference.URL),
      licenseUrl: asString(reference.LicenseURL),
      citation,
      publicationDate:
        safeDate(reference.PublicationDate) ??
        safeDate(reference.Date) ??
        null,
    });
  }
  return map;
}

function collectAnnotations(
  sections: unknown,
  references: Map<number, PubChemReference>,
): PubChemAnnotation[] {
  if (!Array.isArray(sections)) return [];
  const output: PubChemAnnotation[] = [];
  for (const rawSection of sections) {
    if (!isRecord(rawSection)) continue;
    const section = rawSection as PubChemSection;
    const heading = asString(section.TOCHeading) ?? 'PubChem annotation';
    const infos = Array.isArray(section.Information) ? section.Information : [];
    for (const rawInfo of infos) {
      if (!isRecord(rawInfo)) continue;
      const referenceNumber = rawInfo.ReferenceNumber;
      const reference =
        typeof referenceNumber === 'number' ? references.get(referenceNumber) ?? null : null;
      const values = textValues(rawInfo.Value);
      if (!values.length && !asString(rawInfo.Description)) continue;
      const citationValues = [
        ...(Array.isArray(rawInfo.Reference) ? rawInfo.Reference : []),
        ...(Array.isArray(rawInfo.ExtendedReference) ? rawInfo.ExtendedReference : []),
      ];
      const citations = citationValues.flatMap((citationValue) => {
        if (typeof citationValue === 'string') {
          const citation = asString(citationValue);
          return citation ? [{ citation, publicationDate: null }] : [];
        }
        if (!isRecord(citationValue)) return [];
        const citation = asString(citationValue.Citation);
        return citation
          ? [{
              citation,
              publicationDate:
                safeDate(citationValue.PublicationDate) ??
                safeDate(citationValue.Date) ??
                null,
            }]
          : [];
      });
      if (reference?.citation && !citations.some((item) => item.citation === reference.citation)) {
        citations.push({
          citation: reference.citation,
          publicationDate: reference.publicationDate,
        });
      }
      output.push({
        heading,
        description: asString(rawInfo.Description) ?? asString(section.Description),
        sectionUrl: asString(rawInfo.URL) ?? asString(section.URL),
        name: asString(rawInfo.Name),
        text: values,
        citations: citations.filter(
          (item, index, items) =>
            items.findIndex(
              (candidate) =>
                candidate.citation === item.citation &&
                candidate.publicationDate === item.publicationDate,
            ) === index,
        ),
        reference,
      });
    }
    output.push(...collectAnnotations(section.Section, references));
  }
  return output;
}

function collectIdentifiers(
  sections: unknown,
  references: Map<number, PubChemReference>,
): PubChemIdentifier[] {
  if (!Array.isArray(sections)) return [];
  const output: PubChemIdentifier[] = [];
  for (const rawSection of sections) {
    if (!isRecord(rawSection)) continue;
    const section = rawSection as PubChemSection;
    const heading = normalizeText(asString(section.TOCHeading) ?? '');
    const type =
      heading === 'cas' || heading.includes('cas registry')
        ? 'CAS'
        : heading === 'ec number' || heading === 'einecs' || heading === 'ec'
          ? 'EC'
          : null;
    if (type) {
      const infos = Array.isArray(section.Information) ? section.Information : [];
      for (const info of infos) {
        if (!isRecord(info)) continue;
        const referenceNumber = info.ReferenceNumber;
        const reference =
          typeof referenceNumber === 'number' ? references.get(referenceNumber) ?? null : null;
        for (const value of textValues(info.Value)) {
          if (!output.some((identifier) => identifier.type === type && identifier.value === value)) {
            output.push({ type, value, reference });
          }
        }
      }
    }
    output.push(...collectIdentifiers(section.Section, references));
  }
  return output;
}

function isCirReference(annotation: PubChemAnnotation): boolean {
  const sourceName = annotation.reference?.sourceName?.toLocaleLowerCase('en-US') ?? '';
  return sourceName === 'cir' || sourceName.includes('cosmetic ingredient review');
}

function parseProperties(value: unknown): PubChemProperty[] {
  if (!isRecord(value) || !isRecord(value.PropertyTable)) return [];
  const properties = value.PropertyTable.Properties;
  if (!Array.isArray(properties)) return [];
  return properties.filter(
    (property): property is PubChemProperty =>
      isRecord(property) &&
      Number.isInteger(property.CID) &&
      typeof property.CID === 'number',
  );
}

function viewRecords(value: unknown): Record<string, unknown>[] {
  const responses = Array.isArray(value)
    ? value.flatMap((item) =>
        isRecord(item) && Object.prototype.hasOwnProperty.call(item, 'response')
          ? [item.response]
          : [],
      )
    : [value];
  return responses.flatMap((response) =>
    isRecord(response) && isRecord(response.Record) ? [response.Record] : [],
  );
}

export function normalizePubChemName(value: string): string {
  return normalizeText(value)
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parsePubChemResponse(
  normalizedName: string,
  pugRest: unknown,
  pugView: unknown | null,
  retrievedAt = new Date().toISOString(),
): PubChemLookupResult {
  const properties = parseProperties(pugRest);
  if (!properties.length) {
    return {
      status: 'not_found',
      normalizedName,
      retrievedAt,
      cid: null,
      title: null,
      properties: [],
      identifiers: [],
      annotations: [],
      cirAnnotations: [],
      sourceUrl: null,
      rawResponse: { pugRest, pugView },
    };
  }
  if (properties.length > 1) {
    return {
      status: 'ambiguous',
      normalizedName,
      retrievedAt,
      cid: null,
      title: null,
      properties,
      identifiers: [],
      annotations: [],
      cirAnnotations: [],
      sourceUrl: null,
      rawResponse: { pugRest, pugView },
    };
  }

  const property = properties[0];
  const records = viewRecords(pugView);
  const annotations: PubChemAnnotation[] = [];
  const identifiers: PubChemIdentifier[] = [];
  for (const record of records) {
    const references = getReferenceMap(record);
    annotations.push(...collectAnnotations(record.Section, references));
    identifiers.push(...collectIdentifiers(record.Section, references));
  }
  return {
    status: 'found',
    normalizedName,
    retrievedAt,
    cid: property.CID,
    title: property.Title ?? null,
    properties,
    identifiers,
    annotations,
    cirAnnotations: annotations.filter(isCirReference),
    sourceUrl: `${SOURCE_URL}compound/${property.CID}`,
    rawResponse: { pugRest, pugView },
  };
}

export async function lookupPubChemIngredient(
  ingredientName: string,
  config: PubChemClientConfig = {},
): Promise<PubChemLookupResult> {
  const normalizedName = normalizePubChemName(ingredientName);
  if (!normalizedName || normalizedName.length > 250) {
    throw new PubChemError(
      'PUBCHEM_MALFORMED_RESPONSE',
      'A valid ingredient name is required for PubChem lookup.',
    );
  }

  const propertyUrl = new URL(
    `${API_BASE_URL}/pug/compound/name/${encodeURIComponent(normalizedName)}/property/Title,IUPACName,MolecularFormula,InChIKey/JSON`,
  );
  const propertyResponse = await requestJson(propertyUrl.toString(), config);
  if (propertyResponse.response.status === 404) {
    return parsePubChemResponse(normalizedName, null, null);
  }

  const properties = parseProperties(propertyResponse.body);
  if (properties.length !== 1) {
    return parsePubChemResponse(normalizedName, propertyResponse.body, null);
  }

  const viewHeadings = [
    'Names and Identifiers',
    'Chemical and Physical Properties',
    'Toxicity',
    'Use and Manufacturing',
  ];
  const pugView: { heading: string; response: unknown | null }[] = [];
  for (const heading of viewHeadings) {
    const viewUrl = new URL(
      `${API_BASE_URL}/pug_view/data/compound/${properties[0].CID}/JSON`,
    );
    viewUrl.searchParams.set('heading', heading);
    const viewResponse = await requestJson(viewUrl.toString(), config);
    const viewData = viewResponse.response.status === 404 ? null : viewResponse.body;
    if (
      viewData !== null &&
      (!isRecord(viewData) ||
        !isRecord(viewData.Record) ||
        viewData.Record.RecordNumber !== properties[0].CID)
    ) {
      throw new PubChemError(
        'PUBCHEM_MALFORMED_RESPONSE',
        'PubChem returned an annotation record for a different compound.',
      );
    }
    pugView.push({ heading, response: viewData });
  }

  return parsePubChemResponse(
    normalizedName,
    propertyResponse.body,
    pugView,
  );
}

export const PUBCHEM_SOURCE_URL = SOURCE_URL;
