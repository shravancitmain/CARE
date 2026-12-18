import { useCallback, useEffect, useState } from 'react';
import {
  controlDatasetImportJob,
  createDatasetImportJob,
  fetchDatasetImportDatasets,
  fetchDatasetImportFailures,
  fetchDatasetImportJobs,
  type DatasetImportDataset,
  type DatasetImportFailure,
  type DatasetImportJob,
} from '../services/catalogueApi';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function JobCard({
  job,
  onControl,
  onShowFailures,
  busy,
}: {
  job: DatasetImportJob;
  onControl: (jobId: string, action: 'pause' | 'resume' | 'cancel') => void;
  onShowFailures: (jobId: string) => void;
  busy: boolean;
}) {
  const isSrs = job.dataset_code === 'fda_srs';
  const canPause = !isSrs && (job.status === 'processing' || job.status === 'queued');
  const canResume = !isSrs && job.status === 'paused';
  const canCancel = !isSrs && ['queued', 'processing', 'paused'].includes(job.status);
  const progress =
    job.total_records > 0
      ? Math.min(100, Math.floor((job.processed_records / job.total_records) * 100))
      : null;

  return (
    <article className="card stack">
      <div className="section-header">
        <div>
          <h3>{job.dataset_code.replace(/_/g, ' ').toUpperCase()}</h3>
          <p className="muted">Job {job.id}</p>
        </div>
        <span className="status-badge status-checking">{job.status.replace(/_/g, ' ')}</span>
      </div>
      <div className="category-grid">
        <p>Processed: {job.processed_records}{job.total_records ? ` / ${job.total_records}` : ''}</p>
        <p>Stored: {job.imported_records}</p>
        <p>Duplicates: {job.duplicate_records}</p>
        <p>Conflicts: {job.conflict_records}</p>
        <p>Failed: {job.failed_records}</p>
        <p>Retries: {job.retry_count}</p>
      </div>
      {progress !== null && (
        <progress value={progress} max={100} aria-label={`Import progress ${progress}%`} />
      )}
      <p className="muted">
        Checkpoint: file {String(job.checkpoint.file_index ?? '—')}, record{' '}
        {String(job.checkpoint.record_number ?? '—')}
        {' · '}Last heartbeat: {job.last_heartbeat_at
          ? new Date(job.last_heartbeat_at).toLocaleString()
          : 'Not started'}
      </p>
      {Array.isArray(job.error_summary) && job.error_summary.length > 0 && (
        <pre className="preserved-text">{JSON.stringify(job.error_summary, null, 2)}</pre>
      )}
      <div className="button-row">
        {canPause && (
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => onControl(job.id, 'pause')}>
            Pause
          </button>
        )}
        {canResume && (
          <button type="button" className="btn-primary" disabled={busy} onClick={() => onControl(job.id, 'resume')}>
            Resume
          </button>
        )}
        {canCancel && (
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => onControl(job.id, 'cancel')}>
            Cancel
          </button>
        )}
        {job.failed_records > 0 && (
          <button type="button" className="btn-secondary" onClick={() => onShowFailures(job.id)}>
            View failures
          </button>
        )}
      </div>
    </article>
  );
}

export function DatasetImportsPage() {
  const [datasets, setDatasets] = useState<DatasetImportDataset[]>([]);
  const [jobs, setJobs] = useState<DatasetImportJob[]>([]);
  const [failures, setFailures] = useState<DatasetImportFailure[]>([]);
  const [failureJobId, setFailureJobId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [availableDatasets, importJobs] = await Promise.all([
      fetchDatasetImportDatasets(),
      fetchDatasetImportJobs(),
    ]);
    setDatasets(availableDatasets);
    setJobs(importJobs);
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        await refresh();
        if (active) setError(null);
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Unable to load import data.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  async function startJob(datasetCode: DatasetImportDataset['code']) {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const jobId = await createDatasetImportJob(datasetCode);
      setStatus(`Import job ${jobId} was queued.`);
      await refresh();
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : 'Unable to start the import.');
    } finally {
      setBusy(false);
    }
  }

  async function controlJob(jobId: string, action: 'pause' | 'resume' | 'cancel') {
    setBusy(true);
    setError(null);
    try {
      await controlDatasetImportJob(jobId, action);
      await refresh();
    } catch (controlError) {
      setError(controlError instanceof Error ? controlError.message : 'Unable to update the job.');
    } finally {
      setBusy(false);
    }
  }

  async function showFailures(jobId: string) {
    setError(null);
    try {
      setFailures(await fetchDatasetImportFailures(jobId));
      setFailureJobId(jobId);
    } catch (failureError) {
      setError(failureError instanceof Error ? failureError.message : 'Unable to load failures.');
    }
  }

  return (
    <section className="stack">
      <div className="section-header">
        <div className="stack">
          <h2>Dataset imports</h2>
          <p className="muted">
            Contributor-only imports run on the backend from a configured, read-only dataset
            directory. Files are not uploaded through the browser.
          </p>
        </div>
      </div>
      <div className="notice" role="note">
        Imports write private source observations only. They do not create or approve CARE
        ingredients, aliases, identifiers, products, or product formulations. CIR data remains in
        restricted staging until its reuse terms are confirmed.
      </div>
      <div className="notice" role="note">
        Prototype mode supports FDA UNII and paired PubChem CIR imports only. FDA SRS imports,
        SRS job controls/recovery, and identifier reconciliation are unavailable.
      </div>
      {error && <div className="alert-error" role="alert">{error}</div>}
      {status && <div className="notice" role="status">{status}</div>}
      {loading ? (
        <p className="muted">Loading datasets…</p>
      ) : (
        <div className="stack">
          {datasets.map((dataset) => (
            <article className="card stack" key={dataset.code}>
              <div className="section-header">
                <h3>{dataset.name}</h3>
                <span className="status-badge status-checking">
                  {dataset.ready ? 'Files ready' : 'Files missing'}
                </span>
              </div>
              <p>{dataset.description}</p>
              <p className="muted">{dataset.note}</p>
              {dataset.files.map((file) => (
                <p className="muted" key={file.fileName}>
                  {file.fileName} · {formatBytes(file.byteLength)} ·{' '}
                  <a href={file.sourceUrl} target="_blank" rel="noreferrer">Source</a>
                </p>
              ))}
              <button
                type="button"
                className="btn-primary"
                disabled={!dataset.ready || busy}
                onClick={() => void startJob(dataset.code)}
              >
                Queue private staging import
              </button>
            </article>
          ))}
        </div>
      )}
      <section className="stack">
        <div className="section-header">
          <h3>Import history</h3>
        </div>
        {jobs.length === 0 ? (
          <div className="card"><p className="muted">No import jobs found.</p></div>
        ) : (
          jobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              onControl={(jobId, action) => void controlJob(jobId, action)}
              onShowFailures={(jobId) => void showFailures(jobId)}
              busy={busy}
            />
          ))
        )}
      </section>
      {failureJobId && (
        <section className="card stack" aria-live="polite">
          <div className="section-header">
            <h3>Failures for {failureJobId}</h3>
            <button type="button" className="btn-secondary" onClick={() => setFailureJobId(null)}>
              Close
            </button>
          </div>
          {failures.length === 0 ? (
            <p className="muted">No failed records were recorded.</p>
          ) : failures.map((failure, index) => (
            <pre className="preserved-text" key={`${failure.source_row_number}:${failure.error_code}:${index}`}>
              {JSON.stringify(failure, null, 2)}
            </pre>
          ))}
        </section>
      )}
    </section>
  );
}
