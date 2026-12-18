import { useEffect, useMemo, useState } from 'react';
import {
  canEnrichCatalogueIngredients,
  fetchIngredientReferenceSources,
  importOfficialCosIngImport,
  previewOfficialCosIngImport,
  previewIngredientReferenceImport,
  type IngredientReferenceImportPreview,
  type IngredientReferenceImportRequest,
  type IngredientReferenceImportRecord,
  type IngredientReferenceSource,
} from '../services/catalogueApi';

interface MappingFields {
  sourceName: string;
  sourceUrl: string;
  sourceIdentifierType: string;
  sourceIdentifier: string;
  alternativeNames: string;
  description: string;
}

const EMPTY_MAPPING: MappingFields = {
  sourceName: '',
  sourceUrl: '',
  sourceIdentifierType: '',
  sourceIdentifier: '',
  alternativeNames: '',
  description: '',
};

const RECORDS_PER_PAGE = 50;

function isMatchedRecord(record: IngredientReferenceImportRecord): boolean {
  return (
    record.ingredient_id !== null &&
    ['exact_name', 'alias_matched', 'identifier_matched'].includes(
      record.ingredient_match_status,
    )
  );
}

function IngredientReferenceRecordCard({
  record,
}: {
  record: IngredientReferenceImportRecord;
}) {
  const matched = isMatchedRecord(record);

  return (
    <article className="card stack">
      <div className="section-header">
        <h3>{record.source_ingredient_name}</h3>
        <span className="status-badge status-checking">
          {matched ? 'Matched ingredient' : record.ingredient_match_status.replace(/_/g, ' ')}
        </span>
      </div>
      <p className="muted">
        Row {record.source_row_number}
        {record.ingredient_id ? ` · Canonical ingredient ID: ${record.ingredient_id}` : ''}
      </p>
      {record.source_description && <p>{record.source_description}</p>}
      <div className="muted">
        <p>
          Source:{' '}
          <a href={record.source_url} target="_blank" rel="noreferrer">
            {record.source_url}
          </a>
        </p>
        <p>Retrieved: {new Date(record.retrieved_at).toLocaleString()}</p>
        <p>Publication date: {record.publication_date ?? 'Not supplied'}</p>
        {record.source_identifier && (
          <p>
            Source identifier: {record.source_identifier_type} {record.source_identifier}
          </p>
        )}
      </div>
      {record.regulatory_references.length > 0 && (
        <details>
          <summary>Source-reported regulatory references</summary>
          <p className="muted">
            Regulatory listing information only; this does not establish ingredient approval or
            ingredient/product safety.
          </p>
          {record.regulatory_references.map((reference, index) => (
            <pre
              className="preserved-text"
              key={`${record.source_row_number}:regulatory:${index}`}
            >
              {JSON.stringify(reference, null, 2)}
            </pre>
          ))}
        </details>
      )}
      <details>
        <summary>Original source record</summary>
        <pre className="preserved-text">{JSON.stringify(record.original_record, null, 2)}</pre>
      </details>
    </article>
  );
}

export function IngredientReferencesPage() {
  const [sources, setSources] = useState<IngredientReferenceSource[]>([]);
  const [sourceCode, setSourceCode] = useState('');
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [mapping, setMapping] = useState<MappingFields>(EMPTY_MAPPING);
  const [preview, setPreview] = useState<IngredientReferenceImportPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [recordFilter, setRecordFilter] = useState<'all' | 'matched' | 'unmatched'>('all');
  const [recordPage, setRecordPage] = useState(0);
  const [canImportOfficialCosIng, setCanImportOfficialCosIng] = useState<boolean | null>(null);
  const [officialPreview, setOfficialPreview] = useState<Awaited<
    ReturnType<typeof previewOfficialCosIngImport>
  > | null>(null);
  const [officialBusy, setOfficialBusy] = useState(false);
  const [officialError, setOfficialError] = useState<string | null>(null);
  const [officialStatus, setOfficialStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchIngredientReferenceSources()
      .then((sourceList) => {
        if (!active) return;
        setSources(sourceList);
        setSourceCode(sourceList[0]?.code ?? '');
      })
      .catch((error: unknown) => {
        if (active) {
          setSourcesError(
            error instanceof Error ? error.message : 'Unable to load ingredient sources.',
          );
        }
      })
      .finally(() => {
        if (active) setSourcesLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    canEnrichCatalogueIngredients()
      .then((allowed) => {
        if (active) setCanImportOfficialCosIng(allowed);
      })
      .catch((error: unknown) => {
        if (active) {
          setOfficialError(
            error instanceof Error ? error.message : 'Unable to check contributor access.',
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedSource = sources.find((source) => source.code === sourceCode) ?? null;
  const matchedRecords = useMemo(
    () => preview?.records.filter(isMatchedRecord) ?? [],
    [preview],
  );
  const unmatchedRecords = useMemo(
    () => preview?.records.filter((record) => !isMatchedRecord(record)) ?? [],
    [preview],
  );
  const filteredRecords =
    recordFilter === 'matched'
      ? matchedRecords
      : recordFilter === 'unmatched'
        ? unmatchedRecords
        : preview?.records ?? [];
  const pageCount = Math.max(1, Math.ceil(filteredRecords.length / RECORDS_PER_PAGE));
  const visibleRecords = filteredRecords.slice(
    recordPage * RECORDS_PER_PAGE,
    (recordPage + 1) * RECORDS_PER_PAGE,
  );

  function updateMapping(field: keyof MappingFields, value: string) {
    setMapping((current) => ({ ...current, [field]: value }));
    setPreview(null);
    setPreviewError(null);
  }

  function handleFileChange(file: File | null) {
    setSelectedFile(file);
    setPreview(null);
    setPreviewError(null);
  }

  async function handlePreview() {
    setPreview(null);
    setPreviewError(null);

    if (!selectedSource || !selectedFile) {
      setPreviewError('Choose a source and a CSV or JSON file.');
      return;
    }
    if (!mapping.sourceName.trim()) {
      setPreviewError('Enter the source-name column or JSON path.');
      return;
    }
    if (selectedFile.size > 900_000) {
      setPreviewError('The selected file is larger than the 900 KB import limit.');
      return;
    }

    const extension = selectedFile.name.toLowerCase().split('.').pop();
    if (extension !== 'csv' && extension !== 'json') {
      setPreviewError('Choose a file with a .csv or .json extension.');
      return;
    }

    const fieldMapping: IngredientReferenceImportRequest['fieldMapping'] = {
      sourceName: mapping.sourceName.trim(),
    };
    for (const field of [
      'sourceUrl',
      'sourceIdentifierType',
      'sourceIdentifier',
      'alternativeNames',
      'description',
    ] as const) {
      if (mapping[field].trim()) fieldMapping[field] = mapping[field].trim();
    }

    setPreviewing(true);
    try {
      const content = await selectedFile.text();
      const byteLength = new TextEncoder().encode(content).byteLength;
      if (byteLength > 900_000) {
        throw new Error('The selected file is larger than the 900 KB import limit.');
      }

      const request: IngredientReferenceImportRequest = {
        sourceCode: selectedSource.code,
        inputFormat: extension,
        content,
        fieldMapping,
        defaultSourceUrl: selectedSource.officialUrl,
        originalFilename: selectedFile.name,
      };
      const result = await previewIngredientReferenceImport(request);
      setPreview(result);
      setRecordPage(0);
    } catch (error) {
      setPreviewError(
        error instanceof Error ? error.message : 'Unable to preview this ingredient file.',
      );
    } finally {
      setPreviewing(false);
    }
  }

  async function handleOfficialCosIngPreview() {
    setOfficialBusy(true);
    setOfficialError(null);
    setOfficialStatus(null);
    setOfficialPreview(null);
    setPreview(null);
    try {
      const result = await previewOfficialCosIngImport();
      setOfficialPreview(result);
      setPreview(result.preview);
      setRecordPage(0);
    } catch (error) {
      setOfficialError(
        error instanceof Error ? error.message : 'Unable to retrieve the official CosIng exports.',
      );
    } finally {
      setOfficialBusy(false);
    }
  }

  async function handleOfficialCosIngImport() {
    const fileSha256 = officialPreview?.preview.fileSha256;
    if (!fileSha256) {
      setOfficialError('Prepare a fresh CosIng preview before importing.');
      return;
    }
    setOfficialBusy(true);
    setOfficialError(null);
    setOfficialStatus(null);
    try {
      const result = await importOfficialCosIngImport(fileSha256);
      setOfficialStatus(
        `Import ${result.summary.status}: ${result.summary.importedRows} new records, ${result.summary.duplicateRows} duplicates, ${result.summary.conflictRows} conflicts, and ${result.summary.rejectedRows} rejected rows.`,
      );
      setOfficialPreview(null);
      setPreview(null);
    } catch (error) {
      setOfficialError(
        error instanceof Error ? error.message : 'Unable to persist the CosIng reference import.',
      );
    } finally {
      setOfficialBusy(false);
    }
  }

  return (
    <section className="stack">
      <div className="section-header">
        <div className="stack">
          <h2>Ingredient References</h2>
          <p className="muted">
            Review reference data from verified official exports or manually obtained files.
          </p>
        </div>
      </div>

      <div className="notice" role="note">
        Manual CSV and JSON files are preview-only. The official CosIng Annex II–VI workflow
        downloads and validates the Commission exports, then persists them only after an authorized
        contributor explicitly confirms the preview.
      </div>

      {sourcesError && <div className="alert-error" role="alert">{sourcesError}</div>}

      {selectedSource?.code === 'cosing' && (
        <section className="card stack">
          <h3>Official CosIng Annexes II–VI</h3>
          <p className="muted">
            CARE retrieves the Commission’s regulatory annex CSV exports. They are not the full
            CosIng ingredient inventory, do not provide general ingredient functions, and are not
            ingredient- or product-safety conclusions.
          </p>
          {canImportOfficialCosIng === false && (
            <p className="notice" role="status">
              Official CosIng imports are restricted to approved catalogue contributors.
            </p>
          )}
          {canImportOfficialCosIng === null && !officialError && (
            <p className="muted">Checking contributor access…</p>
          )}
          {canImportOfficialCosIng === true && (
            <div className="button-row">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void handleOfficialCosIngPreview()}
                disabled={officialBusy}
              >
                {officialBusy ? 'Retrieving official exports…' : 'Preview official CosIng exports'}
              </button>
              {officialPreview && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleOfficialCosIngImport()}
                  disabled={officialBusy || !officialPreview.preview.fileSha256}
                >
                  {officialBusy ? 'Importing…' : 'Import previewed exports'}
                </button>
              )}
            </div>
          )}
          {officialError && <div className="alert-error" role="alert">{officialError}</div>}
          {officialStatus && <p className="notice" role="status">{officialStatus}</p>}
          {officialPreview && (
            <div className="stack">
              <p>
                Dataset metadata: <strong>{officialPreview.datasetVersion}</strong>
              </p>
              <p className="muted">
                Import fingerprint: {officialPreview.preview.fileSha256}
              </p>
              <ul>
                {officialPreview.sourceFiles.map((file) => (
                  <li key={file.annex}>
                    <a href={file.url} target="_blank" rel="noreferrer">
                      Official Annex {file.annex} export
                    </a>
                    {' · '}{Math.ceil(file.byteLength / 1024)} KB
                    {' · Last updated: '}{file.lastUpdated ?? 'Not supplied'}
                    {' · '}{file.fileMetadata}
                  </li>
                ))}
              </ul>
              <p className="notice">
                Importing stores source-reported regulatory references for review. It does not
                approve an ingredient or establish that a finished product is safe.
              </p>
            </div>
          )}
        </section>
      )}

      <div className="card stack">
        <h3>Import file</h3>
        <div className="form-grid">
          <label className="field">
            Source
            <select
              value={sourceCode}
              onChange={(event) => {
                setSourceCode(event.currentTarget.value);
                setPreview(null);
                setPreviewError(null);
              }}
              disabled={sourcesLoading || sources.length === 0}
            >
              {sources.map((source) => (
                <option key={source.code} value={source.code}>
                  {source.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            CSV or JSON file
            <input
              type="file"
              accept=".csv,.json,text/csv,application/json"
              onChange={(event) => handleFileChange(event.currentTarget.files?.[0] ?? null)}
            />
          </label>
        </div>

        <p className="muted">
          {selectedFile
            ? `Selected: ${selectedFile.name} (${Math.ceil(selectedFile.size / 1024)} KB)`
            : 'No file selected.'}
        </p>

        <h3>Field mapping</h3>
        <p className="muted">
          Enter CSV header names or JSON paths (for example, <code>ingredient.inci</code>).
          Alternative names in a CSV cell may be separated with |.
        </p>
        <div className="form-grid">
          <label className="field">
            Ingredient name field (required)
            <input
              type="text"
              value={mapping.sourceName}
              onChange={(event) => updateMapping('sourceName', event.currentTarget.value)}
              placeholder="INCI name"
            />
          </label>
          <label className="field">
            Source URL field (optional)
            <input
              type="text"
              value={mapping.sourceUrl}
              onChange={(event) => updateMapping('sourceUrl', event.currentTarget.value)}
              placeholder="record_url"
            />
          </label>
          <label className="field">
            Source identifier type field (optional)
            <input
              type="text"
              value={mapping.sourceIdentifierType}
              onChange={(event) =>
                updateMapping('sourceIdentifierType', event.currentTarget.value)
              }
              placeholder="identifier_type"
            />
          </label>
          <label className="field">
            Source identifier field (optional)
            <input
              type="text"
              value={mapping.sourceIdentifier}
              onChange={(event) => updateMapping('sourceIdentifier', event.currentTarget.value)}
              placeholder="identifier"
            />
          </label>
          <label className="field">
            Alternative names field (optional)
            <input
              type="text"
              value={mapping.alternativeNames}
              onChange={(event) => updateMapping('alternativeNames', event.currentTarget.value)}
              placeholder="synonyms"
            />
          </label>
          <label className="field">
            Description field (optional)
            <input
              type="text"
              value={mapping.description}
              onChange={(event) => updateMapping('description', event.currentTarget.value)}
              placeholder="description"
            />
          </label>
        </div>
        {selectedSource && (
          <p className="muted">
            Default source provenance:{' '}
            <a href={selectedSource.officialUrl} target="_blank" rel="noreferrer">
              {selectedSource.officialUrl}
            </a>
          </p>
        )}
        <div className="button-row">
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handlePreview()}
            disabled={previewing || sourcesLoading || !selectedFile || !selectedSource}
          >
            {previewing ? 'Preparing preview…' : 'Preview Import'}
          </button>
        </div>
      </div>

      {previewError && <div className="alert-error" role="alert">{previewError}</div>}

      {preview && (
        <section className="stack" aria-live="polite">
          <div className="section-header">
            <h3>Preview results</h3>
            <span className="muted">Source: {selectedSource?.name ?? preview.sourceCode}</span>
          </div>
          <div className="category-grid">
            <SummaryCard label="Total rows" value={preview.totalRows} />
            <SummaryCard label="Parsed records" value={preview.validRows} />
            <SummaryCard label="Matched ingredients" value={matchedRecords.length} />
            <SummaryCard label="Unmatched / review" value={unmatchedRecords.length} />
            <SummaryCard label="Duplicates" value={preview.duplicateRows} />
            <SummaryCard label="Conflicts" value={preview.conflictRows} />
            <SummaryCard label="Validation errors" value={preview.rejectedRows} />
          </div>

          <div className="stack">
            <div className="section-header">
              <h3>Parsed records</h3>
              <label className="filter-field">
                Show
                <select
                  value={recordFilter}
                  onChange={(event) => {
                    setRecordFilter(event.currentTarget.value as typeof recordFilter);
                    setRecordPage(0);
                  }}
                >
                  <option value="all">All records</option>
                  <option value="matched">Matched ingredients</option>
                  <option value="unmatched">Unmatched / review</option>
                </select>
              </label>
            </div>
            {visibleRecords.length === 0 ? (
              <div className="card">
                <p className="muted">No records in this view.</p>
              </div>
            ) : (
              visibleRecords.map((record) => (
                <IngredientReferenceRecordCard
                  key={`${record.source_row_number}:${record.source_ingredient_name}`}
                  record={record}
                />
              ))
            )}
            {filteredRecords.length > RECORDS_PER_PAGE && (
              <div className="button-row">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setRecordPage((page) => Math.max(0, page - 1))}
                  disabled={recordPage === 0}
                >
                  Previous
                </button>
                <span className="muted">
                  Page {recordPage + 1} of {pageCount} ({filteredRecords.length} records)
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setRecordPage((page) => Math.min(pageCount - 1, page + 1))}
                  disabled={recordPage + 1 >= pageCount}
                >
                  Next
                </button>
              </div>
            )}
          </div>

          <div className="stack">
            <h3>Validation errors ({preview.errors.length})</h3>
            {preview.errors.length === 0 ? (
              <p className="muted">No row validation errors.</p>
            ) : (
              <div className="card stack">
                {preview.errors.slice(0, 100).map((error, index) => (
                  <p className="muted" key={`${error.row ?? 'file'}:${error.field}:${error.code}:${index}`}>
                    {error.row === null ? 'File' : `Row ${error.row}`} · {error.field} · {error.code}
                  </p>
                ))}
                {preview.errors.length > 100 && (
                  <p className="muted">
                    Showing the first 100 errors of {preview.errors.length}.
                  </p>
                )}
              </div>
            )}
          </div>
          <p className="notice">
            Preview only. No import or persistence request was sent. Imported reference facts remain
            unverified and do not establish product safety.
          </p>
        </section>
      )}
    </section>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="card stat-card">
      <span className="stat-label">{label}</span>
      <strong className="stat-value-sm">{value}</strong>
    </div>
  );
}
