import { useEffect, useMemo, useState } from 'react';
import {
  fetchMyShelfProducts,
  removeProductFromShelf,
  updateShelfProduct,
  type ShelfProductUpdate,
  type ShelfStatus,
  type UserShelfProduct,
} from '../services/shelfApi';
import {
  calculatePaoDate,
  shelfExpiryForSorting,
} from '../services/shelfValidation';
import { CARE_CATEGORIES, type ScreenId } from '../types/care';

interface MyShelfPageProps {
  onNavigate: (screen: ScreenId) => void;
  onSelectProduct: (productId: string) => void;
}

interface ShelfProductDraft {
  custom_nickname: string;
  status: ShelfStatus;
  purchased_at: string;
  opened_at: string;
  expires_at: string;
  period_after_opening_months: string;
  notes: string;
}

const SHELF_STATUSES: ShelfStatus[] = [
  'unopened',
  'active',
  'finished',
  'expired',
  'discarded',
  'archived',
];

function createDraft(item: UserShelfProduct): ShelfProductDraft {
  return {
    custom_nickname: item.custom_nickname ?? '',
    status: isShelfStatus(item.status) ? item.status : 'active',
    purchased_at: item.purchased_at ?? '',
    opened_at: item.opened_at ?? '',
    expires_at: item.expires_at ?? '',
    period_after_opening_months:
      item.period_after_opening_months === null
        ? ''
        : String(item.period_after_opening_months),
    notes: item.notes ?? '',
  };
}

function isShelfStatus(value: string): value is ShelfStatus {
  return SHELF_STATUSES.includes(value as ShelfStatus);
}

export function MyShelfPage({ onNavigate, onSelectProduct }: MyShelfPageProps) {
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedStatus, setSelectedStatus] = useState<string>('All');
  const [sortBy, setSortBy] = useState<'created' | 'name' | 'purchased' | 'expiry'>('created');
  const [items, setItems] = useState<UserShelfProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [removingItemId, setRemovingItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ShelfProductDraft | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);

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
          setErrorMessage(err instanceof Error ? err.message : 'Failed to load shelf.');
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

  const filteredItems = useMemo(() => {
    const filtered = items.filter((item) => {
      const categoryMatches =
        selectedCategory === 'All' || item.product?.category === selectedCategory;
      const statusMatches = selectedStatus === 'All' || item.status === selectedStatus;
      return categoryMatches && statusMatches;
    });

    return filtered.sort((left, right) => {
      if (sortBy === 'name') {
        return (left.custom_nickname || left.product?.canonical_name || '').localeCompare(
          right.custom_nickname || right.product?.canonical_name || '',
        );
      }
      if (sortBy === 'purchased') {
        return (right.purchased_at ?? '').localeCompare(left.purchased_at ?? '');
      }
      if (sortBy === 'expiry') {
        const leftExpiry = shelfExpiryForSorting(
          left.expires_at,
          left.opened_at,
          left.period_after_opening_months,
        );
        const rightExpiry = shelfExpiryForSorting(
          right.expires_at,
          right.opened_at,
          right.period_after_opening_months,
        );
        return (leftExpiry ?? '9999-12-31').localeCompare(rightExpiry ?? '9999-12-31');
      }
      return right.created_at.localeCompare(left.created_at);
    });
  }, [items, selectedCategory, selectedStatus, sortBy]);

  async function handleRemove(item: UserShelfProduct) {
    setRemovingItemId(item.id);
    setErrorMessage(null);
    try {
      await removeProductFromShelf(item.id);
      setItems((current) => current.filter((entry) => entry.id !== item.id));
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to remove product from shelf.');
    } finally {
      setRemovingItemId(null);
    }
  }

  function startEditing(item: UserShelfProduct) {
    setEditingItemId(item.id);
    setDraft(createDraft(item));
    setErrorMessage(null);
  }

  async function handleSave(item: UserShelfProduct) {
    if (!draft) return;
    setSavingItemId(item.id);
    setErrorMessage(null);
    const paoMonths = draft.period_after_opening_months.trim()
      ? Number(draft.period_after_opening_months)
      : null;
    const update: ShelfProductUpdate = {
      custom_nickname: draft.custom_nickname.trim() || null,
      status: draft.status,
      purchased_at: draft.purchased_at || null,
      opened_at: draft.opened_at || null,
      expires_at: draft.expires_at || null,
      period_after_opening_months: paoMonths,
      notes: draft.notes.trim() || null,
    };
    try {
      await updateShelfProduct(item.id, update);
      setItems((current) =>
        current.map((entry) =>
          entry.id === item.id
            ? {
                ...entry,
                ...update,
              }
            : entry,
        ),
      );
      setEditingItemId(null);
      setDraft(null);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update shelf item.');
    } finally {
      setSavingItemId(null);
    }
  }

  return (
    <section className="stack">
      <div className="section-header">
        <div>
          <h2>My Shelf</h2>
          <p className="muted">Products you currently own, with personal use and date tracking.</p>
        </div>

        <div className="form-grid">
          <label className="filter-field">
            <span>Category</span>
            <select
              value={selectedCategory}
              onChange={(event) => setSelectedCategory(event.target.value)}
            >
              <option value="All">All categories</option>
              {CARE_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-field">
            <span>Status</span>
            <select value={selectedStatus} onChange={(event) => setSelectedStatus(event.target.value)}>
              <option value="All">All statuses</option>
              {SHELF_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-field">
            <span>Sort by</span>
            <select
              value={sortBy}
              onChange={(event) =>
                setSortBy(event.target.value as 'created' | 'name' | 'purchased' | 'expiry')
              }
            >
              <option value="created">Recently added</option>
              <option value="name">Name</option>
              <option value="purchased">Purchase date</option>
              <option value="expiry">Expiry / PAO date</option>
            </select>
          </label>
        </div>
      </div>

      {errorMessage && (
        <div className="alert-error" role="alert">
          {errorMessage}
        </div>
      )}

      {loading ? (
        <div className="card">
          <p className="muted">Loading your shelf...</p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="card empty-state">
          <p>No products on your shelf match these filters.</p>
          <button type="button" className="btn-secondary" onClick={() => onNavigate('add-product')}>
            Go to Add Product
          </button>
        </div>
      ) : (
        <div className="stack">
          {filteredItems.map((item) => {
            const paoDate = calculatePaoDate(
              item.opened_at,
              item.period_after_opening_months,
            );
            const isEditing = editingItemId === item.id && draft !== null;
            return (
              <article key={item.id} className="card stack">
                <div className="shelf-item">
                  <div>
                    <h3>{item.custom_nickname || item.product?.canonical_name || 'Unnamed product'}</h3>
                    <p className="muted">
                      {[item.product?.brand, item.product?.category, item.status]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <p className="muted">
                      {item.purchased_at ? `Purchased ${item.purchased_at}` : 'Purchase date not set'}
                      {' · '}
                      {item.opened_at ? `Opened ${item.opened_at}` : 'Opened date not set'}
                    </p>
                    <p className="muted">
                      {item.expires_at ? `Expiry ${item.expires_at}` : 'Expiry date not set'}
                      {paoDate ? ` · Estimated PAO date ${paoDate}` : ''}
                      {item.period_after_opening_months
                        ? ` · PAO ${item.period_after_opening_months} months`
                        : ''}
                    </p>
                    {item.notes && <p className="preserved-text">{item.notes}</p>}
                  </div>
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        if (item.product) onSelectProduct(item.product.id);
                      }}
                      disabled={!item.product}
                    >
                      View Details
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        if (isEditing) {
                          setEditingItemId(null);
                          setDraft(null);
                        } else {
                          startEditing(item);
                        }
                      }}
                      disabled={savingItemId === item.id}
                    >
                      {isEditing ? 'Cancel edit' : 'Edit'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void handleRemove(item)}
                      disabled={removingItemId === item.id || savingItemId === item.id}
                    >
                      {removingItemId === item.id ? 'Removing...' : 'Remove'}
                    </button>
                  </div>
                </div>

                {isEditing && draft && (
                  <div className="stack">
                    <div className="form-grid">
                      <label className="field">
                        <span>Nickname</span>
                        <input
                          type="text"
                          maxLength={100}
                          value={draft.custom_nickname}
                          onChange={(event) =>
                            setDraft({ ...draft, custom_nickname: event.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Status</span>
                        <select
                          value={draft.status}
                          onChange={(event) =>
                            setDraft({ ...draft, status: event.target.value as ShelfStatus })
                          }
                        >
                          {SHELF_STATUSES.map((status) => (
                            <option key={status} value={status}>
                              {status}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>Purchase date</span>
                        <input
                          type="date"
                          value={draft.purchased_at}
                          onChange={(event) =>
                            setDraft({ ...draft, purchased_at: event.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Opened date</span>
                        <input
                          type="date"
                          value={draft.opened_at}
                          onChange={(event) =>
                            setDraft({ ...draft, opened_at: event.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Expiry date</span>
                        <input
                          type="date"
                          value={draft.expires_at}
                          onChange={(event) =>
                            setDraft({ ...draft, expires_at: event.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Period after opening (months)</span>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={draft.period_after_opening_months}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              period_after_opening_months: event.target.value,
                            })
                          }
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>Personal notes</span>
                      <textarea
                        rows={3}
                        maxLength={2000}
                        value={draft.notes}
                        onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                      />
                    </label>
                    <div className="button-row">
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => void handleSave(item)}
                        disabled={savingItemId === item.id}
                      >
                        {savingItemId === item.id ? 'Saving...' : 'Save shelf details'}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
