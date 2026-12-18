export type ShelfStatus =
  | 'unopened'
  | 'active'
  | 'finished'
  | 'expired'
  | 'discarded'
  | 'archived';

export interface ShelfProductUpdate {
  custom_nickname: string | null;
  status: ShelfStatus;
  purchased_at: string | null;
  opened_at: string | null;
  expires_at: string | null;
  period_after_opening_months: number | null;
  notes: string | null;
}

export const MAX_PAO_MONTHS = 1200;

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function calculatePaoDate(openedAt: string | null, months: number | null): string | null {
  if (
    !openedAt ||
    !isValidIsoDate(openedAt) ||
    !months ||
    !Number.isInteger(months) ||
    months < 1 ||
    months > MAX_PAO_MONTHS
  ) {
    return null;
  }

  const openedDate = new Date(`${openedAt}T00:00:00.000Z`);
  const monthIndex = openedDate.getUTCMonth() + months;
  const targetYear = openedDate.getUTCFullYear() + Math.floor(monthIndex / 12);
  const targetMonth = monthIndex % 12;
  if (targetYear > 9999) return null;

  const lastDay = new Date(0);
  lastDay.setUTCFullYear(targetYear, targetMonth + 1, 0);
  const target = new Date(0);
  target.setUTCHours(0, 0, 0, 0);
  target.setUTCFullYear(
    targetYear,
    targetMonth,
    Math.min(openedDate.getUTCDate(), lastDay.getUTCDate()),
  );
  return target.toISOString().slice(0, 10);
}

export function shelfExpiryForSorting(
  expiresAt: string | null,
  openedAt: string | null,
  paoMonths: number | null,
): string | null {
  return expiresAt ?? calculatePaoDate(openedAt, paoMonths);
}

export function validateShelfProductUpdate(update: ShelfProductUpdate): void {
  if (
    update.custom_nickname !== null &&
    (update.custom_nickname.trim().length === 0 || update.custom_nickname.length > 100)
  ) {
    throw new Error('Nickname must contain 1 to 100 characters, or be left blank.');
  }
  if (
    !['unopened', 'active', 'finished', 'expired', 'discarded', 'archived'].includes(update.status)
  ) {
    throw new Error('Choose a valid shelf status.');
  }
  for (const [label, value] of [
    ['Purchase date', update.purchased_at],
    ['Opened date', update.opened_at],
    ['Expiry date', update.expires_at],
  ] as const) {
    if (value !== null && !isValidIsoDate(value)) {
      throw new Error(`${label} must be a valid calendar date.`);
    }
  }
  if (
    update.purchased_at &&
    update.opened_at &&
    update.purchased_at > update.opened_at
  ) {
    throw new Error('Opened date cannot be earlier than the purchase date.');
  }
  if (update.status === 'unopened' && update.opened_at !== null) {
    throw new Error('An unopened product cannot have an opened date.');
  }
  if (
    update.period_after_opening_months !== null &&
    (!Number.isInteger(update.period_after_opening_months) ||
      update.period_after_opening_months < 1 ||
      update.period_after_opening_months > MAX_PAO_MONTHS)
  ) {
    throw new Error(`PAO must be a whole number between 1 and ${MAX_PAO_MONTHS} months.`);
  }
  if (update.notes !== null && update.notes.length > 2000) {
    throw new Error('Notes must be 2000 characters or fewer.');
  }
}
