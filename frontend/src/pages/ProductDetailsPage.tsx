import type { ScreenId } from '../types/care';

interface ProductDetailsPageProps {
  onNavigate: (screen: ScreenId) => void;
}

export function ProductDetailsPage({ onNavigate }: ProductDetailsPageProps) {
  return (
    <section className="stack">
      <div className="section-header">
        <div>
          <h2>Product Details</h2>
          <p className="muted">
            Displays product metadata, ingredient list, source information, and verification status.
          </p>
        </div>
        <button type="button" className="btn-secondary" onClick={() => onNavigate('my-shelf')}>
          Back to My Shelf
        </button>
      </div>

      <div className="card empty-state">
        <p>Select a product from My Shelf once products are connected in Phase 2–4.</p>
      </div>
    </section>
  );
}
