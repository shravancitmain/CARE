import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculatePaoDate,
  shelfExpiryForSorting,
  validateShelfProductUpdate,
  type ShelfProductUpdate,
} from '../../../frontend/src/services/shelfValidation.js';

function validUpdate(overrides: Partial<ShelfProductUpdate> = {}): ShelfProductUpdate {
  return {
    custom_nickname: null,
    status: 'active',
    purchased_at: null,
    opened_at: null,
    expires_at: null,
    period_after_opening_months: null,
    notes: null,
    ...overrides,
  };
}

test('shelf validation accepts leap dates and rejects impossible calendar dates', () => {
  assert.doesNotThrow(() =>
    validateShelfProductUpdate(
      validUpdate({
        purchased_at: '2024-02-29',
        opened_at: '2024-03-01',
      }),
    ),
  );
  assert.throws(
    () => validateShelfProductUpdate(validUpdate({ expires_at: '2026-02-29' })),
    /valid calendar date/,
  );
});

test('shelf validation rejects purchase/open and unopened/opened contradictions', () => {
  assert.throws(
    () =>
      validateShelfProductUpdate(
        validUpdate({
          purchased_at: '2026-04-02',
          opened_at: '2026-04-01',
        }),
      ),
    /Opened date cannot be earlier than the purchase date/,
  );
  assert.throws(
    () =>
      validateShelfProductUpdate(
        validUpdate({
          status: 'unopened',
          opened_at: '2026-04-01',
        }),
      ),
    /unopened product cannot have an opened date/,
  );
});

test('PAO calculation clamps month ends and never replaces an explicit expiry date', () => {
  assert.equal(calculatePaoDate('2026-01-31', 1), '2026-02-28');
  assert.equal(
    shelfExpiryForSorting('2026-02-15', '2026-01-31', 1),
    '2026-02-15',
  );
  assert.equal(shelfExpiryForSorting(null, null, 12), null);
});

test('PAO validation rejects zero, fractional, and excessive month values', () => {
  for (const months of [0, 1.5, 1201]) {
    assert.throws(
      () => validateShelfProductUpdate(validUpdate({ period_after_opening_months: months })),
      /PAO must be a whole number/,
    );
  }
  assert.equal(calculatePaoDate('2026-01-01', 1201), null);
});
