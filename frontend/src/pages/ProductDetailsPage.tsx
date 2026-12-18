import { useEffect, useRef, useState, type FormEvent } from 'react';
import { IngredientReferenceCard } from '../components/IngredientReferenceCard';
import {
  addManualIngredientRecord,
  addManualCatalogueBarcode,
  canEnrichCatalogueIngredients,
  createManualCatalogueVersion,
  enrichCatalogueVersionIngredients,
  fetchIngredientReferenceSources,
  fetchCatalogueProduct,
  type ManualBarcodeInput,
  type ManualVersionInput,
  type ManualIngredientInput,
  type ManualIngredientEnrichment,
  type CatalogueProductDetails,
  type IngredientReferenceSource,
} from '../services/catalogueApi';
import type { ScreenId } from '../types/care';

interface ProductDetailsPageProps {
  productId: string | null;
  onNavigate: (screen: ScreenId) => void;
}

const EMPTY_VERSION: ManualVersionInput = {
  barcode: '',
  barcode_type: '',
  version_label: '',
  market_region: '',
  net_content: '',
  original_ingredient_text: '',
  ingredient_text_language: '',
  source_url: '',
};

const EMPTY_BARCODE: ManualBarcodeInput = {
  barcode: '',
  barcode_type: '',
  product_version_id: '',
  source_url: '',
};

const EMPTY_INGREDIENT: ManualIngredientInput = {
  inci_name: '',
  cas_number: '',
  ec_number: '',
  raw_ingredient_text: '',
  position: 1,
  alias_name: '',
  language_code: '',
  alias_type: 'common_name',
  source_url: '',
};

type IngredientEnrichmentState =
  | ManualIngredientEnrichment
  | { status: 'pending'; cid: null; cacheHit: null; sourceUrl: null; errorCode: null };

function ingredientEnrichmentMessage(enrichment: IngredientEnrichmentState): string {
  switch (enrichment.status) {
    case 'pending':
      return 'Saving the ingredient record and checking PubChem...';
    case 'found':
      return `PubChem reference found${enrichment.cid === null ? '' : ` (CID ${enrichment.cid})`}.${enrichment.cacheHit ? ' Reused the cached reference.' : ''} It remains unverified until reviewed.`;
    case 'not_found':
      return 'The ingredient record was saved, but PubChem returned no matching compound.';
    case 'ambiguous':
      return 'The ingredient record was saved, but PubChem returned multiple possible compounds; none was selected.';
    case 'unavailable':
      return 'The ingredient record was saved, but a canonical ingredient reference was unavailable for PubChem lookup.';
    case 'failed':
      return `The ingredient record was saved, but PubChem enrichment failed${enrichment.errorCode ? ` (${enrichment.errorCode})` : ''}.`;
  }
}

function AddIngredientRecordForm({
  versionId,
  onSaved,
}: {
  versionId: string;
  onSaved: () => void;
}) {
  const [ingredient, setIngredient] = useState(EMPTY_INGREDIENT);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [enrichmentStatus, setEnrichmentStatus] = useState<IngredientEnrichmentState | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setErrorMessage(null);
    setEnrichmentStatus({
      status: 'pending',
      cid: null,
      cacheHit: null,
      sourceUrl: null,
      errorCode: null,
    });
    try {
      const result = await addManualIngredientRecord(versionId, ingredient);
      setEnrichmentStatus(result.ingredientEnrichment);
      setIngredient(EMPTY_INGREDIENT);
      onSaved();
    } catch (error) {
      setEnrichmentStatus(null);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to save this ingredient.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <details>
      <summary>Add a manually matched ingredient</summary>
      <form className="card stack compact-form" onSubmit={handleSubmit}>
        <p className="muted">
          Enter the label text and the ingredient reference you confirmed. CARE will not infer this
          match. Position is the ingredient order on the product label.
        </p>
        <div className="form-grid">
          <label className="field">
            <span>Original Label Text</span>
            <input
              value={ingredient.raw_ingredient_text}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, raw_ingredient_text: event.target.value }))
              }
              maxLength={1000}
              required
            />
          </label>
          <label className="field">
            <span>Confirmed INCI Name</span>
            <input
              value={ingredient.inci_name}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, inci_name: event.target.value }))
              }
              maxLength={250}
              required
            />
          </label>
          <label className="field">
            <span>Position on Label</span>
            <input
              type="number"
              min={1}
              step={1}
              value={ingredient.position}
              onChange={(event) =>
                setIngredient((value) => ({
                  ...value,
                  position: Number(event.target.value),
                }))
              }
              required
            />
          </label>
          <label className="field">
            <span>Alias (optional)</span>
            <input
              value={ingredient.alias_name}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, alias_name: event.target.value }))
              }
              maxLength={250}
            />
          </label>
          <label className="field">
            <span>Alias Type</span>
            <select
              value={ingredient.alias_type}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, alias_type: event.target.value }))
              }
            >
              <option value="common_name">Common name</option>
              <option value="inci_variant">INCI variant</option>
              <option value="synonym">Synonym</option>
              <option value="translation">Translation</option>
              <option value="abbreviated">Abbreviated</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="field">
            <span>Language Code (optional)</span>
            <input
              value={ingredient.language_code}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, language_code: event.target.value }))
              }
              maxLength={32}
            />
          </label>
          <label className="field">
            <span>CAS Number (optional)</span>
            <input
              value={ingredient.cas_number}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, cas_number: event.target.value }))
              }
              maxLength={64}
            />
          </label>
          <label className="field">
            <span>EC Number (optional)</span>
            <input
              value={ingredient.ec_number}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, ec_number: event.target.value }))
              }
              maxLength={64}
            />
          </label>
          <label className="field">
            <span>Source URL (optional)</span>
            <input
              type="url"
              value={ingredient.source_url}
              onChange={(event) =>
                setIngredient((value) => ({ ...value, source_url: event.target.value }))
              }
              maxLength={2048}
            />
          </label>
        </div>
        {errorMessage && (
          <div className="alert-error" role="alert">
            {errorMessage}
          </div>
        )}
        {enrichmentStatus && (
          <div
            className={enrichmentStatus.status === 'failed' ? 'alert-error' : 'notice'}
            role={enrichmentStatus.status === 'failed' ? 'alert' : 'status'}
          >
            {ingredientEnrichmentMessage(enrichmentStatus)}
            {enrichmentStatus.sourceUrl && (
              <>
                {' '}
                <a href={enrichmentStatus.sourceUrl} target="_blank" rel="noreferrer">
                  Open PubChem source
                </a>
              </>
            )}
          </div>
        )}
        <button type="submit" className="btn-primary" disabled={saving}>
          {saving ? 'Saving...' : 'Save Ingredient Record'}
        </button>
      </form>
    </details>
  );
}

export function ProductDetailsPage({ productId, onNavigate }: ProductDetailsPageProps) {
  const [details, setDetails] = useState<CatalogueProductDetails | null>(null);
  const [ingredientSources, setIngredientSources] = useState<IngredientReferenceSource[]>([]);
  const [ingredientSourcesLoading, setIngredientSourcesLoading] = useState(true);
  const [ingredientSourcesError, setIngredientSourcesError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshIndex, setRefreshIndex] = useState(0);
  const [versionForm, setVersionForm] = useState(EMPTY_VERSION);
  const [barcodeForm, setBarcodeForm] = useState(EMPTY_BARCODE);
  const [savingVersion, setSavingVersion] = useState(false);
  const [savingBarcode, setSavingBarcode] = useState(false);
  const [writeMessage, setWriteMessage] = useState<string | null>(null);
  const [writeMessageIsError, setWriteMessageIsError] = useState(false);
  const [enrichingIngredients, setEnrichingIngredients] = useState(false);
  const [enrichmentError, setEnrichmentError] = useState<string | null>(null);
  const [enrichmentRetryIndex, setEnrichmentRetryIndex] = useState(0);
  const [canEnrichIngredients, setCanEnrichIngredients] = useState<boolean | null>(null);
  const [enrichmentAccessError, setEnrichmentAccessError] = useState<string | null>(null);
  const enrichmentStarted = useRef(new Set<string>());

  useEffect(() => {
    enrichmentStarted.current.clear();
    setEnrichmentError(null);
  }, [productId]);

  useEffect(() => {
    let cancelled = false;
    canEnrichCatalogueIngredients()
      .then((allowed) => {
        if (!cancelled) setCanEnrichIngredients(allowed);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setEnrichmentAccessError(
            error instanceof Error ? error.message : 'Unable to check ingredient editing access.',
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchIngredientReferenceSources()
      .then((sources) => {
        if (!cancelled) setIngredientSources(sources);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setIngredientSourcesError(
            error instanceof Error ? error.message : 'Unable to load ingredient reference sources.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setIngredientSourcesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!productId) {
      setDetails(null);
      setErrorMessage(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setErrorMessage(null);
    fetchCatalogueProduct(productId)
      .then((result) => {
        if (!cancelled) setDetails(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorMessage(error instanceof Error ? error.message : 'Unable to load product details.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [productId, refreshIndex]);

  useEffect(() => {
    if (!productId || !details || canEnrichIngredients !== true) return;
    const versions = details.versions.filter(
      (version) =>
        version.original_ingredient_text?.trim() &&
        !enrichmentStarted.current.has(version.id),
    );
    if (!versions.length) return;

    let cancelled = false;
    for (const version of versions) enrichmentStarted.current.add(version.id);
    setEnrichingIngredients(true);
    setEnrichmentError(null);

    void (async () => {
      let dataChanged = false;
      const failures: string[] = [];
      for (const version of versions) {
        try {
          const { enrichment } = await enrichCatalogueVersionIngredients(version.id);
          dataChanged =
            dataChanged ||
            enrichment.insertedCount > 0 ||
            enrichment.pubChemReferences.some((reference) => !reference.cacheHit);
          if (enrichment.pubChemReferences.some((reference) => reference.errorCode)) {
            enrichmentStarted.current.delete(version.id);
            failures.push(
              `${version.version_label || 'A product version'} (PubChem lookup or persistence failed)`,
            );
          }
        } catch (error) {
          enrichmentStarted.current.delete(version.id);
          failures.push(
            `${version.version_label || 'A product version'} (${error instanceof Error ? error.message : 'processing failed'})`,
          );
        }
      }

      if (cancelled) return;
      setEnrichingIngredients(false);
      if (failures.length) {
        setEnrichmentError(
          `Automatic ingredient processing needs attention for: ${failures.join(', ')}. Product data remains unchanged.`,
        );
      }
      if (dataChanged) setRefreshIndex((value) => value + 1);
    })();

    return () => {
      cancelled = true;
    };
  }, [canEnrichIngredients, details, enrichmentRetryIndex, productId]);

  async function handleAddVersion(event: FormEvent) {
    event.preventDefault();
    if (!productId) return;
    setSavingVersion(true);
    setWriteMessage(null);
    try {
      await createManualCatalogueVersion(productId, versionForm);
      setVersionForm(EMPTY_VERSION);
      setWriteMessageIsError(false);
      setWriteMessage('Version saved as Needs review. Any supplied ingredient text was preserved.');
      setRefreshIndex((value) => value + 1);
    } catch (error) {
      setWriteMessageIsError(true);
      setWriteMessage(error instanceof Error ? error.message : 'Unable to save this version.');
    } finally {
      setSavingVersion(false);
    }
  }

  async function handleAddBarcode(event: FormEvent) {
    event.preventDefault();
    if (!productId) return;
    setSavingBarcode(true);
    setWriteMessage(null);
    try {
      await addManualCatalogueBarcode(productId, barcodeForm);
      setBarcodeForm(EMPTY_BARCODE);
      setWriteMessageIsError(false);
      setWriteMessage('Barcode mapping saved as Needs review; it was not marked as primary.');
      setRefreshIndex((value) => value + 1);
    } catch (error) {
      setWriteMessageIsError(true);
      setWriteMessage(error instanceof Error ? error.message : 'Unable to save this barcode.');
    } finally {
      setSavingBarcode(false);
    }
  }

  return (
    <section className="stack">
      <div className="section-header">
        <div>
          <h2>Product Details</h2>
          <p className="muted">Product versions, recorded ingredients, evidence and review status.</p>
        </div>
        <button type="button" className="btn-secondary" onClick={() => onNavigate('my-shelf')}>
          Back to My Shelf
        </button>
      </div>

      {loading && (
        <div className="card">
          <p className="muted">Loading product details...</p>
        </div>
      )}

      {errorMessage && (
        <div className="alert-error" role="alert">
          {errorMessage}
        </div>
      )}
      {enrichingIngredients && (
        <div className="notice" role="status">
          CARE is matching ingredient names and checking cached reference information.
        </div>
      )}
      {enrichmentAccessError && (
        <div className="alert-error" role="alert">
          {enrichmentAccessError}
        </div>
      )}
      {canEnrichIngredients === false &&
        details?.versions.some((version) => version.original_ingredient_text?.trim()) && (
          <div className="notice" role="status">
            Automatic ingredient enrichment is restricted to approved catalogue contributors.
            Source-reported formulation evidence remains available below.
          </div>
        )}
      {enrichmentError && (
        <div className="alert-error" role="alert">
          <p>{enrichmentError}</p>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setEnrichmentRetryIndex((value) => value + 1)}
          >
            Retry automatic ingredient processing
          </button>
        </div>
      )}

      {!loading && !errorMessage && !details && (
        <div className="card empty-state">
          <p>Select a product from the catalogue or My Shelf to view its details.</p>
        </div>
      )}

      {details && (
        <>
          <div className="card stack">
            <div>
              <h3>{details.product.canonical_name}</h3>
              <p className="muted">
                {[details.product.brand, details.product.category].filter(Boolean).join(' · ')}
              </p>
            </div>
            <p>
              Verification status: <strong>{details.product.verification_status}</strong>
            </p>
          </div>

          <section className="stack">
            <h3>Versions</h3>
            {details.versions.length === 0 ? (
              <div className="card"><p className="muted">No version records are available.</p></div>
            ) : (
              details.versions.map((version) => (
                <article className="card stack" key={version.id}>
                  <div>
                    <h4>{version.version_label || 'Unlabelled version'}</h4>
                    <p className="muted">
                      {[version.market_region, version.net_content, version.is_current ? 'Current' : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <p className="muted">Verification: {version.verification_status}</p>
                  </div>
                  {version.original_ingredient_text ? (
                    <div className="stack">
                      <h4>Original Ingredient Text</h4>
                      <p className="preserved-text">{version.original_ingredient_text}</p>
                      {version.ingredient_text_language && (
                        <p className="muted">Language: {version.ingredient_text_language}</p>
                      )}
                    </div>
                  ) : (
                    <p className="muted">No ingredient text has been recorded for this version.</p>
                  )}
                  {version.ingredients.length > 0 && (
                    <div className="stack">
                      <h4>Ingredient Records</h4>
                      <ol className="ingredient-list">
                        {version.ingredients.map((item) => (
                          <li key={item.id}>
                            <span>{item.raw_ingredient_text}</span>
                            <span className="muted">
                              {item.ingredient
                                ? `${item.ingredient.inci_name} · ${item.match_status}`
                                : `Unmatched · ${item.match_status}`}
                            </span>
                            {item.aliases.length > 0 && (
                              <span className="muted">
                                Aliases: {item.aliases.map((alias) => alias.alias_name).join(', ')}
                              </span>
                            )}
                            {item.references.length > 0 ? (
                              <div className="stack compact-form">
                                <strong>Ingredient references</strong>
                                {item.references.map((reference) => (
                                  <IngredientReferenceCard
                                    key={reference.id}
                                    reference={reference}
                                  />
                                ))}
                              </div>
                            ) : (
                              <p className="muted">
                                No persisted ingredient reference is available. This does not
                                indicate that a lookup is pending, failed, or a safety assessment.
                              </p>
                            )}
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                  <AddIngredientRecordForm
                    key={version.id}
                    versionId={version.id}
                    onSaved={() => {
                      setWriteMessageIsError(false);
                      setWriteMessage('Ingredient mapping and evidence saved for review.');
                      setRefreshIndex((value) => value + 1);
                    }}
                  />
                </article>
              ))
            )}
          </section>

          <section className="stack">
            <h3>Ingredient Reference Sources</h3>
            <p className="muted">
              Available access methods vary by source. CARE does not scrape sources without an
              authorized access method, and source references do not establish finished-product
              safety.
            </p>
            {ingredientSourcesLoading && (
              <div className="card"><p className="muted">Loading source access information...</p></div>
            )}
            {ingredientSourcesError && (
              <div className="alert-error" role="alert">{ingredientSourcesError}</div>
            )}
            {!ingredientSourcesLoading && !ingredientSourcesError &&
              ingredientSources.map((source) => (
                <article className="card stack" key={source.code}>
                  <h4>{source.name}</h4>
                  <p>{source.role}</p>
                  <p className="muted">{source.accessMethod}</p>
                  <p className="muted">{source.accessNotes}</p>
                  <p className="muted">
                    Status:{' '}
                    {source.status === 'official_bulk_import_available'
                      ? 'Official contributor-triggered bulk import available'
                      : 'Manual reference required'}
                  </p>
                  <a href={source.officialUrl} target="_blank" rel="noreferrer">
                    Open official source
                  </a>
                </article>
              ))}
          </section>

          <section className="stack">
            <h3>Source Evidence</h3>
            {details.evidence.length === 0 ? (
              <div className="card"><p className="muted">No evidence records are available.</p></div>
            ) : (
              details.evidence.map((record) => (
                <article className="card stack" key={record.id}>
                  <p>
                    <strong>{record.source?.name ?? 'Unknown source'}</strong>
                    {' · '}
                    {record.evidence_status}
                  </p>
                  {record.original_product_name && (
                    <p className="muted">Source name: {record.original_product_name}</p>
                  )}
                  {record.barcode && <p className="muted">Barcode: {record.barcode}</p>}
                  {record.source_url && (
                    <p>
                      <a href={record.source_url} target="_blank" rel="noreferrer">
                        View source
                      </a>
                    </p>
                  )}
                  {record.original_ingredient_text && (
                    <p className="preserved-text">{record.original_ingredient_text}</p>
                  )}
                  {record.conflict_notes && <p className="muted">{record.conflict_notes}</p>}
                  <p className="muted">
                    Retrieved {new Date(record.retrieved_at).toLocaleString()}
                  </p>
                </article>
              ))
            )}
          </section>

          <section className="stack">
            <h3>Barcode Mappings</h3>
            {details.barcodes.length === 0 ? (
              <div className="card"><p className="muted">No barcodes have been recorded.</p></div>
            ) : (
              <div className="card stack">
                {details.barcodes.map((barcode) => {
                  const version = details.versions.find(
                    (entry) => entry.id === barcode.product_version_id,
                  );
                  return (
                    <p key={barcode.id}>
                      {barcode.barcode}
                      {barcode.barcode_type ? ` · ${barcode.barcode_type}` : ''}
                      {version ? ` · ${version.version_label || 'Unlabelled version'}` : ''}
                      {barcode.is_primary ? ' · Marked primary' : ' · Not marked primary'}
                    </p>
                  );
                })}
              </div>
            )}
          </section>

          <section className="stack">
            <h3>Add Version or Barcode</h3>
            <p className="muted">
              New records are append-only and marked “Needs review”. Barcode mappings are never
              automatically selected as primary.
            </p>

            {writeMessage && (
              <div className={writeMessageIsError ? 'alert-error' : 'notice'} role="status">
                {writeMessage}
              </div>
            )}

            <form className="card stack" onSubmit={handleAddVersion}>
              <h4>Add Product Version</h4>
              <div className="form-grid">
                <label className="field">
                  <span>Version / Variant</span>
                  <input
                    value={versionForm.version_label}
                    onChange={(event) =>
                      setVersionForm((value) => ({ ...value, version_label: event.target.value }))
                    }
                    maxLength={250}
                  />
                </label>
                <label className="field">
                  <span>Market Region</span>
                  <input
                    value={versionForm.market_region}
                    onChange={(event) =>
                      setVersionForm((value) => ({ ...value, market_region: event.target.value }))
                    }
                    maxLength={120}
                  />
                </label>
                <label className="field">
                  <span>Net Content</span>
                  <input
                    value={versionForm.net_content}
                    onChange={(event) =>
                      setVersionForm((value) => ({ ...value, net_content: event.target.value }))
                    }
                    maxLength={120}
                  />
                </label>
                <label className="field">
                  <span>Barcode (optional)</span>
                  <input
                    value={versionForm.barcode}
                    onChange={(event) =>
                      setVersionForm((value) => ({ ...value, barcode: event.target.value }))
                    }
                    maxLength={64}
                  />
                </label>
                <label className="field">
                  <span>Barcode Type</span>
                  <select
                    value={versionForm.barcode_type}
                    onChange={(event) =>
                      setVersionForm((value) => ({ ...value, barcode_type: event.target.value }))
                    }
                  >
                    <option value="">Not specified</option>
                    <option value="EAN_13">EAN-13</option>
                    <option value="EAN_8">EAN-8</option>
                    <option value="UPC_A">UPC-A</option>
                    <option value="UPC_E">UPC-E</option>
                    <option value="GTIN_14">GTIN-14</option>
                    <option value="OTHER">Other</option>
                  </select>
                </label>
                <label className="field">
                  <span>Source URL</span>
                  <input
                    type="url"
                    value={versionForm.source_url}
                    onChange={(event) =>
                      setVersionForm((value) => ({ ...value, source_url: event.target.value }))
                    }
                    maxLength={2048}
                  />
                </label>
              </div>
              <label className="field">
                <span>Original Ingredient Text</span>
                <textarea
                  value={versionForm.original_ingredient_text}
                  onChange={(event) =>
                    setVersionForm((value) => ({
                      ...value,
                      original_ingredient_text: event.target.value,
                    }))
                  }
                  rows={4}
                  maxLength={20000}
                />
              </label>
              <label className="field">
                <span>Ingredient Text Language</span>
                <input
                  value={versionForm.ingredient_text_language}
                  onChange={(event) =>
                    setVersionForm((value) => ({
                      ...value,
                      ingredient_text_language: event.target.value,
                    }))
                  }
                  maxLength={32}
                />
              </label>
              <button type="submit" className="btn-primary" disabled={savingVersion}>
                {savingVersion ? 'Saving...' : 'Save Version'}
              </button>
            </form>

            <form className="card stack" onSubmit={handleAddBarcode}>
              <h4>Add Barcode Mapping</h4>
              <div className="form-grid">
                <label className="field">
                  <span>Barcode</span>
                  <input
                    value={barcodeForm.barcode}
                    onChange={(event) =>
                      setBarcodeForm((value) => ({ ...value, barcode: event.target.value }))
                    }
                    maxLength={64}
                    minLength={4}
                    required
                  />
                </label>
                <label className="field">
                  <span>Barcode Type</span>
                  <select
                    value={barcodeForm.barcode_type}
                    onChange={(event) =>
                      setBarcodeForm((value) => ({ ...value, barcode_type: event.target.value }))
                    }
                  >
                    <option value="">Not specified</option>
                    <option value="EAN_13">EAN-13</option>
                    <option value="EAN_8">EAN-8</option>
                    <option value="UPC_A">UPC-A</option>
                    <option value="UPC_E">UPC-E</option>
                    <option value="GTIN_14">GTIN-14</option>
                    <option value="OTHER">Other</option>
                  </select>
                </label>
                <label className="field">
                  <span>Product Version (optional)</span>
                  <select
                    value={barcodeForm.product_version_id}
                    onChange={(event) =>
                      setBarcodeForm((value) => ({
                        ...value,
                        product_version_id: event.target.value,
                      }))
                    }
                  >
                    <option value="">No specific version</option>
                    {details.versions.map((version) => (
                      <option key={version.id} value={version.id}>
                        {version.version_label || 'Unlabelled version'}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Source URL (optional)</span>
                  <input
                    type="url"
                    value={barcodeForm.source_url}
                    onChange={(event) =>
                      setBarcodeForm((value) => ({ ...value, source_url: event.target.value }))
                    }
                    maxLength={2048}
                  />
                </label>
              </div>
              <button type="submit" className="btn-primary" disabled={savingBarcode}>
                {savingBarcode ? 'Saving...' : 'Save Barcode Mapping'}
              </button>
            </form>
          </section>
        </>
      )}
    </section>
  );
}
