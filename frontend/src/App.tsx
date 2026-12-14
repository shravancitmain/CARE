import { useEffect, useState } from 'react';
import { AddProductPage } from './pages/AddProductPage';
import { DashboardPage } from './pages/DashboardPage';
import { MyShelfPage } from './pages/MyShelfPage';
import { ProductDetailsPage } from './pages/ProductDetailsPage';
import { fetchBackendHealth } from './services/healthApi';
import type { ScreenId } from './types/care';

const NAV_ITEMS: Array<{ id: ScreenId; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'add-product', label: 'Add Product' },
  { id: 'my-shelf', label: 'My Shelf' },
  { id: 'product-details', label: 'Product Details' },
];

export function App() {
  const [activeScreen, setActiveScreen] = useState<ScreenId>('dashboard');
  const [healthState, setHealthState] = useState<'checking' | 'connected' | 'error'>('checking');
  const [healthDetail, setHealthDetail] = useState<string>('Checking backend...');

  useEffect(() => {
    let cancelled = false;

    fetchBackendHealth()
      .then((data) => {
        if (cancelled) return;
        setHealthState('connected');
        setHealthDetail(`Backend connected (${data.service})`);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setHealthState('error');
        setHealthDetail(err instanceof Error ? err.message : 'Unable to reach backend');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-inner">
          <div>
            <h1 className="brand-title">CARE</h1>
            <p className="brand-subtitle">Personal Care Management</p>
          </div>
          <span className={`status-badge status-${healthState}`}>{healthDetail}</span>
        </div>

        <nav className="nav-bar" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={activeScreen === item.id ? 'nav-btn active' : 'nav-btn'}
              onClick={() => setActiveScreen(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="main-content">
        {activeScreen === 'dashboard' && <DashboardPage onNavigate={setActiveScreen} />}
        {activeScreen === 'add-product' && <AddProductPage />}
        {activeScreen === 'my-shelf' && <MyShelfPage onNavigate={setActiveScreen} />}
        {activeScreen === 'product-details' && <ProductDetailsPage onNavigate={setActiveScreen} />}
      </main>
    </div>
  );
}

export default App;
