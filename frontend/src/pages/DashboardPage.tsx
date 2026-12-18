import { useEffect, useState } from 'react';
import { fetchMyShelfProducts, type UserShelfProduct } from '../services/shelfApi';
import { CARE_CATEGORIES, type CareCategory, type ScreenId } from '../types/care';

interface DashboardPageProps {
  onNavigate: (screen: ScreenId) => void;
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const [items, setItems] = useState<UserShelfProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    fetchMyShelfProducts()
      .then((rows) => {
        if (!cancelled) {
          setItems(rows);
          setErrorMessage(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to load shelf summary.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const countsByCategory = CARE_CATEGORIES.reduce<Record<CareCategory, number>>(
    (acc, category) => {
      acc[category] = 0;
      return acc;
    },
    {
      Skincare: 0,
      Haircare: 0,
      'Body care': 0,
      'Oral care': 0,
      'Personal hygiene': 0,
    },
  );

  for (const item of items) {
    const category = item.product?.category;
    if (category && category in countsByCategory) {
      countsByCategory[category] += 1;
    }
  }

  return (
    <section className="stack">
      <div className="section-header">
        <div>
          <h2>Dashboard</h2>
          <p className="muted">Overview of your personal care shelf by category.</p>
        </div>
        <button type="button" className="btn-primary" onClick={() => onNavigate('add-product')}>
          + Add Product
        </button>
      </div>

      {errorMessage && (
        <div className="alert-error" role="alert">
          {errorMessage}
        </div>
      )}

      <div className="card stat-card">
        <span className="stat-label">Total Saved Products</span>
        <strong className="stat-value">{loading ? '—' : items.length}</strong>
        <span className="muted">
          {loading
            ? 'Loading your shelf...'
            : items.length === 0
              ? 'Your shelf is empty. Add your first product to get started.'
              : 'Loaded securely from your CARE shelf.'}
        </span>
      </div>

      <div className="category-grid">
        {CARE_CATEGORIES.map((category) => (
          <div key={category} className="card">
            <h3>{category}</h3>
            <p className="stat-value-sm">{loading ? '—' : countsByCategory[category]}</p>
            <p className="muted">products</p>
          </div>
        ))}
      </div>
    </section>
  );
}
