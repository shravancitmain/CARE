import { CARE_CATEGORIES, type ScreenId } from '../types/care';

interface DashboardPageProps {
  onNavigate: (screen: ScreenId) => void;
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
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

      <div className="card stat-card">
        <span className="stat-label">Total Saved Products</span>
        <strong className="stat-value">0</strong>
        <span className="muted">Connect Supabase in Phase 2 to store your shelf.</span>
      </div>

      <div className="category-grid">
        {CARE_CATEGORIES.map((category) => (
          <div key={category} className="card">
            <h3>{category}</h3>
            <p className="stat-value-sm">0</p>
            <p className="muted">products</p>
          </div>
        ))}
      </div>
    </section>
  );
}
