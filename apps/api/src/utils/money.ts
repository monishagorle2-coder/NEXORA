import { AppError } from '../middleware/errorHandler';

const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;

/**
 * Converts a PostgreSQL/Prisma `Decimal` value (string, number, or Decimal-like object)
 * into exact integer minor units (e.g. `'49.99'` -> `4999` paise) without floating-point drift.
 */
export function decimalToMinorUnits(value: unknown): number {
  const raw =
    typeof value === 'string'
      ? value.trim()
      : typeof value === 'number'
        ? value.toFixed(2)
        : value !== null && typeof value === 'object' && 'toString' in value
          ? String(value).trim()
          : '';

  const match = DECIMAL_PATTERN.exec(raw);
  if (!match) {
    throw new AppError(500, 'INVALID_MONETARY_VALUE', 'Failed to parse monetary amount');
  }

  const negative = Boolean(match[1]);
  const whole = match[2] ?? '0';
  const fracRaw = match[3] ?? '';
  if (fracRaw.length > 2 && !/^0+$/.test(fracRaw.slice(2))) {
    throw new AppError(500, 'INVALID_MONETARY_VALUE', 'Monetary amount exceeds 2 decimal places');
  }

  const fracPadded = fracRaw.slice(0, 2).padEnd(2, '0');
  const minor = Number(whole) * 100 + Number(fracPadded);
  if (!Number.isSafeInteger(minor)) {
    throw new AppError(500, 'INVALID_MONETARY_VALUE', 'Monetary amount out of safe integer range');
  }

  return negative ? -minor : minor;
}

/**
 * Formats non-negative integer minor units to a fixed 2-decimal SQL string (`4999` -> `'49.99'`).
 */
export function minorUnitsToDecimalString(minorUnits: number): string {
  if (!Number.isSafeInteger(minorUnits) || minorUnits < 0) {
    throw new AppError(500, 'INVALID_MONETARY_VALUE', 'Minor units must be a non-negative integer');
  }
  const whole = Math.floor(minorUnits / 100);
  const frac = String(minorUnits % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}
