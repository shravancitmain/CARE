import { useEffect, useState } from 'react';
import { useAuth } from './context/AuthContext';
import { AddProductPage } from './pages/AddProductPage';
import { DashboardPage } from './pages/DashboardPage';
import { DatasetImportsPage } from './pages/DatasetImportsPage';
import { IngredientReferencesPage } from './pages/IngredientReferencesPage';
import { LoginPage } from './pages/LoginPage';
import { MyShelfPage } from './pages/MyShelfPage';
import { ProductDetailsPage } from './pages/ProductDetailsPage';
import { SignUpPage } from './pages/SignUpPage';
import { canEnrichCatalogueIngredients } from './services/catalogueApi';
import { fetchBackendHealth } from './services/healthApi';
import type { ScreenId } from './types/care';

const NAV_ITEMS: Array<{ id: ScreenId; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'add-product', label: 'Add Product' },
  { id: 'my-shelf', label: 'My Shelf' },
  { id: 'product-details', label: 'Product Details' },
  { id: 'ingredient-references', label: 'Ingredient References' },
  { id: 'dataset-imports', label: 'Dataset Imports' },
];

export function App() {
  const { session, user, loading, signingOut, isConfigured, authError, signOut } = useAuth();
  const [activeScreen, setActiveScreen] = useState<ScreenId>('dashboard');
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [authScreen, setAuthScreen] = useState<'login' | 'signup'>('login');
  const [healthState, setHealthState] = useState<'checking' | 'connected' | 'error'>('checking');
  const [healthDetail, setHealthDetail] = useState<string>('Checking backend...');
  const [canManageDatasetImports, setCanManageDatasetImports] = useState(false);

  function openProduct(productId: string) {
    setSelectedProductId(productId);
    setActiveScreen('product-details');
  }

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

  useEffect(() => {
    let active = true;
    if (!session) {
      setCanManageDatasetImports(false);
      return () => {
        active = false;
      };
    }
    canEnrichCatalogueIngredients()
      .then((allowed) => {
        if (active) setCanManageDatasetImports(allowed);
      })
      .catch(() => {
        if (active) setCanManageDatasetImports(false);
      });
    return () => {
      active = false;
    };
  }, [session?.access_token]);

  useEffect(() => {
    if (!session) {
      setActiveScreen('dashboard');
    }
  }, [session]);

  function renderMainContent() {
    if (!isConfigured) {
      return (
        <section className="auth-container">
          <div className="card stack">
            <h2>Supabase Configuration Missing</h2>
            <p className="muted">
              Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in
              your root <code>.env</code> file to enable authentication.
            </p>
          </div>
        </section>
      );
    }

    if (loading) {
      return (
        <section className="auth-container">
          <div className="card">
            <p className="muted">Restoring your session...</p>
          </div>
        </section>
      );
    }

    if (!session) {
      return authScreen === 'login' ? (
        <LoginPage onSwitchToSignUp={() => setAuthScreen('signup')} />
      ) : (
        <SignUpPage onSwitchToLogin={() => setAuthScreen('login')} />
      );
    }

    return (
      <>
        {activeScreen === 'dashboard' && <DashboardPage onNavigate={setActiveScreen} />}
        {activeScreen === 'add-product' && <AddProductPage onProductSelected={openProduct} />}
        {activeScreen === 'my-shelf' && (
          <MyShelfPage onNavigate={setActiveScreen} onSelectProduct={openProduct} />
        )}
        {activeScreen === 'product-details' && (
          <ProductDetailsPage productId={selectedProductId} onNavigate={setActiveScreen} />
        )}
        {activeScreen === 'ingredient-references' && <IngredientReferencesPage />}
        {activeScreen === 'dataset-imports' && canManageDatasetImports && <DatasetImportsPage />}
      </>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-inner">
          <div>
            <h1 className="brand-title">CARE</h1>
            <p className="brand-subtitle">Personal Care Management</p>
          </div>

          <div className="header-actions">
            <span className={`status-badge status-${healthState}`}>{healthDetail}</span>
            {session && user && (
              <div className="user-controls">
                <span className="user-email">{user.email ?? 'Signed in'}</span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void signOut()}
                  disabled={signingOut}
                >
                  {signingOut ? 'Signing out...' : 'Log out'}
                </button>
              </div>
            )}
          </div>
        </div>

        {session ? (
          <nav className="nav-bar" aria-label="Main navigation">
            {NAV_ITEMS.filter(
              (item) => item.id !== 'dataset-imports' || canManageDatasetImports,
            ).map((item) => (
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
        ) : (
          !loading &&
          isConfigured && (
            <nav className="nav-bar" aria-label="Authentication navigation">
              <button
                type="button"
                className={authScreen === 'login' ? 'nav-btn active' : 'nav-btn'}
                onClick={() => setAuthScreen('login')}
              >
                Sign In
              </button>
              <button
                type="button"
                className={authScreen === 'signup' ? 'nav-btn active' : 'nav-btn'}
                onClick={() => setAuthScreen('signup')}
              >
                Sign Up
              </button>
            </nav>
          )
        )}
      </header>

      <main className="main-content">
        {authError && (
          <div className="alert-error" role="alert" style={{ marginBottom: '1rem' }}>
            {authError}
          </div>
        )}
        {renderMainContent()}
      </main>
    </div>
  );
}

export default App;
