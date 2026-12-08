import type { AdminOrderTargetStatus } from './api-types';

const ALLOWED_ORDER_TRANSITIONS: Record<string, ReadonlyArray<AdminOrderTargetStatus>> = {
  PENDING_PAYMENT: ['CANCELLED'],
  CONFIRMED: ['PROCESSING'],
  PROCESSING: ['SHIPPED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
  REFUNDED: [],
};

export function getAllowedAdminOrderTransitions(
  currentStatus: string
): ReadonlyArray<AdminOrderTargetStatus> {
  return ALLOWED_ORDER_TRANSITIONS[currentStatus] ?? [];
}

export function slugifyInput(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
