import { useState, type FormEvent } from 'react';

export function AddProductPage() {
  const [barcode, setBarcode] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const cleaned = barcode.trim();
    if (!cleaned) {
      setStatusMessage('Please enter a barcode first.');
      return;
    }
    setStatusMessage(
      `Barcode "${cleaned}" captured. Barcode lookup via backend and n8n will be wired in Phases 3 and 4.`,
    );
  }

  return (
    <section className="stack">
      <div>
        <h2>Add Product</h2>
        <p className="muted">Look up a product by barcode or add it manually.</p>
      </div>

      <form className="card stack" onSubmit={handleSubmit}>
        <label className="field">
          <span>Product Barcode</span>
          <div className="input-row">
            <input
              type="text"
              value={barcode}
              onChange={(event) => setBarcode(event.target.value)}
              placeholder="e.g. 3337875597388"
            />
            <button type="submit" className="btn-primary">
              Search
            </button>
          </div>
        </label>

        {statusMessage && <div className="notice">{statusMessage}</div>}
      </form>

      <div className="card stack">
        <h3>Manual Entry</h3>
        <p className="muted">
          If a barcode cannot be found in the CARE catalogue or Open Beauty Facts, manual entry
          will be available here in Phase 3 &amp; 5.
        </p>
      </div>
    </section>
  );
}
