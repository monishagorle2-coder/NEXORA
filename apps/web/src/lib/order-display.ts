import type { OrderView } from './api-types';

export interface OrderPaymentDisplay {
  label: string;
  variant: 'teal' | 'sand' | 'neutral' | 'outline';
  canRetryPayment: boolean;
  canCancel: boolean;
}

export function describeOrderState(
  order: Pick<OrderView, 'status' | 'cancellationReason' | 'expiresAt'>,
  nowMs = Date.now()
): OrderPaymentDisplay {
  if (order.status === 'PENDING_PAYMENT') {
    const expiresMs = order.expiresAt ? new Date(order.expiresAt).getTime() : null;
    const isExpired = expiresMs !== null && Number.isFinite(expiresMs) && expiresMs <= nowMs;
    if (isExpired) {
      return {
        label: 'Payment window expired',
        variant: 'outline',
        canRetryPayment: false,
        canCancel: true,
      };
    }
    return {
      label: 'Awaiting payment',
      variant: 'sand',
      canRetryPayment: true,
      canCancel: true,
    };
  }

  if (
    order.status === 'CONFIRMED' ||
    order.status === 'PROCESSING' ||
    order.status === 'SHIPPED' ||
    order.status === 'DELIVERED'
  ) {
    return {
      label: 'Payment verified',
      variant: 'teal',
      canRetryPayment: false,
      canCancel: false,
    };
  }

  if (order.status === 'REFUNDED') {
    return {
      label: 'Refunded',
      variant: 'neutral',
      canRetryPayment: false,
      canCancel: false,
    };
  }

  if (order.status === 'CANCELLED') {
    if (order.cancellationReason === 'PAYMENT_FAILED') {
      return {
        label: 'Payment failed',
        variant: 'sand',
        canRetryPayment: false,
        canCancel: false,
      };
    }
    if (order.cancellationReason === 'RESERVATION_EXPIRED') {
      return {
        label: 'Reservation expired',
        variant: 'outline',
        canRetryPayment: false,
        canCancel: false,
      };
    }
    return {
      label: 'Cancelled',
      variant: 'outline',
      canRetryPayment: false,
      canCancel: false,
    };
  }

  return {
    label: order.status,
    variant: 'neutral',
    canRetryPayment: false,
    canCancel: false,
  };
}
