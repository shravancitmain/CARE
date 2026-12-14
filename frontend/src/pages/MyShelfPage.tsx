import { useState } from 'react';
import { CARE_CATEGORIES, type ScreenId } from '../types/care';

interface MyShelfPageProps {
  onNavigate: (screen: ScreenId) => void;
}

export function MyShelfPage({ onNavigate }: MyShelfPageProps) {
  const [selectedCategory, setSelectedCategory] = useState<string>('All');

  return (
    <section className="stack">
      <div className="section-header">
        <div>
          <h2>My Shelf</h2>
          <p className="muted">Products you currently own.</p>
        </div>

        <label className="filter-field">
          <span>Category</span>
          <select
            value={selectedCategory}
            onChange={(event) => setSelectedCategory(event.target.value)}
          >
            <option value="All">All</option>
            {CARE_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="card empty-state">
        <p>No products on your shelf yet (filter: {selectedCategory}).</p>
        <button type="button" className="btn-secondary" onClick={() => onNavigate('add-product')}>
          Go to Add Product
        </button>
      </div>
    </section>
  );
}
