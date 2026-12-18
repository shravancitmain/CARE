import { useState, type FormEvent } from 'react';
import {
  createManualCatalogueProduct,
  fetchExternalLookupJob,
  lookupCatalogueBarcode,
  searchExternalProductSources,
  searchCatalogueProducts,
  startExternalProductLookup,
  type CatalogueProduct,
  type ExternalProductDiscoveryCandidate,
  type ExternalLookupResult,
  type ManualProductInput,
} from '../services/catalogueApi';
import { addProductToShelf } from '../services/shelfApi';
import { CARE_CATEGORIES, type CareCategory } from '../types/care';

interface AddProductPageProps {
  onProductSelected: (productId: string) => void;
}

interface ProductChoice {
  product: CatalogueProduct;
  versionId: string | null;
  versionLabel: string | null;
  barcode: string | null;
}

const EMPTY_MANUAL_PRODUCT: ManualProductInput = {
  canonical_name: '',
  brand: '',
  category: 'Skincare',
  barcode: '',
  barcode_type: '',
  version_label: '',
  market_region: '',
  net_content: '',
  original_ingredient_text: '',
  ingredient_text_language: '',
  source_url: '',
};

export function AddProductPage({ onProductSelected }: AddProductPageProps) {
  const [lookupMode, setLookupMode] = useState<'name' | 'barcode'>('name');
  const [lookupText, setLookupText] = useState('');
  const [matches, setMatches] = useState<ProductChoice[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [shelfMessage, setShelfMessage] = useState<string | null>(null);
  const [addingProductId, setAddingProductId] = useState<string | null>(null);
  const [addedToShelf, setAddedToShelf] = useState<Set<string>>(() => new Set());
  const [manualProduct, setManualProduct] = useState(EMPTY_MANUAL_PRODUCT);
  const [savingManualProduct, setSavingManualProduct] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [externalLookup, setExternalLookup] = useState<ExternalLookupResult | null>(null);
  const [externalLookupError, setExternalLookupError] = useState<string | null>(null);
  const [externalLookupLoading, setExternalLookupLoading] = useState(false);
  const [externalCandidates, setExternalCandidates] = useState<ExternalProductDiscoveryCandidate[]>([]);
  const [externalDiscoveryError, setExternalDiscoveryError] = useState<string | null>(null);

  async function handleExternalLookup(barcodeValue = lookupText.trim()) {
    const barcode = barcodeValue.trim();
    setLookupMode('barcode');
    setLookupText(barcode);
    setExternalLookup(null);
    setExternalLookupError(null);
    setExternalLookupLoading(true);

    try {
      const started = await startExternalProductLookup(barcode);
      if (started.result) {
        setExternalLookup(started.result);
        return;
      }

      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (started.status === 'failed') {
          throw new Error('The external product lookup failed.');
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const job = await fetchExternalLookupJob(started.jobId);
        if (job.status === 'failed') {
          throw new Error(job.error_message ?? 'The external product lookup failed.');
        }
        if (job.result_payload) {
          setExternalLookup(job.result_payload);
          return;
        }
        if (job.status === 'completed' || job.status === 'needs_review') {
          throw new Error('The lookup finished without a product result.');
        }
      }
      setExternalLookupError('Lookup is still processing. You can try searching again shortly.');
    } catch (error) {
      setExternalLookupError(
        error instanceof Error ? error.message : 'Unable to look up this external product.',
      );
    } finally {
      setExternalLookupLoading(false);
    }
  }

  async function handleLookup(event: FormEvent) {
    event.preventDefault();
    setSearchError(null);
    setShelfMessage(null);
    setMatches([]);
    setHasSearched(false);
    setExternalLookup(null);
    setExternalLookupError(null);
    setExternalCandidates([]);
    setExternalDiscoveryError(null);
    const query = lookupText.trim();
    if (query.length < 2) {
      setSearchError('Enter at least 2 characters to search.');
      return;
    }

    setSearching(true);
    try {
      if (lookupMode === 'barcode') {
        const barcodeMatches = await lookupCatalogueBarcode(query);
        setMatches(
          barcodeMatches.flatMap((match) =>
            match.product
              ? [
                  {
                    product: match.product,
                    versionId: match.product_version_id,
                    versionLabel: match.version?.version_label ?? null,
                    barcode: match.barcode,
                  },
                ]
              : [],
          ),
        );
        setHasSearched(true);
      } else {
        const [catalogueResult, externalResult] = await Promise.allSettled([
          searchCatalogueProducts(query),
          searchExternalProductSources(query),
        ]);
        if (catalogueResult.status === 'fulfilled') {
          setMatches(
            catalogueResult.value.map((product) => ({
              product,
              versionId: null,
              versionLabel: null,
              barcode: null,
            })),
          );
        } else {
          setSearchError(
            catalogueResult.reason instanceof Error
              ? catalogueResult.reason.message
              : 'Unable to search the catalogue.',
          );
        }
        if (externalResult.status === 'fulfilled') {
          setExternalCandidates(externalResult.value.candidates);
          if (externalResult.value.sourceErrors.length) {
            setExternalDiscoveryError(
              externalResult.value.sourceErrors
                .map((sourceError) => `${sourceError.sourceName}: ${sourceError.errorCode}`)
                .join('; '),
            );
          }
        } else {
          setExternalDiscoveryError(
            externalResult.reason instanceof Error
              ? externalResult.reason.message
              : 'Unable to search external product sources.',
          );
        }
        setHasSearched(true);
      }
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : 'Unable to search the catalogue.');
    } finally {
      setSearching(false);
    }
  }

  async function handleAddToShelf(choice: ProductChoice) {
    setAddingProductId(choice.product.id);
    setShelfMessage(null);
    try {
      await addProductToShelf(choice.product.id, choice.versionId);
      setAddedToShelf(
        (current) => new Set(current).add(`${choice.product.id}:${choice.versionId ?? ''}`),
      );
      setShelfMessage(`${choice.product.canonical_name} was added to My Shelf.`);
    } catch (error) {
      setShelfMessage(error instanceof Error ? error.message : 'Unable to add this product.');
    } finally {
      setAddingProductId(null);
    }
  }

  function updateManualProduct<Key extends keyof ManualProductInput>(
    key: Key,
    value: ManualProductInput[Key],
  ) {
    setManualProduct((current) => ({ ...current, [key]: value }));
  }

  async function handleManualSubmit(event: FormEvent) {
    event.preventDefault();
    setManualError(null);
    setSavingManualProduct(true);

    try {
      const { productId } = await createManualCatalogueProduct(manualProduct);
      onProductSelected(productId);
    } catch (error) {
      setManualError(error instanceof Error ? error.message : 'Unable to save this product.');
    } finally {
      setSavingManualProduct(false);
    }
  }

  return (
    <section className="stack">
      <div>
        <h2>Add Product</h2>
        <p className="muted">
          Search the shared catalogue first. Barcode results show every matching product/version.
        </p>
      </div>

      <form className="card stack" onSubmit={handleLookup}>
        <label className="field">
          <span>Search by</span>
          <select
            value={lookupMode}
            disabled={searching || externalLookupLoading}
            onChange={(event) => {
              setLookupMode(event.target.value as 'name' | 'barcode');
              setExternalCandidates([]);
              setExternalDiscoveryError(null);
            }}
          >
            <option value="name">Product name or brand</option>
            <option value="barcode">Barcode</option>
          </select>
        </label>
        <label className="field">
          <span>{lookupMode === 'barcode' ? 'Product Barcode' : 'Product or Brand'}</span>
          <div className="input-row">
            <input
              type="text"
              value={lookupText}
              disabled={searching || externalLookupLoading}
              onChange={(event) => {
                setLookupText(event.target.value);
                setExternalCandidates([]);
                setExternalDiscoveryError(null);
              }}
              placeholder={lookupMode === 'barcode' ? 'Enter a barcode' : 'e.g. moisturiser or brand'}
              maxLength={120}
            />
            <button
              type="submit"
              className="btn-primary"
              disabled={searching || externalLookupLoading}
            >
              {searching ? 'Searching...' : 'Search'}
            </button>
          </div>
        </label>

        {searchError && (
          <div className="alert-error" role="alert">
            {searchError}
          </div>
        )}
        {shelfMessage && <div className="notice" role="status">{shelfMessage}</div>}

        {lookupMode === 'name' && hasSearched && (
          <div className="stack">
            <h3>Open Beauty Facts matches ({externalCandidates.length})</h3>
            <p className="muted">
              These are source-reported search results, not catalogue records. CARE does not save
              or overwrite them; review a candidate by barcode to capture provenance and matching.
            </p>
            {externalDiscoveryError && (
              <div className="alert-error" role="alert">{externalDiscoveryError}</div>
            )}
            {externalCandidates.map((candidate, index) => (
              <article
                className="card shelf-item"
                key={`${candidate.source.code}:${candidate.externalRecordId ?? index}`}
              >
                <div>
                  <h3>{candidate.productName || 'Unnamed external product'}</h3>
                  <p className="muted">
                    {[candidate.brand, candidate.quantity, candidate.countries?.join(', ')]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="muted">
                    Deterministic catalogue matches: {candidate.matching.candidates.length}
                    {candidate.matching.ambiguous ? ' · Ambiguous' : ''}
                    {candidate.matching.possibleReformulations ? ' · Possible variants' : ''}
                    {candidate.matching.conflictingBarcodeMappings ? ' · Barcode conflict' : ''}
                  </p>
                  {candidate.sourceConflicts.length > 0 && (
                    <p className="alert-error" role="status">
                      Cross-source differences need review:{' '}
                      {candidate.sourceConflicts
                        .map((conflict) => `${conflict.field} vs. ${conflict.existingSourceName}`)
                        .join('; ')}
                    </p>
                  )}
                  {candidate.sourceConflictError && (
                    <p className="alert-error" role="status">
                      Cross-source comparison unavailable ({candidate.sourceConflictError}).
                    </p>
                  )}
                  <a href={candidate.sourceUrl} target="_blank" rel="noreferrer">
                    Open {candidate.source.name} record
                  </a>
                </div>
                {candidate.source.code === 'open_beauty_facts' &&
                  candidate.barcodeValid &&
                  candidate.barcode && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void handleExternalLookup(candidate.barcode ?? '')}
                    disabled={externalLookupLoading}
                  >
                    Review through Open Beauty Facts
                  </button>
                )}
              </article>
            ))}
            {externalCandidates.length === 0 && !externalDiscoveryError && (
              <p className="muted">No external product matches found.</p>
            )}
          </div>
        )}

        {lookupMode === 'barcode' && hasSearched && (
          <div className="stack">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void handleExternalLookup()}
              disabled={externalLookupLoading}
            >
              {externalLookupLoading ? 'Looking up with Open Beauty Facts...' : 'Search Open Beauty Facts'}
            </button>
            {externalLookupError && (
              <div className="alert-error" role="alert">{externalLookupError}</div>
            )}
            {externalLookup && (
              <ExternalLookupSummary result={externalLookup} onProductSelected={onProductSelected} />
            )}
          </div>
        )}

        {matches.length > 0 ? (
          <div className="stack">
            <h3>Catalogue matches ({matches.length})</h3>
            {matches.map((choice, index) => {
              const shelfKey = `${choice.product.id}:${choice.versionId ?? ''}`;
              const alreadyAdded = addedToShelf.has(shelfKey);
              return (
                <article
                  className="card shelf-item"
                  key={`${choice.product.id}-${choice.versionId ?? 'product'}-${index}`}
                >
                  <div>
                    <h3>{choice.product.canonical_name}</h3>
                    <p className="muted">
                      {[choice.product.brand, choice.product.category, choice.versionLabel]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {choice.barcode && <p className="muted">Barcode: {choice.barcode}</p>}
                    <p className="muted">Verification: {choice.product.verification_status}</p>
                  </div>
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => onProductSelected(choice.product.id)}
                    >
                      Details
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void handleAddToShelf(choice)}
                      disabled={addingProductId === choice.product.id || alreadyAdded}
                    >
                      {addingProductId === choice.product.id
                        ? 'Adding...'
                        : alreadyAdded
                          ? 'Added'
                          : 'Add to My Shelf'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          hasSearched && !searching && !searchError && (
            <p className="muted">No catalogue matches found.</p>
          )
        )}
      </form>

      <form className="card stack" onSubmit={handleManualSubmit}>
        <div>
          <h3>Manual Entry</h3>
          <p className="muted">
            Submitted products and ingredient text are saved as “Needs review”. Ingredient text is
            kept as entered; CARE does not guess ingredient identities.
          </p>
        </div>

        <label className="field">
          <span>Product Name</span>
          <input
            type="text"
            value={manualProduct.canonical_name}
            onChange={(event) => updateManualProduct('canonical_name', event.target.value)}
            maxLength={250}
            required
          />
        </label>

        <div className="form-grid">
          <label className="field">
            <span>Brand (optional)</span>
            <input
              type="text"
              value={manualProduct.brand}
              onChange={(event) => updateManualProduct('brand', event.target.value)}
              maxLength={250}
            />
          </label>
          <label className="field">
            <span>Category</span>
            <select
              value={manualProduct.category}
              onChange={(event) =>
                updateManualProduct('category', event.target.value as CareCategory)
              }
            >
              {CARE_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Version / Variant</span>
            <input
              type="text"
              value={manualProduct.version_label}
              onChange={(event) => updateManualProduct('version_label', event.target.value)}
              maxLength={250}
            />
          </label>
          <label className="field">
            <span>Market Region</span>
            <input
              type="text"
              value={manualProduct.market_region}
              onChange={(event) => updateManualProduct('market_region', event.target.value)}
              maxLength={120}
            />
          </label>
          <label className="field">
            <span>Net Content</span>
            <input
              type="text"
              value={manualProduct.net_content}
              onChange={(event) => updateManualProduct('net_content', event.target.value)}
              maxLength={120}
            />
          </label>
          <label className="field">
            <span>Barcode</span>
            <input
              type="text"
              value={manualProduct.barcode}
              onChange={(event) => updateManualProduct('barcode', event.target.value)}
              maxLength={64}
            />
          </label>
          <label className="field">
            <span>Barcode Type</span>
            <select
              value={manualProduct.barcode_type}
              onChange={(event) => updateManualProduct('barcode_type', event.target.value)}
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
        </div>

        <label className="field">
          <span>Original Ingredient Text (optional)</span>
          <textarea
            value={manualProduct.original_ingredient_text}
            onChange={(event) =>
              updateManualProduct('original_ingredient_text', event.target.value)
            }
            rows={5}
            maxLength={20000}
          />
        </label>

        <div className="form-grid">
          <label className="field">
            <span>Ingredient Text Language</span>
            <input
              type="text"
              value={manualProduct.ingredient_text_language}
              onChange={(event) =>
                updateManualProduct('ingredient_text_language', event.target.value)
              }
              maxLength={32}
            />
          </label>
          <label className="field">
            <span>Source URL (optional)</span>
            <input
              type="url"
              value={manualProduct.source_url}
              onChange={(event) => updateManualProduct('source_url', event.target.value)}
              maxLength={2048}
              placeholder="https://..."
            />
          </label>
        </div>

        {manualError && (
          <div className="alert-error" role="alert">
            {manualError}
          </div>
        )}
        <button type="submit" className="btn-primary" disabled={savingManualProduct}>
          {savingManualProduct ? 'Saving...' : 'Save Product'}
        </button>
      </form>
    </section>
  );
}

function displayExternalField<T>(
  field: { state: string; value: T | null },
  format: (value: T) => string = (value) => String(value),
): string {
  return field.state === 'present' && field.value !== null
    ? format(field.value)
    : `Not supplied (${field.state})`;
}

function ExternalLookupSummary({
  result,
  onProductSelected,
}: {
  result: ExternalLookupResult;
  onProductSelected: (productId: string) => void;
}) {
  const product = result.product;
  return (
    <article className="card stack" aria-live="polite">
      <h3>External result — {result.source.name}</h3>
      <p className="muted">
        Retrieval: {result.retrievalPath}
        {result.fallbackReason ? ` (${result.fallbackReason.replace(/_/g, ' ')})` : ''}
        {' · '}Evidence: {result.evidenceStatus}
      </p>
      <p className="muted">
        This source data is unverified. CARE preserves the original product evidence. It does not
        create canonical ingredients or overwrite existing formulations; parsed ingredient rows
        are attached only when one exact product version is unambiguously matched.
      </p>
      {!product.productFound && (
        <p className="muted">The source did not return a product record for this barcode.</p>
      )}
      <dl className="form-grid">
        <div><dt>Product</dt><dd>{displayExternalField(product.productName)}</dd></div>
        <div><dt>Brand</dt><dd>{displayExternalField(product.brand)}</dd></div>
        <div><dt>Returned barcode</dt><dd>{displayExternalField(product.returnedBarcode)}</dd></div>
        <div><dt>Quantity</dt><dd>{displayExternalField(product.quantity)}</dd></div>
        <div><dt>Packaging</dt><dd>{displayExternalField(product.packaging)}</dd></div>
        <div><dt>Categories</dt><dd>{displayExternalField(product.categories, (items) => items.join(', '))}</dd></div>
        <div><dt>Countries</dt><dd>{displayExternalField(product.countries, (items) => items.join(', '))}</dd></div>
        <div><dt>Ingredients</dt><dd>{displayExternalField(product.ingredientText)}</dd></div>
      </dl>
      {result.validation.issues.length > 0 && (
        <p className="muted">
          Review notes: {result.validation.issues.map((issue) => issue.code).join(', ')}
        </p>
      )}
      {result.sourceConflicts.length > 0 && (
        <div className="alert-error" role="status">
          <strong>Cross-source differences require review.</strong>
          <ul>
            {result.sourceConflicts.map((conflict, index) => (
              <li key={`${conflict.productId}:${conflict.existingSourceCode}:${conflict.field}:${index}`}>
                {conflict.field.replace(/_/g, ' ')} differs from {conflict.existingSourceName}
                {conflict.existingSourceUrl && (
                  <>
                    {' · '}
                    <a href={conflict.existingSourceUrl} target="_blank" rel="noreferrer">
                      open prior source
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.sourceConflictError && (
        <p className="alert-error" role="status">
          Cross-source comparison could not be completed ({result.sourceConflictError}).
        </p>
      )}
      {result.matching.candidates.length > 0 && (
        <div className="stack">
          <h4>Possible catalogue matches ({result.matching.candidates.length})</h4>
          {result.matching.candidates.map((candidate) => (
            <div className="notice" key={`${candidate.productId}:${candidate.versionId ?? ''}`}>
              <strong>{candidate.productName}</strong>
              <span>
                {' · '}{candidate.brand ?? 'Brand unknown'}
                {candidate.versionLabel ? ` · ${candidate.versionLabel}` : ''}
                {candidate.marketRegion ? ` · ${candidate.marketRegion}` : ''}
                {candidate.netContent ? ` · ${candidate.netContent}` : ''}
              </span>
              <span className="muted">
                {' · '}Market/country exact match: {candidate.marketRegionMatches === null ? 'not comparable' : candidate.marketRegionMatches ? 'yes' : 'no'}
                {' · '}Quantity exact match: {candidate.quantityMatches === null ? 'not comparable' : candidate.quantityMatches ? 'yes' : 'no'}
                {' · '}Ingredient text exact match: {candidate.ingredientTextMatches === null ? 'not comparable' : candidate.ingredientTextMatches ? 'yes' : 'no'}
              </span>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => onProductSelected(candidate.productId)}
              >
                Review catalogue record
              </button>
            </div>
          ))}
          {(result.matching.ambiguous ||
            result.matching.duplicateProducts ||
            result.matching.possibleReformulations ||
            result.matching.conflictingBarcodeMappings) && (
            <p className="muted">
              Multiple, duplicate, reformulated, or conflicting catalogue records may exist. CARE
              has not selected or merged a record.
            </p>
          )}
        </div>
      )}
      {product.ingredientText.state === 'present' && result.ingredients.length > 0 && (
        <div className="stack">
          <h4>Deterministic ingredient matches</h4>
          {result.ingredients.map((ingredient) => (
            <p className="muted" key={`${ingredient.position}:${ingredient.rawText}`}>
              {ingredient.position}. {ingredient.rawText} — {ingredient.matchStatus}
              {ingredient.canonicalName ? ` (${ingredient.canonicalName})` : ''}
              {' · unverified'}
            </p>
          ))}
        </div>
      )}
      {result.ingredientReferences.length > 0 && (
        <div className="stack">
          <h4>Automatic ingredient reference lookup</h4>
          <p className="muted">
            PubChem chemical data and attributed annotations are references only; they do not
            establish that a finished product is safe for an individual.
          </p>
          {result.ingredientReferences.map((reference) => (
            <div className="notice" key={reference.ingredientId}>
              <strong>{reference.ingredientName}</strong>
              <p className="muted">
                {reference.status === 'found'
                  ? `PubChem CID ${reference.cid}${reference.cacheHit ? ' · cached' : ''}`
                  : reference.errorCode
                    ? `Lookup unavailable (${reference.errorCode})`
                    : reference.status === 'ambiguous'
                      ? 'Multiple PubChem compounds matched; no compound was selected.'
                      : 'No PubChem record was found.'}
              </p>
              {reference.sourceUrl && (
                <a href={reference.sourceUrl} target="_blank" rel="noreferrer">
                  Open PubChem record
                </a>
              )}
              {reference.cirAnnotations.length > 0 && (
                <p className="muted">
                  CIR-attributed annotations found: {reference.cirAnnotations.length}. These are
                  explicitly source-attributed in PubChem and are not an individualized safety
                  assessment.
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      {result.ingredientReferenceError && (
        <p className="alert-error" role="alert">
          PubChem reference data could not be saved ({result.ingredientReferenceError}). Product
          evidence remains available for review.
        </p>
      )}
      {result.ingredientEnrichmentError && (
        <p
          className={
            result.ingredientEnrichmentError.includes('REQUIRES_REVIEW') ||
            result.ingredientEnrichmentError === 'EXACT_VERSION_MATCH_REQUIRED'
              ? 'notice'
              : 'alert-error'
          }
          role="status"
        >
          {result.ingredientEnrichmentError === 'FORMULATION_MISMATCH_REQUIRES_REVIEW'
            ? 'Ingredient enrichment was blocked because the source text differs from the stored formulation. Source evidence was saved for contributor review; no ingredient rows were added.'
            : result.ingredientEnrichmentError === 'FORMULATION_MATCH_NOT_VERIFIED_REQUIRES_REVIEW'
              ? 'Ingredient enrichment was blocked because the stored formulation could not be verified against this source. Source evidence was saved for contributor review; no ingredient rows were added.'
              : result.ingredientEnrichmentError === 'EXACT_VERSION_MATCH_REQUIRED'
                ? 'Ingredient enrichment was blocked because the barcode did not identify one exact product version. Source evidence was saved for review; no ingredient rows were added.'
                : result.ingredientEnrichmentError === 'CATALOGUE_CONTRIBUTOR_REVIEW_REQUIRED'
                  ? 'The product and its source evidence were saved for review. Ingredient enrichment requires an approved catalogue contributor.'
                  : `Ingredient enrichment failed (${result.ingredientEnrichmentError}). Source evidence remains available for review.`
          }
        </p>
      )}
      <p className="muted">
        Source record: <a href={product.sourceUrl} target="_blank" rel="noreferrer">{product.sourceUrl}</a>
        {' · '}Retrieved: {product.retrievedAt}
      </p>
    </article>
  );
}
